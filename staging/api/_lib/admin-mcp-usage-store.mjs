import { AdminStoreUnavailable, adminPool, audit } from './admin-store.mjs';

/**
 * CVL-859: the MCP usage view in the admin Ask & MCP tab. Who connects, what they call, what to optimize, and the
 * optimization log with each change's before and after. Read only as cvl_admin, through exactly the grants 0578 adds:
 * no argument value, token, address or email is reachable; args_digest and token creators are read only through the
 * count-only admin_private functions.
 *
 * WINDOWS are 7, 28 or 90 whole UTC days. Every per-call figure reads raw api_audit, which keeps 90 whole days, so a
 * percentile is over real calls; nothing here reads more than the window (AC 10: no new pool pressure, one query at a
 * time). TRAFFIC defaults to outsiders only; 'all' adds our own accounts, Ask's steps and rows from before 0578 whose
 * token was gone ('unknown').
 */

export const MCP_WINDOW_DAYS = [7, 28, 90];
/** Below this many calls on either side of a change, the log says "not enough calls to judge" and gives no verdict. */
export const MIN_SAMPLE = 30;
/** p95 of fewer calls than this is roughly the second-largest value: shown only at this many per side. */
export const P95_MIN_SAMPLE = 100;
/** = packages/db/src/api-audit.ts MCP_UNFINISHED_AFTER_SECONDS (a test pins the two equal). */
export const UNFINISHED_AFTER_SECONDS = 360;
/* [removed when published: a note that named a real site or a private business detail] */
export const NEAR_LIMIT_TOKENS = 20_000;

const REFUSED = `('invalid_arguments', 'unknown_tool', 'refused', 'too_large', 'bad_fields', 'scope', 'not_executed')`;
const FAILED = `('failed', 'busy', 'timeout')`;
export const CHANGE_KINDS = ['description', 'schema', 'default_limit', 'paging', 'merged', 'hidden', 'removed'];
export const SIGNALS = ['repeats', 'invalid_arguments', 'near_limit', 'fields_use', 'pairs', 'never_called', 'discovery', 'regression'];

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}
const q = async (sql, params) => (await pool().query(sql, params)).rows;
const num = (v) => (v === null || v === undefined ? null : Number(v));
const int = (v) => Number(v ?? 0);

export function mcpWindowDays(raw) {
  const n = Number(raw ?? 7);
  return MCP_WINDOW_DAYS.includes(n) ? n : null;
}
export const trafficParam = (raw) => (raw === 'all' ? 'all' : 'outsider');

/** $1 = window start, $2 = 'all' | 'outsider'. */
const MCP = `a.surface = 'mcp' and a.at >= $1 and ($2::text = 'all' or a.traffic = 'outsider')`;
const TOOL = `substr(a.operation, 12)`;
const OUTCOMES = `count(*) filter (where a.outcome = 'ok')::bigint as ok,
       count(*) filter (where a.outcome in ${REFUSED})::bigint as refused,
       count(*) filter (where a.outcome in ${FAILED})::bigint as failed,
       count(*) filter (where a.outcome = 'busy')::bigint as busy,
       count(*) filter (where a.outcome = 'timeout')::bigint as timeout,
       count(*) filter (where a.outcome is null and a.status = 200
                          and a.at < now() - make_interval(secs => ${UNFINISHED_AFTER_SECONDS}))::bigint as no_outcome,
       percentile_cont(0.5) within group (order by a.run_ms) as p50_ms,
       percentile_cont(0.95) within group (order by a.run_ms) as p95_ms`;
const outcomes = (r) => ({
  ok: int(r.ok), refused: int(r.refused), failed: int(r.failed), busy: int(r.busy), timeout: int(r.timeout),
  noOutcome: int(r.no_outcome), p50Ms: num(r.p50_ms), p95Ms: int(r.calls) >= P95_MIN_SAMPLE ? num(r.p95_ms) : null,
});

async function windowOf(days) {
  const [w] = await q(
    `select ((now() at time zone 'UTC')::date - ($1::int - 1))::timestamp at time zone 'UTC' as "from", now() as "to"`, [days]);
  return { days, from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString() };
}

/** Section 1. */
async function adoption(from, traffic) {
  const active = await q('select grain, period::text, people::int, credentials::int from admin_private.mcp_active($1, $2) order by grain, period',
    [from, traffic === 'all' ? null : 'outsider']);
  // A credential's first call, ever: raw rows, and the rollup only for days before the oldest raw row.
  const [funnel] = await q(
    `with calls as (
       select a.credential, (a.at at time zone 'UTC')::date as day, a.operation
         from api_audit a where a.surface = 'mcp' and ($2::text = 'all' or a.traffic = 'outsider')
       union all
       select d.credential, d.day, d.operation from api_audit_daily d
        where d.surface = 'mcp' and ($2::text = 'all' or d.traffic = 'outsider')
          and d.day < coalesce((select (min(at) at time zone 'UTC')::date from api_audit), (now() at time zone 'UTC')::date)),
     per as (
       select credential, min(day) as first_any, min(day) filter (where operation like 'tools/call %') as first_tool,
              count(distinct date_trunc('week', day)) filter (where operation like 'tools/call %') as tool_weeks
         from calls group by credential)
     select count(*) filter (where first_any >= ($1::timestamptz at time zone 'UTC')::date)::int as new_credentials,
            count(*) filter (where first_tool >= ($1::timestamptz at time zone 'UTC')::date)::int as first_tool_call,
            count(*) filter (where first_tool >= ($1::timestamptz at time zone 'UTC')::date and tool_weeks >= 2)::int as came_back,
            coalesce(json_agg(json_build_object('week', date_trunc('week', first_any)::date::text))
              filter (where first_any >= ($1::timestamptz at time zone 'UTC')::date), '[]') as new_weeks
       from per`, [from, traffic]);
  const weeks = new Map();
  for (const { week } of funnel.new_weeks) weeks.set(week, (weeks.get(week) ?? 0) + 1);
  const door = await q(
    `select kind, reason, tool, sum(calls)::int as calls from mcp_door_daily
      where day >= ($1::timestamptz at time zone 'UTC')::date group by kind, reason, tool order by kind, calls desc`, [from]);
  const [registered] = await q('select count(*)::int as n from oauth_clients where created_at >= $1', [from]);
  const [tokens] = await q(
    `select count(*) filter (where client_id is not null)::int as oauth, count(*) filter (where client_id is null)::int as manual
       from api_tokens where created_at >= $1 and ask_step_id is null`, [from]);
  const sum = (kind) => door.filter((r) => r.kind === kind).reduce((n, r) => n + r.calls, 0);
  return {
    active: active.map((r) => ({ grain: r.grain, period: r.period, people: r.people, credentials: r.credentials })),
    newPerWeek: [...weeks].sort(([a], [b]) => (a < b ? -1 : 1)).map(([week, credentials]) => ({ week, credentials })),
    funnel: {
      refusedNoCredential: sum('refused'), oauthRegistered: registered.n, tokensIssued: tokens,
      firstToolCall: funnel.first_tool_call, cameBack: funnel.came_back, newCredentials: funnel.new_credentials,
    },
    servedWithoutToken: sum('served'),
    door: door.map((r) => ({ kind: r.kind, reason: r.reason, tool: r.tool || null, calls: r.calls })),
  };
}

/** Sections 2, 3 and 4. */
async function usage(from, traffic, days) {
  const clients = await q(
    `select coalesce(a.client_name, '') as client_name, coalesce(a.client_version, '') as client_version,
            count(*)::int as calls, count(distinct a.credential)::int as credentials, ${OUTCOMES}
       from api_audit a where ${MCP} group by 1, 2 order by calls desc limit 20`, [from, traffic]);
  const kinds = await q(
    `select case when a.client_id is null then 'token' else 'oauth' end as kind, count(*)::int as calls,
            count(distinct a.credential)::int as credentials
       from api_audit a where ${MCP} group by 1 order by 1`, [from, traffic]);
  const sites = await q(
    `select coalesce(w.site_url, '(no site)') as site, count(*)::int as calls, count(distinct a.credential)::int as credentials
       from api_audit a left join workspaces w on w.id = a.workspace_id
      where ${MCP} group by 1 order by calls desc limit 20`, [from, traffic]);
  const tools = await q(
    `select ${TOOL} as tool, count(*)::int as calls, count(distinct a.credential)::int as callers, ${OUTCOMES},
            count(*) filter (where a.outcome = 'invalid_arguments')::int as invalid_arguments,
            count(*) filter (where a.outcome = 'too_large')::int as too_large,
            count(*) filter (where a.answer_tokens >= ${NEAR_LIMIT_TOKENS})::int as near_limit,
            count(*) filter (where a.fields_used)::int as fields_used,
            count(a.fields_used)::int as fields_known,
            avg(a.answer_tokens) as tokens_avg, percentile_cont(0.95) within group (order by a.answer_tokens) as tokens_p95,
            coalesce(sum(a.answer_tokens), 0)::bigint as tokens_total
       from api_audit a where ${MCP} and a.operation like 'tools/call %' group by 1 order by calls desc`, [from, traffic]);
  return {
    clients: clients.map((r) => ({ name: r.client_name || null, version: r.client_version || null, calls: r.calls, credentials: r.credentials, perDay: r.calls / days, ...outcomes(r) })),
    kinds, sites,
    tools: tools.map((r) => ({
      tool: r.tool, calls: r.calls, callers: r.callers, perDay: r.calls / days, ...outcomes(r),
      invalidArguments: r.invalid_arguments, tooLarge: r.too_large, nearLimit: r.near_limit,
      fieldsUsed: r.fields_used, fieldsKnown: r.fields_known,
      tokens: { avg: num(r.tokens_avg), p95: r.calls >= P95_MIN_SAMPLE ? num(r.tokens_p95) : null, total: int(r.tokens_total) },
    })),
  };
}

/** Section 5: one table per signal (the tool-level ones ride on section 3's rows). */
async function signals(from, traffic) {
  const repeats = await q('select operation, calls::int, repeats::int from admin_private.mcp_repeats($1, $2) where repeats > 0 order by repeats desc limit 20',
    [from, traffic === 'all' ? null : 'outsider']);
  const pairs = await q(
    `with s as (
       select ${TOOL} as tool, a.at, lag(${TOOL}) over w as prev_tool, lag(a.at) over w as prev_at
         from api_audit a where ${MCP} and a.operation like 'tools/call %' window w as (partition by a.credential order by a.at))
     select prev_tool as first, tool as then, count(*)::int as times from s
      where prev_tool is not null and prev_tool <> tool and at - prev_at <= interval '30 minutes'
      group by 1, 2 order by times desc limit 15`, [from, traffic]);
  const [discovery] = await q(
    `with s as (
       select a.credential, a.operation, a.at,
              case when a.at - lag(a.at) over (partition by a.credential order by a.at) <= interval '30 minutes' then 0 else 1 end as starts
         from api_audit a where ${MCP}),
     t as (select credential, operation, sum(starts) over (partition by credential order by at) as session from s)
     select count(distinct (credential, session))::int as sessions,
            count(*) filter (where operation = 'tools/list')::int as lists,
            count(*) filter (where operation = 'tools/call cvl_search_tools')::int as searches from t`, [from, traffic]);
  // ponytail: "never called" is among tools called at some point in the kept history (raw 90 days + the rollup); a
  // tool nobody has ever called is not listed. Reading the door's registry here is the upgrade.
  const idle = await q(
    `with hist as (
       select substr(operation, 12) as tool, max(at) as last_at from api_audit
        where surface = 'mcp' and operation like 'tools/call %' and outcome is distinct from 'unknown_tool' group by 1
       union all
       select substr(operation, 12), max(day::timestamp at time zone 'UTC') from api_audit_daily
        where surface = 'mcp' and operation like 'tools/call %' and outcome is distinct from 'unknown_tool' group by 1)
     select tool, max(last_at) as last_at from hist group by tool
     having max(last_at) < now() - interval '30 days' order by last_at`);
  return {
    repeats: repeats.map((r) => ({ tool: r.operation.slice(11), calls: r.calls, repeats: r.repeats })),
    pairs,
    discovery: { sessions: discovery.sessions, toolsList: discovery.lists, searchTools: discovery.searches },
    neverCalled30d: idle.map((r) => ({ tool: r.tool, lastAt: new Date(r.last_at).toISOString() })),
  };
}

/** One side of a change for one traffic group, or zeros. */
const side = (rows, id, s, grp) => {
  const r = rows.find((x) => x.change_id === id && x.side === s && x.grp === grp);
  return {
    calls: int(r?.calls), callers: int(r?.callers), invalidArguments: int(r?.invalid), refused: int(r?.refused),
    failed: int(r?.failed), p50Ms: num(r?.p50_ms), p95Ms: int(r?.calls) >= P95_MIN_SAMPLE ? num(r?.p95_ms) : null,
    avgTokens: num(r?.avg_tokens), repeats: int(r?.repeats),
  };
};
const share = (n, d) => (d > 0 ? n / d : null);

/**
 * What moved after a change, never why. Below MIN_SAMPLE on either side: "not enough calls to judge", no figures
 * compared. An after side younger than one window is marked incomplete.
 */
export function judgeChange(before, after, afterComplete) {
  if (before.calls < MIN_SAMPLE || after.calls < MIN_SAMPLE) return { verdict: 'not enough calls to judge', moved: [] };
  const moved = [];
  for (const [label, key] of [['invalid-argument share', 'invalidArguments'], ['refused share', 'refused'], ['failed share', 'failed'], ['repeat share', 'repeats']]) {
    const b = share(before[key], before.calls);
    const a = share(after[key], after.calls);
    if (b !== a) moved.push({ label, before: b, after: a });
  }
  return { verdict: afterComplete ? 'moved after the change' : 'moved after the change (after side incomplete)', moved };
}

/** Section 6. */
async function changeLog(days, now) {
  const changes = await q(
    `select id::text, tool, kind, why, signal, commit_sha, changed_at, made_by::text, recorded_at
       from mcp_tool_changes order by changed_at desc limit 50`);
  const effects = await q('select change_id::text, side, grp, calls, callers, invalid, refused, failed, p50_ms, p95_ms, avg_tokens, repeats from admin_private.mcp_change_effects($1)', [days]);
  return changes.map((c) => {
    const changedAt = new Date(c.changed_at);
    const afterComplete = now.getTime() >= changedAt.getTime() + days * 86_400_000;
    const groups = Object.fromEntries(['outsider', 'internal'].map((grp) => {
      const before = side(effects, c.id, 'before', grp);
      const after = side(effects, c.id, 'after', grp);
      return [grp, { before, after, ...judgeChange(before, after, afterComplete) }];
    }));
    return {
      id: c.id, tool: c.tool, kind: c.kind, why: c.why, signal: c.signal, commitSha: c.commit_sha,
      changedAt: changedAt.toISOString(), madeBy: c.made_by, recordedAt: new Date(c.recorded_at).toISOString(),
      windowDays: days, afterComplete, ...groups,
    };
  });
}

/** Sections 5's regression row: tools whose newest change was followed by a higher refused+failed share. */
const regressions = (log) => {
  const newest = new Map();
  for (const c of log) if (!newest.has(c.tool)) newest.set(c.tool, c);
  return [...newest.values()].flatMap((c) => {
    const all = (s) => ({ calls: c.outsider[s].calls + c.internal[s].calls, bad: c.outsider[s].refused + c.outsider[s].failed + c.internal[s].refused + c.internal[s].failed });
    const b = all('before');
    const a = all('after');
    if (b.calls < MIN_SAMPLE || a.calls < MIN_SAMPLE || a.bad / a.calls <= b.bad / b.calls) return [];
    return [{ tool: c.tool, changeId: c.id, before: b.bad / b.calls, after: a.bad / a.calls, calls: { before: b.calls, after: a.calls } }];
  });
};

export async function mcpUsageTab(days, traffic, now = new Date()) {
  const window = await windowOf(days);
  const split = await q(
    `select coalesce(traffic, 'unknown') as traffic, count(*)::int as calls from api_audit a
      where a.surface = 'mcp' and a.at >= $1 group by 1 order by 1`, [window.from]);
  const adopt = await adoption(window.from, traffic);
  const use = await usage(window.from, traffic, days);
  const sig = await signals(window.from, traffic);
  const log = await changeLog(days, now);
  return {
    window, traffic, trafficSplit: split, minSample: MIN_SAMPLE, p95MinSample: P95_MIN_SAMPLE,
    unfinishedAfterSeconds: UNFINISHED_AFTER_SECONDS, nearLimitTokens: NEAR_LIMIT_TOKENS,
    adoption: adopt, ...use, signals: { ...sig, regressions: regressions(log) }, changes: log,
  };
}

/** Validate a change row from the page. Returns { ok, row } or { ok: false, error }. Free text is length-limited. */
export function changeInput(body) {
  const b = body && typeof body === 'object' ? body : {};
  const tool = typeof b.tool === 'string' ? b.tool.trim() : '';
  if (!/^[a-z][a-z0-9_]{1,79}$/.test(tool)) return { ok: false, error: 'bad_tool' };
  if (!CHANGE_KINDS.includes(b.kind)) return { ok: false, error: 'bad_kind' };
  const why = typeof b.why === 'string' ? b.why.trim() : '';
  if (why.length < 1 || why.length > 500) return { ok: false, error: 'bad_why' };
  const signal = b.signal === undefined || b.signal === null || b.signal === '' ? null : b.signal;
  if (signal !== null && !SIGNALS.includes(signal)) return { ok: false, error: 'bad_signal' };
  const sha = b.commitSha === undefined || b.commitSha === null || b.commitSha === '' ? null : String(b.commitSha).trim().toLowerCase();
  if (sha !== null && !/^[0-9a-f]{7,40}$/.test(sha)) return { ok: false, error: 'bad_commit_sha' };
  const changedAt = new Date(b.changedAt);
  if (Number.isNaN(changedAt.getTime()) || changedAt.getTime() > Date.now() + 60_000) return { ok: false, error: 'bad_changed_at' };
  return { ok: true, row: { tool, kind: b.kind, why, signal, commitSha: sha, changedAt: changedAt.toISOString() } };
}

/** Append one change row, and its admin_audit row, in one transaction (no audit row, no change). */
export async function addChange(row, ctx) {
  const client = await pool().connect();
  try {
    await client.query('begin');
    const { rows } = await client.query(
      `insert into mcp_tool_changes (tool, kind, why, signal, commit_sha, changed_at, made_by)
       values ($1, $2, $3, $4, $5, $6, $7) returning id::text`,
      [row.tool, row.kind, row.why, row.signal, row.commitSha, row.changedAt, ctx.session.actorId]);
    await audit({ actorId: ctx.session.actorId, action: 'mcp_tool_change.add', targetType: 'mcp_tool', targetId: row.tool, after: row, ip: ctx.ip }, client);
    await client.query('commit');
    return rows[0].id;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}
