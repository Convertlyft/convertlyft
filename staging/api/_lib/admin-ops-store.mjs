import { AdminStoreUnavailable, adminPool } from './admin-store.mjs';

/**
 * The reads behind admin tabs 7 (Errors & API), 9 (Ask & MCP) and 14 (Email)
 * (admin module A6b; decisions §1.1, §7, §9). Read only, as cvl_admin, through
 * exactly the grants migration 0262 lists — no question, answer, args digest
 * or plain address is reachable from here.
 *
 * WINDOWS. Every read takes `days` from WINDOW_DAYS and covers whole UTC days:
 * from 00:00 UTC of (today − days + 1) to now. The UTC day is the admin clock
 * (R19); the page shows each timestamp in the zone the owner picks.
 */

export const WINDOW_DAYS = [1, 7, 30, 90, 365];
export const DEFAULT_WINDOW_DAYS = 7;
/** Raw api_audit is kept this many whole UTC days (0258 api_audit_rollup default). */
export const RAW_AUDIT_KEPT_DAYS = 90;

/** `days` from a query string: a WINDOW_DAYS value, the default when absent, else null. */
export function windowDays(raw) {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_WINDOW_DAYS;
  const n = Number(raw);
  return WINDOW_DAYS.includes(n) ? n : null;
}

/** An address inside free text → `***@***` (error lines can quote the recipient). */
export function maskAddresses(text) {
  if (text === null || text === undefined) return null;
  return String(text).replace(/[^@\s<>"',;:()]+@[^@\s<>"',;:()]+/g, '***@***').slice(0, 500);
}

function pool() {
  const p = adminPool();
  if (!p) throw new AdminStoreUnavailable('ADMIN_DATABASE_URL is not set');
  return p;
}

const q = async (sql, params) => (await pool().query(sql, params)).rows;

/** The window's bounds as the database's clock reads them. */
async function windowOf(days) {
  const [w] = await q(
    `select ((now() at time zone 'UTC')::date - ($1::int - 1))::timestamp at time zone 'UTC' as "from", now() as "to"`, [days]);
  return { days, from: new Date(w.from).toISOString(), to: new Date(w.to).toISOString() };
}

const iso = (v) => (v === null || v === undefined ? null : new Date(v).toISOString());
const num = (v) => Number(v ?? 0);

// --- api_audit, raw + rollup ---------------------------------------------------

/**
 * api_audit over [$1, now): raw rows where they still exist, api_audit_daily
 * only for days before the oldest raw row — the rule scripts/api-audit-window.mjs
 * uses, so no call is counted twice. A raw row is one call; a rollup row
 * carries `calls`. Count with sum(calls), never count(*).
 */
const AUDIT_CTE = `audit as (
    select at, (at at time zone 'UTC')::date as day, surface, operation, status, consumer, client_id,
           1::bigint as calls, 'raw' as src
      from api_audit
     where at >= $1
    union all
    select (day::timestamp at time zone 'UTC'), day, surface, operation, status, consumer, client_id,
           calls, 'rollup'
      from api_audit_daily
     where day >= ($1::timestamptz at time zone 'UTC')::date
       and day < coalesce((select (min(at) at time zone 'UTC')::date from api_audit), (now() at time zone 'UTC')::date)
  )`;

const STATUS_SUMS = `sum(calls)::bigint as calls,
       coalesce(sum(calls) filter (where status between 400 and 499), 0)::bigint as s4xx,
       coalesce(sum(calls) filter (where status >= 500), 0)::bigint as s5xx`;

const callCounts = (r) => ({ calls: num(r?.calls), s4xx: num(r?.s4xx), s5xx: num(r?.s5xx) });

async function auditReport(from, { surface = null } = {}) {
  const where = 'where ($2::text is null or surface = $2)';
  const p = [from, surface];
  const [totals, byDay, topOps, byClient] = await Promise.all([
    q(`with ${AUDIT_CTE} select ${STATUS_SUMS} from audit ${where}`, p),
    q(`with ${AUDIT_CTE} select to_char(day, 'YYYY-MM-DD') as day, min(src) as source, ${STATUS_SUMS}
         from audit ${where} group by day order by day`, p),
    q(`with ${AUDIT_CTE} select surface, operation, ${STATUS_SUMS}
         from audit ${where} group by surface, operation order by calls desc, surface, operation limit 20`, p),
    q(`with ${AUDIT_CTE} select client_id, consumer, sum(calls)::bigint as calls
         from audit ${where} group by client_id, consumer order by calls desc, client_id nulls last, consumer limit 20`, p),
  ]);
  return {
    sources: { raw: 'api_audit', rollup: 'api_audit_daily', rawKeptDays: RAW_AUDIT_KEPT_DAYS },
    totals: callCounts(totals[0]),
    byDay: byDay.map((r) => ({ day: r.day, source: r.source, ...callCounts(r) })),
    topOperations: topOps.map((r) => ({ surface: r.surface, operation: r.operation, ...callCounts(r) })),
    byClient: byClient.map((r) => ({ client_id: r.client_id, consumer: r.consumer, calls: num(r.calls) })),
  };
}

// --- tab 7: Errors & API ---------------------------------------------------------

const ERROR_KINDS = ['handled', 'uncaughtException', 'unhandledRejection'];

/**
 * platform_errors last seen in the window. `levels` and `services` count the
 * whole window (the rail); `rows` honour the filters. `count` on a row is every
 * occurrence since first_seen, not only those inside the window.
 */
export async function errorsTab(days, { kind = null, service = null, text = null } = {}) {
  const window = await windowOf(days);
  const k = ERROR_KINDS.includes(kind) ? kind : null;
  const s = typeof service === 'string' && service ? service.slice(0, 60) : null;
  const t = typeof text === 'string' && text.trim() ? `%${text.trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const [levels, services, rows, first, api, failures] = await Promise.all([
    q(`select kind, count(*)::int as fingerprints, sum(count)::bigint as occurrences
         from platform_errors where last_seen >= $1 group by kind order by kind`, [window.from]),
    q(`select service, count(*)::int as fingerprints
         from platform_errors where last_seen >= $1 group by service order by service`, [window.from]),
    q(`select fingerprint, service, kind, type, message, top_frame, first_seen, last_seen, count
         from platform_errors
        where last_seen >= $1 and ($2::text is null or kind = $2) and ($3::text is null or service = $3)
          and ($4::text is null or message ilike $4 or type ilike $4 or top_frame ilike $4)
        order by last_seen desc limit 200`, [window.from, k, s, t]),
    q('select min(first_seen) as at from platform_errors'),
    auditReport(window.from),
    q(`select at, surface, operation, status, duration_ms, credential, workspace_id, consumer, client_id
         from api_audit where at >= $1 and status >= 400 order by at desc limit 50`, [window.from]),
  ]);
  return {
    window,
    errors: {
      source: 'platform_errors',
      firstRecorded: iso(first[0]?.at),
      levels: levels.map((r) => ({ kind: r.kind, fingerprints: r.fingerprints, occurrences: num(r.occurrences) })),
      services: services.map((r) => ({ service: r.service, fingerprints: r.fingerprints })),
      rows: rows.map((r) => ({ ...r, first_seen: iso(r.first_seen), last_seen: iso(r.last_seen), count: num(r.count) })),
    },
    api: {
      ...api,
      recentFailures: failures.map((r) => ({ ...r, at: iso(r.at) })),
    },
  };
}

// --- tab 9: Ask & MCP --------------------------------------------------------------

/** The vendor_calls features that are Ask (0265: the turn route/narration, and the guide lane). */
export const ASK_FEATURES = ['ask', 'ask-guide'];

/**
 * Cost per Ask turn from vendor_calls (0265), through admin_private.vendor_call_costs
 * (sums only). vendor_calls carries no turn id, so the per-turn figure is the
 * window's priced 'ask' dollars (vendor-reported + estimated) over the Ask turns
 * created since vendor_calls began; calls with no cost reported are counted
 * apart, never as 0. Null when there is no turn to divide by.
 */
async function askCost(from) {
  const rows = await q('select feature, calls, unpriced, vendor_usd, estimated_usd, first_at from admin_private.vendor_call_costs($1)', [from]);
  const firstAt = rows[0]?.first_at ?? (await q('select first_at from admin_private.vendor_call_costs($1) limit 1', ['-infinity']))[0]?.first_at ?? null;
  const features = rows
    .filter((r) => ASK_FEATURES.includes(r.feature))
    .sort((a, b) => ASK_FEATURES.indexOf(a.feature) - ASK_FEATURES.indexOf(b.feature))
    .map((r) => ({ feature: r.feature, calls: num(r.calls), unpriced: num(r.unpriced), vendorUsd: num(r.vendor_usd), estimatedUsd: num(r.estimated_usd) }));
  let turnsCosted = 0;
  if (firstAt) {
    const [t] = await q('select count(id)::int as n from ask_turns where created_at >= greatest($1::timestamptz, $2::timestamptz)', [from, firstAt]);
    turnsCosted = t.n;
  }
  const ask = features.find((f) => f.feature === 'ask');
  const usd = ask ? ask.vendorUsd + ask.estimatedUsd : 0;
  return {
    source: 'vendor_calls',
    since: iso(firstAt),
    features,
    turnsCosted,
    perTurnUsd: turnsCosted > 0 ? Math.round((usd / turnsCosted) * 1e6) / 1e6 : null,
  };
}

/**
 * S8 (CVL-652, 0551): the turn runner, through four admin_private readers (cvl_admin holds nothing on ask_steps or
 * vendor_calls itself). Cost and tokens come only from vendor_calls; the trail's own cost rides beside OpenRouter's for
 * the daily reconciliation (R3-31). The readers refuse more than 90 days, so the runner block covers at most that, and
 * says so (`capped`). The turn list carries no question.
 */
export const ASK_RUNNER_MAX_DAYS = 90;
const usd = (v) => Math.round(num(v) * 1e6) / 1e6;

/**
 * 0551's routing read, with its router-call block under a neutral name (`picks`): the dashboard names no model or vendor in code,
 * copy or comments (scripts/tests/no-internal-names.test.ts, owner ruling 2026-10-14). The SQL is applied; the name maps here.
 */
const routerView = (r) => {
  if (!r || typeof r !== 'object') return r;
  const { jev, ...rest } = r;
  return { ...rest, picks: jev ?? null };
};

async function askRunner(days) {
  const window = await windowOf(Math.min(days, ASK_RUNNER_MAX_DAYS));
  const [rows, [routing], turns, feedback] = await Promise.all([
    q(`select to_char(day, 'YYYY-MM-DD') as day, lane, turns, done, failed, cancelled, ended_empty, stepped_up, p50_ms, p95_ms, calls,
              input_tokens, output_tokens, cached_input_tokens, vendor_usd, estimated_usd, unpriced, openrouter_usd, trail_usd
         from admin_private.ask_runner_days($1)`, [window.from]),
    q('select admin_private.ask_runner_routing($1) as r', [window.from]),
    q('select id, workspace_id, created_at, lane, run_state, run_error, steps, cost_usd from admin_private.ask_runner_turns($1, 50)', [window.from]),
    // CVL-664 AC4 (0571): each turn's Helpful / Not helpful, shown beside its cost.
    q('select turn_id, helpful, not_helpful from admin_private.ask_turn_feedback_counts($1)', [window.from]),
  ]);
  const pressed = new Map(feedback.map((f) => [f.turn_id, f]));
  const byDay = rows.map((r) => ({
    day: r.day, lane: r.lane, turns: num(r.turns), done: num(r.done), failed: num(r.failed), cancelled: num(r.cancelled),
    endedEmpty: num(r.ended_empty), steppedUp: num(r.stepped_up),
    p50Ms: r.p50_ms === null ? null : Math.round(num(r.p50_ms)), p95Ms: r.p95_ms === null ? null : Math.round(num(r.p95_ms)),
    calls: num(r.calls), tokens: { input: num(r.input_tokens), output: num(r.output_tokens), cachedInput: num(r.cached_input_tokens) },
    cost: { vendorUsd: usd(r.vendor_usd), estimatedUsd: usd(r.estimated_usd), unpriced: num(r.unpriced) },
    reconcile: { openrouterUsd: usd(r.openrouter_usd), trailUsd: usd(r.trail_usd) },
  }));
  // R3-31, per day: what OpenRouter billed (vendor_calls) against what each step's trail recorded. A gap is a model call
  // metered without a trail, or a trail without its meter: it is listed, never smoothed over.
  const daily = new Map();
  for (const r of byDay) {
    const d = daily.get(r.day) ?? { day: r.day, openrouterUsd: 0, trailUsd: 0 };
    d.openrouterUsd = usd(d.openrouterUsd + r.reconcile.openrouterUsd);
    d.trailUsd = usd(d.trailUsd + r.reconcile.trailUsd);
    daily.set(r.day, d);
  }
  // Whole micro-dollars on both sides (review-2033 HIGH): vendor_calls rounds each call to 6 decimals, and 0551 rounds the
  // trail's raw float the same way per step, so equal calls compare equal and a float difference never reads "Differs".
  const micro = (n) => Math.round(n * 1e6);
  const reconcile = [...daily.values()].map((d) => ({ ...d, matches: micro(d.openrouterUsd) === micro(d.trailUsd) }));
  return {
    source: 'admin_private.ask_runner_* (0551): ask_steps and vendor_calls',
    window,
    capped: days > ASK_RUNNER_MAX_DAYS,
    byDay,
    reconcile: { byDay: reconcile, mismatched: reconcile.filter((d) => !d.matches).map((d) => d.day) },
    routing: routerView(routing.r),
    turns: turns.map((t) => ({
      id: t.id, workspaceId: t.workspace_id, at: iso(t.created_at), lane: t.lane, state: t.run_state, error: t.run_error,
      steps: num(t.steps), costUsd: t.cost_usd === null ? null : usd(t.cost_usd),
      helpful: num(pressed.get(t.id)?.helpful), notHelpful: num(pressed.get(t.id)?.not_helpful),
    })),
  };
}

/** S8 (CVL-652, 0551): one runner turn's full trail, or null when there is no such runner turn. */
export async function askTurnTrail(turnId) {
  const [row] = await q('select admin_private.ask_turn_trail($1::uuid) as t', [turnId]);
  return row?.t ?? null;
}

export async function askTab(days) {
  const window = await windowOf(days);
  const [total, byStatus, byEntry, refusals, byDay, mcp, cost, askSites, runner] = await Promise.all([
    q('select count(id)::int as n from ask_turns where created_at >= $1', [window.from]),
    q(`select status, count(id)::int as turns from ask_turns where created_at >= $1
        group by status order by turns desc, status`, [window.from]),
    q(`select coalesce(entry, 'unknown') as entry, count(id)::int as turns from ask_turns where created_at >= $1
        group by 1 order by turns desc, entry`, [window.from]),
    q(`select left(coalesce(refusal, '(no line recorded)'), 200) as refusal, count(id)::int as turns
         from ask_turns where created_at >= $1 and status = 'refused'
        group by 1 order by turns desc, refusal limit 10`, [window.from]),
    q(`select to_char((created_at at time zone 'UTC')::date, 'YYYY-MM-DD') as day, count(id)::int as turns,
              (count(id) filter (where status = 'refused'))::int as refused
         from ask_turns where created_at >= $1 group by 1 order by 1`, [window.from]),
    auditReport(window.from, { surface: 'mcp' }),
    askCost(window.from),
    // Owner decision 1 (2026-11-01): the sites Ask is switched on for (runtime flag ask_ws_<id without dashes>, 0453),
    // with when and by whom from the audited flip (admin_audit). Not windowed: a switch is a state, not an event.
    q(`select w.id::text as ws, w.name, f.enabled, f.changed_at, f.changed_by, a.actor_email, a.reason
         from runtime_flags f join workspaces w on f.name = 'ask_ws_' || replace(w.id::text, '-', '')
         left join admin_audit a on a.id = f.audit_id
        order by f.enabled desc, f.changed_at desc, w.name`),
    askRunner(days),
  ]);
  return {
    window,
    cost,
    askSites,
    runner,
    turns: {
      source: 'ask_turns',
      total: total[0].n,
      byStatus,
      byEntry,
      refusals: { total: refusals.reduce((n, r) => n + r.turns, 0), top: refusals },
      byDay,
    },
    mcp: {
      sources: mcp.sources,
      totals: mcp.totals,
      byDay: mcp.byDay,
      byTool: mcp.topOperations.map(({ surface: _s, ...rest }) => rest),
      byClient: mcp.byClient,
    },
  };
}

// --- tab 14: Email -----------------------------------------------------------------

export async function emailTab(days) {
  const window = await windowOf(days);
  const sums = `count(*)::int as sends,
         (count(*) filter (where status = 'delivered'))::int as delivered,
         (count(*) filter (where status = 'bounced'))::int as bounced,
         (count(*) filter (where status = 'complained'))::int as complained,
         (count(*) filter (where status = 'failed'))::int as failed`;
  const [totals, byLane, recent, first, digestByStatus, digestRecent] = await Promise.all([
    q(`select ${sums},
              (count(*) filter (where status = 'delivery_delayed'))::int as delayed,
              (count(*) filter (where status = 'suppressed'))::int as suppressed,
              (count(*) filter (where status = 'sent'))::int as awaiting
         from email_log where sent_at >= $1`, [window.from]),
    q(`select lane, ${sums} from email_log where sent_at >= $1 group by lane order by sends desc, lane`, [window.from]),
    q(`select sent_at, lane, workspace_id, recipient_masked, status, error, last_event_at
         from email_log where sent_at >= $1 order by sent_at desc limit 100`, [window.from]),
    q('select min(sent_at) as at from email_log'),
    q(`select edition, status, count(*)::int as rows from digest_email_log where attempted_at >= $1
        group by edition, status order by edition, status`, [window.from]),
    q(`select workspace_id, edition, to_char(period_end, 'YYYY-MM-DD') as period_end, recipient_masked, status, error, attempted_at
         from admin_private.digest_email_log_masked($1, 50)`, [window.from]),
  ]);
  return {
    window,
    email: {
      source: 'email_log',
      firstRecorded: iso(first[0]?.at),
      totals: totals[0],
      byLane,
      recent: recent.map((r) => ({ ...r, sent_at: iso(r.sent_at), last_event_at: iso(r.last_event_at), error: maskAddresses(r.error) })),
    },
    digest: {
      source: 'digest_email_log',
      byStatus: digestByStatus,
      recent: digestRecent.map((r) => ({ ...r, attempted_at: iso(r.attempted_at) })),
    },
  };
}
