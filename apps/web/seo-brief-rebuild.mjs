// CVL-626 (owner 2026-10-30, urgent): re-make every SEO content brief, free of charge, replacing the old ones.
//
// The CVL-544 fact gate blanked ordinary sentences on every site's briefs, and CVL-621 put google.com redirect links in
// their top pages. Once both fixes are live, each brief is made again through the normal pipeline (seo-flow-briefs.mjs
// advance: fresh results, a crawl of the top pages, the writer, the gate), on the SAME row (id, keyword, market,
// page), so the opportunities and links that point at it stay valid.
//   - KEPT BEFORE CLEARED, IN ONE STATEMENT (review #1805): the old content goes to seo_brief_versions ('pre-rebuild',
//     0516) and the row is cleared, queued and marked free_build in the same statement, only when the copy was written
//     and nobody holds the brief's lease. No copy → nothing cleared ('not_kept').
//   - A brief whose rebuild throws or is refused gets its old content back from that copy ('error' / 'skipped'); one
//     that fails in the pipeline says failed, never "ready". If it had written text before (a plan on a full or a
//     partial brief) and the re-make left none, its old content comes back too (canary 2026-11-17: a cut writer call
//     left 1 of 65 written briefs with no text), so the re-make never takes text away; it still counts as failed and
//     the next run makes it again. Old text never goes over what the re-make wrote (a partial brief stays), and a
//     brief with no text before keeps its failure.
//   - FREE: free_build (0516) keeps it out of every allowance, and the sweep and the chain leave a free brief to this job;
//     every vendor call is recorded as feature brief-rebuild, billed to Convertlyft (freeSpend: no site day cap, no
//     operator_runs figure, no credits). A suspended account is skipped. The rebuild still counts toward the platform's
//     day ceiling (cvl_platform_day_spend), so it waits, then stops, rather than eat the headroom kept for customers.
//   - One brief at a time, a pause between them, the canary workspace first; a brief already rebuilt Ready is skipped
//     unless `redo`; the run stops after 3 briefs in a row that did not end Ready (or needs facts), and waits (then
//     stops) while the crawler is busy with free scans.
// The script is scripts/rebuild-briefs.mjs; dry run by default.
import { REBUILD_FEATURE } from './seo-brief-versions.mjs';
import { platformCapUsd } from './seo-guards.mjs';
import { recordVendorCall } from './vendor-calls.mjs';

export const REBUILD_PAUSE_MS = 30_000;
export const REBUILD_POLL_MS = 15_000;
/** A brief that has not ended this long after its rebuild started is reported as timed out (its row is left as is). */
export const REBUILD_WAIT_MS = 25 * 60_000;
/** A step that met the search-data provider's own 5xx or 429 is tried again this many times, this far apart, before the brief is given up. */
export const REBUILD_STEP_RETRIES = 2;
export const REBUILD_STEP_RETRY_MS = 30_000;
/** Stop the run after this many briefs in a row that did not end Ready. */
export const REBUILD_STOP_AFTER = 3;
/** The crawler is in a free-scan burst when this many free scans started in the last 30 minutes are still running. */
export const FREE_SCAN_BURST = 3;
export const FREE_SCAN_BURST_SQL = `select count(*)::int as n from crawl_jobs
  where free_scan and status = 'running' and created_at > now() - interval '30 minutes'`;
/** The share of the platform's day ceiling the rebuild leaves to customers' own pulls. */
export const CUSTOMER_HEADROOM = 0.5;
/** Waits (10 min each) on a busy crawler or a ceiling with no room, before the run stops. */
const MAX_WAITS = 10;

const ENDED = (b) => b.status === 'failed' || ((b.status === 'ready' || b.status === 'not-enough-evidence') && b.suggestions_status !== 'pending');
/** A brief with written text: a plan on a full brief, or on a partial one (not enough evidence; the drawer shows it). */
const WRITTEN = (b) => b.suggestions_status === 'ready' && (b.status === 'ready' || b.status === 'not-enough-evidence');
/** The search-data provider answered, with an HTTP 5xx or 429 (seo-client.mjs DataForSeoError). Not a transport failure (that call may have been billed), nor an envelope refusal (the client reposts those itself). */
const PROVIDER_BUSY = (e) => e?.name === 'DataForSeoError' && e.retryable === true && (e.statusCode === 429 || (e.statusCode >= 500 && e.statusCode < 600));
const LEASE_FREE = `(advance_claimed_at is null or advance_claimed_at < now() - interval '15 minutes')`;
/** Kept and cleared only at rest: not being made (queued, crawling, a plan pending), nobody's lease, the account not suspended. */
const AT_REST = `not (status in ('queued', 'crawling') or (status in ('ready', 'not-enough-evidence') and suggestions_status = 'pending'))
  and ${LEASE_FREE} and public.cvl_account_suspension(workspace_id) is null`;

/**
 * Every brief, the canary workspace's first; `phase` 'canary' or 'customers' takes one side only. A brief whose free
 * rebuild already ended Ready is left out unless `redo`; so is a suspended account's. `only`: these briefs and no
 * other (ids). One the run could never take (unknown, another workspace's, the other side of the phase) is a mistake in
 * the list, not a brief to skip: it throws, before anything is made.
 * @param {(sql: string, params?: unknown[]) => Promise<any[]>} q
 * @param {{ canary?: string | null, phase?: 'canary' | 'customers' | null, workspace?: string | null, limit?: number | null, redo?: boolean, only?: string[] | null }} [opts]
 */
export async function listBriefs(q, { canary = null, phase = null, workspace = null, limit = null, redo = false, only = null } = {}) {
  const named = only ? only.map((id) => String(id).toLowerCase()) : null;
  if (named) {
    if (!named.length) throw new Error('--only names no brief');
    const known = await q(
      `select b.id from seo_briefs b
        where b.id = any($1::uuid[]) and ($2::uuid is null or b.workspace_id = $2::uuid)
          and ($3::text is null or ($3 = 'canary') = (b.workspace_id = $4::uuid))`, [named, workspace, phase, canary]);
    const strangers = named.filter((id) => !known.some((k) => k.id === id));
    if (strangers.length) {
      throw new Error(`--only names ${strangers.length} brief(s) this run cannot take (unknown, on another workspace, or on the other side of the phase): ${strangers.map((id) => id.slice(0, 8)).join(', ')}`);
    }
  }
  const rows = await q(
    `select b.id, b.workspace_id, b.location_code, b.keyword, b.page_url, b.locked_page, b.status, b.suggestions_status, b.reason,
            coalesce((b.suggestions ->> 'fillIns')::int, 0) as fill_ins
       from seo_briefs b
      where ($1::uuid is null or b.workspace_id = $1::uuid)
        and ($2::text is null or ($2 = 'canary') = (b.workspace_id = $3::uuid))
        and ($4::boolean or not exists (select 1 from seo_brief_versions v where v.brief_id = b.id and v.source = 'rebuild'
                                         and v.status = 'ready' and v.suggestions_status = 'ready'))
        and public.cvl_account_suspension(b.workspace_id) is null
        and ($5::uuid[] is null or b.id = any($5::uuid[]))
      order by (b.workspace_id = $3::uuid) is true desc, b.workspace_id, b.location_code, b.keyword`,
    [workspace, phase, canary, redo, named]);
  return limit ? rows.slice(0, limit) : rows;
}

/** What one brief build cost, from vendor_calls by build id over the last 30 days: the dry run's estimate per brief. */
export async function buildCost(q) {
  const [r] = await q(
    `select count(*)::int as builds, coalesce(avg(c), 0)::float8 as avg_usd,
            coalesce(percentile_cont(0.9) within group (order by c), 0)::float8 as p90_usd
       from (select sum(cost_usd) as c from vendor_calls
              where action_kind = 'plan' and action_id is not null and created_at > now() - interval '30 days'
              group by action_id) x`);
  return r ?? { builds: 0, avg_usd: 0, p90_usd: 0 };
}

/** Today's platform-wide vendor spend against its day ceiling, and what the rebuild may still use of it. */
export async function platformRoom(q, env = process.env) {
  const [r] = await q(`select coalesce(cvl_platform_day_spend(), 0)::float8 as spent`);
  const ceiling = platformCapUsd(env);
  const spent = Number(r?.spent ?? 0);
  return { spent_usd: +spent.toFixed(4), ceiling_usd: ceiling, left_for_rebuild_usd: +Math.max(0, ceiling * (1 - CUSTOMER_HEADROOM) - spent).toFixed(4) };
}

/**
 * The maker's `spend` for the free rebuild: the call runs with no site day cap and no credits, and what the vendor
 * charged is recorded on vendor_calls as feature brief-rebuild, billed to Convertlyft. The writer's call records its
 * own row (the maker, free_build) and says so with ledgerRecorded.
 */
export function freeSpend(q) {
  const record = (ws, costUsd, action, status = 'ok') => recordVendorCall({ query: q }, {
    ...action, workspaceId: ws, vendor: 'dataforseo', feature: REBUILD_FEATURE, costUsd, billedTo: 'convertlyft', costSource: 'vendor', status,
  });
  return async (ws, _usdMax, run, action = {}) => {
    try {
      const out = await run();
      if (out?.costUsd > 0 && out?.ledgerRecorded !== true) await record(ws, out.costUsd, action);
      return out;
    } catch (error) {
      const charged = error?.envelope?.costUsd;
      if (charged > 0) await record(ws, charged, action, 'refused');
      throw error;
    }
  };
}

/** Keep the old content and clear the row, queued and free, in ONE statement; only with the copy written. */
export const KEEP_AND_CLEAR_SQL = `with v as (
    insert into seo_brief_versions
      (brief_id, workspace_id, location_code, keyword, page_url, source, build_id, status, suggestions_status, reason, fill_ins,
       suggestions, facts, groups, checklist, top_urls, own_facts, relevance, started_at, generated_at, ready_at, free_build, cost_usd)
    select b.id, b.workspace_id, b.location_code, b.keyword, b.page_url, 'pre-rebuild', b.build_id, b.status, b.suggestions_status,
           b.reason, (b.suggestions ->> 'fillIns')::int, b.suggestions, b.facts, b.groups, b.checklist, b.top_urls, b.own_facts,
           b.relevance, b.started_at, b.generated_at, b.ready_at, b.free_build,
           (select sum(c.cost_usd) from vendor_calls c where b.build_id is not null and c.action_id = b.build_id)
      from seo_briefs b where b.id = $1 and ${AT_REST}
    returning id)
  update seo_briefs set suggestions = null, facts = '[]', groups = '{}', checklist = '[]', own_facts = null, top_urls = '[]',
         relevance = null, reason = null, generated_at = null, status = 'queued', suggestions_status = 'pending', free_build = true,
         updated_at = now()
   where id = $1 and exists (select 1 from v) and ${AT_REST}
  returning id`;

/** The old content back, and the page it was written for (the start picks the keyword's page of today), from the newest 'pre-rebuild' copy, when the rebuild itself threw or was refused. */
export const RESTORE_SQL = `update seo_briefs b set suggestions = v.suggestions, facts = coalesce(v.facts, '[]'), groups = coalesce(v.groups, '{}'),
         checklist = coalesce(v.checklist, '[]'), top_urls = coalesce(v.top_urls, '[]'), own_facts = v.own_facts, relevance = v.relevance,
         reason = v.reason, generated_at = v.generated_at, status = v.status, suggestions_status = v.suggestions_status,
         started_at = v.started_at, ready_at = v.ready_at, free_build = coalesce(v.free_build, false), advance_claimed_at = null,
         page_url = v.page_url, updated_at = now()
    from (select * from seo_brief_versions where brief_id = $1 and source = 'pre-rebuild' order by created_at desc limit 1) v
   where b.id = $1 and b.free_build`; // never over a customer's own build

const readBrief = async (q, id) => (await q(
  `select id, workspace_id, location_code, keyword, page_url, locked_page, status, suggestions_status, reason, free_build,
          coalesce((suggestions ->> 'fillIns')::int, 0) as fill_ins, coalesce(jsonb_array_length(top_urls), 0) as top_pages,
          suggestions -> 'failure' ->> 'kind' as failure
     from seo_briefs where id = $1`, [id]))[0] ?? null;

/**
 * One brief, made again. Every way it can end is an outcome, never a throw: gone, not_kept (no copy, nothing cleared),
 * skipped / error / timeout (the old content restored; restore_failed when that failed, which stops the run), taken_over (the customer pressed it mid-rebuild; theirs from then on),
 * failed (`restored` when the brief had written text and the re-make left none: its old content is back), needs_facts, ready.
 * @param {{ q: (sql: string, params?: unknown[]) => Promise<any[]>, maker: { advance: Function }, sleep: (ms: number) => Promise<unknown>, now?: () => number, pollMs?: number, waitMs?: number, retryMs?: number }} ctx
 * @param {{ id: string }} listed
 */
export async function rebuildOne({ q, maker, sleep, now = () => Date.now(), pollMs = REBUILD_POLL_MS, waitMs = REBUILD_WAIT_MS, retryMs = REBUILD_STEP_RETRY_MS }, listed) {
  const b = await readBrief(q, listed.id);
  if (!b) return { outcome: 'gone' };
  let kept;
  try {
    kept = await q(KEEP_AND_CLEAR_SQL, [b.id]); // one statement: a failed copy clears nothing
  } catch (error) {
    return { outcome: 'not_kept', reason: String(error?.message ?? error).slice(0, 200) };
  }
  if (kept.length !== 1) return { outcome: 'not_kept', reason: 'the brief is being made or held by another caller, or its account is suspended' };
  let retried = 0;
  const tries = () => (retried ? { retried } : {});
  const restore = async (outcome, reason, more = {}) => {
    try {
      await q(RESTORE_SQL, [b.id]);
    } catch (error) {
      return { outcome: 'restore_failed', reason: `${reason}; putting the old content back failed: ${String(error?.message ?? error).slice(0, 200)}` };
    }
    return { outcome, reason, ...more, ...tries() };
  };
  // The provider's trouble of the moment (canary 2026-11-17: one 500 on one call) is not the brief's: the same step again.
  const step = async (first = {}) => {
    let opts = first;
    for (let left = REBUILD_STEP_RETRIES; ; left -= 1) {
      try {
        return await maker.advance(b.workspace_id, b.location_code, b.keyword, { free: true, ...opts });
      } catch (error) {
        if (!PROVIDER_BUSY(error) || left <= 0) throw error;
        retried += 1;
        // The failed stage kept the brief's lease (15 min, seo-flow-briefs.mjs claimed), and under it the next call
        // would move nothing. While the brief is a free build the lease is this run's own (no other caller moves one),
        // so it is given back. A brief the customer took over in that moment is theirs, and so is its lease.
        await q(`update seo_briefs set advance_claimed_at = null where id = $1 and free_build`, [b.id]);
        await sleep(retryMs);
        // The provider is only met once the build has started. Starting it over would be a new build, which forgets a
        // results page this one has already bought.
        opts = {};
      }
    }
  };
  let row;
  try {
    const first = await step({ force: true, fresh: true, page: b.locked_page ? b.page_url : null });
    if (first === 'locked') return restore('skipped', 'locked to another page');
    const started = now();
    row = await readBrief(q, b.id);
    while (row?.free_build && !ENDED(row) && now() - started < waitMs) {
      await sleep(pollMs);
      row = await readBrief(q, b.id);
      if (!row?.free_build) break; // the customer's own press took it over: their paid build runs on their own path
      await step();
      row = await readBrief(q, b.id);
    }
  } catch (error) {
    return restore('error', String(error?.message ?? error).slice(0, 200));
  }
  if (!row) return { outcome: 'gone' };
  if (!row.free_build) return { outcome: 'taken_over', status: row.status, suggestions_status: row.suggestions_status };
  if (!ENDED(row)) return restore('timeout', `still ${row.status} / ${row.suggestions_status}: the old content is back`, { status: row.status, suggestions_status: row.suggestions_status });
  const ready = row.status === 'ready' && row.suggestions_status === 'ready';
  // The re-make never takes written text away, and old text never goes over new. The restore wipes the failure off the
  // row, so the line keeps its kind; its fill-ins and top pages are those of the content that is shown again.
  if (WRITTEN(b) && !WRITTEN(row)) {
    return restore('failed', `the re-make ended ${row.status} / ${row.suggestions_status}${row.failure ? ` (${row.failure})` : ''}: the old content is back`,
      { status: row.status, suggestions_status: row.suggestions_status, fill_ins: b.fill_ins, top_pages: b.top_pages, restored: true });
  }
  return {
    outcome: ready ? (row.fill_ins > 0 ? 'needs_facts' : 'ready') : 'failed',
    status: row.status, suggestions_status: row.suggestions_status, reason: row.reason, fill_ins: row.fill_ins, top_pages: row.top_pages, ...tries(),
  };
}

/**
 * The run. Dry (apply false): the briefs it would make, per workspace, the estimated cost and the platform's room today;
 * nothing written. `busy()` answers whether the crawler is in a free-scan burst; `log(line)` hears one object per brief.
 * @param {{ q: (sql: string, params?: unknown[]) => Promise<any[]>, maker: { advance: Function }, apply?: boolean, canary?: string | null,
 *   phase?: 'canary' | 'customers' | null, workspace?: string | null, limit?: number | null, redo?: boolean, only?: string[] | null, env?: Record<string, string | undefined>,
 *   sleep?: (ms: number) => Promise<unknown>, pauseMs?: number, busy?: (() => Promise<boolean>) | null, log?: (line: any) => void,
 *   now?: () => number, pollMs?: number, waitMs?: number, retryMs?: number }} opts
 */
export async function rebuildBriefs({ q, maker, apply = false, canary = null, phase = null, workspace = null, limit = null, redo = false, only = null,
  env = process.env, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pauseMs = REBUILD_PAUSE_MS, busy = null, log = () => {}, ...timing }) {
  const briefs = await listBriefs(q, { canary, phase, workspace, limit, redo, only });
  const per = {};
  for (const b of briefs) {
    const w = per[b.workspace_id] ??= { briefs: 0, ready: 0, failed: 0, pending: 0, blanks_before: 0 };
    w.briefs += 1; w.blanks_before += b.fill_ins;
    if (b.status === 'failed' || b.suggestions_status === 'failed') w.failed += 1;
    else if (b.status === 'ready' && b.suggestions_status === 'ready') w.ready += 1;
    else w.pending += 1;
  }
  const cost = await buildCost(q);
  if (!apply) {
    return { mode: 'dry-run', briefs: briefs.length, workspaces: per, cost_per_brief_usd: cost, platform_today: await platformRoom(q, env),
      estimate_usd: { avg: +(briefs.length * cost.avg_usd).toFixed(2), p90: +(briefs.length * cost.p90_usd).toFixed(2) } };
  }
  const results = [];
  let fails = 0;
  let stopped = null;
  const waitFor = async (blocked, why) => {
    for (let waited = 0; await blocked(); waited += 1) {
      if (waited >= MAX_WAITS) return why;
      await sleep(10 * 60_000);
    }
    return null;
  };
  for (const [i, b] of briefs.entries()) {
    stopped = (busy && (await waitFor(busy, 'the crawler stayed busy with free scans')))
      || (await waitFor(async () => (await platformRoom(q, env)).left_for_rebuild_usd <= cost.p90_usd, 'the platform day ceiling has no room left for the rebuild'));
    if (stopped) break;
    const r = await rebuildOne({ q, maker, sleep, ...timing }, b);
    const line = { id: b.id, workspace_id: b.workspace_id, keyword: b.keyword, before: { status: b.status, suggestions_status: b.suggestions_status, fill_ins: b.fill_ins }, ...r };
    results.push(line);
    log(line);
    if (r.outcome === 'restore_failed') { stopped = 'the old content of a brief could not be put back'; break; }
    if (r.outcome === 'gone' || r.outcome === 'taken_over') continue;
    fails = r.outcome === 'ready' || r.outcome === 'needs_facts' ? 0 : fails + 1;
    if (fails >= REBUILD_STOP_AFTER) { stopped = `${fails} briefs in a row did not end Ready`; break; }
    if (i < briefs.length - 1) await sleep(pauseMs);
  }
  const outcomes = {};
  for (const r of results) outcomes[r.outcome] = (outcomes[r.outcome] ?? 0) + 1;
  return { mode: 'apply', briefs: briefs.length, done: results.length, stopped, outcomes, results };
}
