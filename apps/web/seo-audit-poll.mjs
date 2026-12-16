// THE AUDIT POLL — one crawler, since S34.
//
// Split out of seo-server.mjs when the spider arrived and that file hit the
// 500-line ceiling `seo-money-boundary.test.ts` holds every seo-*.mjs to. The
// comment in that test asked for exactly this: "the next change to that file
// EXTRACTS rather than squeezing a comment out".
//
// It held both providers until S34 deleted the vendor's lane. What is left is
// the spider's poll, and a row from before the swap is left alone rather than
// read with a client that was never asked for it.
//
// THE CONTRACT BOTH HALVES KEEP, and it is the whole reason this code is
// careful: a crawl that has not finished is NEVER stored as 'done'. A
// half-finished crawl rendered as done reads as "no issues found" rather than
// "not measured yet", which is the most expensive lie this tab can tell. A
// transport failure mid-poll leaves the row 'posted' for the next read; it is
// never recorded as a failed crawl, because our own weather is not a fact about
// the customer's site.

import {
  hasSpiderCredentials, spiderAgentReadiness, spiderNativePage, spiderPageFacts, spiderStatus,
} from './seo-spider-client.mjs';
import { JEV_CRAWL_RUN_TYPE, jevCostOf, jevFactsOf, meterJevCost } from './seo-meter.mjs';
import { crawlRows } from './seo-audit-rows.mjs';
import { publishShippedDrafts } from './seo-page-done.mjs';
import { tickPublishedBriefs } from './seo-brief-live.mjs'; // CVL-482 2.1
import { paceOf, unchangedOf } from './seo-run-facts.mjs'; // S43 / S45 (split for the 500-line cap)
import { nativeSummary, notAssessedOf } from './seo-native-summary.mjs'; // CVL-616: shared with the crawl_jobs store
import { fillBusinessFacts } from './business-facts-fill.mjs'; // CVL-750 S1
import { CRAWL_RUNNING_HOURS } from './seo-crawl-defaults.mjs'; // CVL-872: the stuck-run sweep's bound
export { paceOf, unchangedOf, notAssessedOf };

/**
 * CVL-388 (#1465 review): run-list-audit stamps the listed pages on a re-check's row (summary.run.config.listUrls),
 * so a reload while it runs still shows which pages are being checked. A poll writes the crawler's summary over the
 * row; the crawler echoes the pages today, and when its summary has none the stamp is kept. $2 is that summary.
 */
export const KEEP_LIST_SUMMARY = `case when summary #> '{run,config,listUrls}' is not null and $2::jsonb #> '{run,config,listUrls}' is null
  then jsonb_set($2::jsonb, '{run}', (case when jsonb_typeof($2::jsonb -> 'run') = 'object' then $2::jsonb -> 'run' else '{}'::jsonb end)
    || jsonb_build_object('config', coalesce($2::jsonb #> '{run,config}', '{}'::jsonb) || jsonb_build_object('listUrls', summary #> '{run,config,listUrls}')))
  else $2::jsonb end`;

/**
 * HOW LONG A CRAWL MAY SIT AT `posted` BEFORE IT IS CALLED FAILED.
 *
 * Read off production on 2026-09-23. Every finished crawl this crawler has run,
 * as `finished_at - started_at`:
 *
 *   22.7s · 34.6s · 47.3s · 1m20.9s · 1m21.0s · 20m39.5s · 4h44m36.2s
 *
 * Six hours clears the longest of those with room. It is not a guess and it is
 * not a round number chosen for looking tidy: the only crawl that came close
 * took four and three quarter hours, and one run has now been sitting at
 * `posted` since 2026-09-21 15:29:57 UTC — two days — with nothing to move it.
 *
 * WHY IT MATTERS MORE THAN IT LOOKS. The room disables "Crawl the site" while
 * the latest run is `posted`, so a stuck row does not just show a stale state:
 * it locks the tab. The owner cannot start another crawl, and nothing in the
 * product ever will.
 */
/**
 * (Until CVL-872: FOUR TIMES THE LONGEST CRAWL ANYONE HAS MEASURED, 4h44m36s × 4, written as that and not as
 * "six hours". The two are within twenty minutes of each other, which is
 * exactly why the round number is the wrong one to write down: it reads as a
 * choice about clocks when it is a margin over a measurement, and the next
 * person to change it cannot see what it was a margin over.
 *
 * FOUR, AND NOT 1.27, BECAUSE THE SWEEP IS ONE-WAY. A run moved to `failed` is
 * never polled again (the read takes `status = 'posted'`, and the terminal
 * write is guarded on it), so a crawl that legitimately runs long and then
 * succeeds would have its results thrown away. The sample is seven runs and
 * its top value is already fourteen times the next one, so the tail is not
 * something n=7 has seen the end of. Erring long costs a locked tab for
 * another day; erring short costs a customer their crawl.)
 *
 * CVL-872: A CRAWL'S OWN LIMITS NOW SAY HOW LONG IT CAN RUN. A 5,000-page crawl stops at 8 hours, and the crawler
 * restarts a broken one under the same id until 6 hours after that limit (sp#295): up to 22 hours of real work, past
 * the 19 hours above. So the sweep waits CRAWL_RUNNING_HOURS (24), the same bound one-crawl-at-a-time holds a site for.
 */
export const AUDIT_STUCK_AFTER_MS = CRAWL_RUNNING_HOURS * 3600_000;

/**
 * Move this workspace's stuck runs to `failed`. Returns how many moved.
 *
 * Exported so a test can run THE STATEMENT against the real migrated schema
 * rather than assert that some string was passed to a fake pool. The first
 * version of its test proved only that `21600` reached the driver, which
 * `make_interval(mins => $2)` would also have satisfied — with the timeout
 * quietly becoming fifteen days.
 */
export async function sweepStuckRuns(pool, ws) {
  const swept = await pool.query(
    `update seo_audit_runs
        set status = 'failed', finished_at = now()
      where workspace_id = $1 and status = 'posted'
        and (started_at < now() - make_interval(secs => $2)
          -- CVL-461 S9: a re-check press waits 55 s at most; one still posted after 5 minutes was cut off.
          or (task_id like 'recheck-%' and started_at < now() - interval '5 minutes'))`,
    [ws, AUDIT_STUCK_AFTER_MS / 1000],
  );
  // `rowCount` is pg.Pool's; pglite answers `affectedRows`. Reading only the
  // first leaves the cache un-busted on the driver the tests use, so the room
  // keeps serving the cached `posted` blob — the tab stays locked for exactly
  // the window this is meant to unlock.
  return swept.rowCount ?? swept.affectedRows ?? 0;
}

/**
 * CRAWLER A3 — A READ THAT FAILED, COUNTED ON THE RUN.
 *
 * A failed poll leaves the row 'posted' (our transport weather is not a fact
 * about the site), and it used to leave nothing else: the tab showed a crawl
 * "running" for as long as the crawler stayed unreachable — up to the stuck
 * sweep's ceiling — with no word about why. The count lives in the run's own
 * summary, so the next successful read (which rewrites the summary) resets it
 * to nothing: it is a run of CONSECUTIVE failures by construction, with no new
 * column. Guarded on 'posted'. The room says so once it reaches
 * POLL_FAILURES_SHOWN (src/dashboard/seo/audit-native.js crawlerUnreachableNote).
 */
export async function notePollFailure(pool, runId) {
  await pool.query(
    `update seo_audit_runs
        set summary = coalesce(summary, '{}'::jsonb)
          || jsonb_build_object('pollFailures', coalesce((summary->>'pollFailures')::int, 0) + 1,
                                'pollFailedAt', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
      where id = $1 and status = 'posted'`,
    [runId],
  );
}

/** S6 (D8) — the crawler's `metering` as [bytes_fetched, cpu_seconds]; missing or malformed is null, never 0.
 *  The same reading as crawlMetering() in packages/db/src/crawl-jobs.ts. */
export function meteringOf(status) {
  const m = status?.metering ?? {};
  const ok = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  return [ok(m.bytes) ? Math.round(m.bytes) : null, ok(m.cpuSeconds) ? m.cpuSeconds : null];
}

/** CVL-444 S6 — what the scan took and why it stopped, as the crawler measured them: `scan` { tookSeconds, pages }
 *  from its metering, `failure` { reason, detail } when it failed or read nothing. Each left out when the crawler did
 *  not say; never estimated. */
export function scanFactsOf(status) {
  const out = {};
  const m = status?.metering;
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
  if (m && n(m.wallSeconds) !== null) out.scan = { tookSeconds: m.wallSeconds, pages: n(m.pages) ?? n(status?.documents) };
  const f = status?.failure;
  if (f && typeof f.reason === 'string') out.failure = { reason: f.reason, detail: typeof f.detail === 'string' ? f.detail : null };
  return out;
}

/** CVL-444 S6 — the /seo/audit read with each run's stored scan facts (summary.scan, summary.failure) taken out, for
 *  when seo_scan_stats is off. A copy: the cached read is never changed. Mirrored for the MCP in seo-audit-view.ts. */
export function withoutScanFacts(read) {
  const strip = (v) => {
    if (Array.isArray(v)) return v.map(strip);
    const s = v && typeof v === 'object' ? v.summary : null;
    if (!s || typeof s !== 'object' || (!('scan' in s) && !('failure' in s))) return v;
    const { scan: _s, failure: _f, ...rest } = s;
    return { ...v, summary: rest };
  };
  return read && typeof read === 'object' ? Object.fromEntries(Object.entries(read).map(([k, v]) => [k, strip(v)])) : read;
}

/** CVL-461 S17: the crawler's readiness read without checkedAt / reused while the flag is off, so the room is as before. */
export function withoutCheckedAt(read, on) {
  if (on || !read || typeof read !== 'object') return read;
  const { checkedAt: _c, reused: _r, ...rest } = read;
  return rest;
}

/** @param ctx { pool, env, dfsCtx, configured, bust, isFlagOn? } */
export function createAuditPoll(ctx) {
  const { pool, env, dfsCtx, configured, bust } = ctx;
  const isFlagOn = ctx.isFlagOn ?? (async () => false);
  // SEO room rebuild: the crawl-completion write starts the automatic chain (one run per crawl).
  const onCrawlDone = ctx.onCrawlDone ?? (async () => {});
  const rq = async (sql, params) => { const r = await pool.query(sql, params); return Array.isArray(r) ? r : r?.rows ?? []; };

  /**
   * The spider's half of the audit poll.
   *
   * Same contract as the DataForSEO one, deliberately: a transient failure
   * leaves the row 'posted' and the next read tries again, and a crawl that has
   * not finished is never stored as 'done'. A half-finished crawl rendered as
   * done reads as "no issues found" rather than "not measured yet", which is the
   * single most expensive lie this tab can tell.
   *
   * The spider's `crawl_progress` is WIDER than the vendor's — it also reports
   * 'cancelled' and 'interrupted', both terminal. They are stored as 'failed'
   * because `seo_audit_runs` has three statuses by design and 'failed' means
   * "we could not measure", which is exactly true of both: neither is "your
   * site is fine", and neither is still running.
   */
  async function pollSpiderAudit(ws, run) {
    if (!hasSpiderCredentials(env)) return;
    try {
      const status = await spiderStatus(env, { ws, runId: run.task_id });
      const progress = status?.run?.status;
      const summary = nativeSummary(status);
      // CVL-461 S25 (seo_trust_line, default off): the build verdict's real-page measures are what every "how sure"
      // line reads (seo-trust-line.mjs); a crawl stored while off keeps none, so no surface says one.
      if (summary.crawler?.realPages && !(await isFlagOn(pool, 'seo_trust_line'))) {
        const { realPages: _off, ...crawler } = summary.crawler;
        summary.crawler = crawler;
      }
      // CVL-444 S6 (runtime flag seo_scan_stats, default OFF): stored only while on, so off the row is what it was.
      if (await isFlagOn(pool, 'seo_scan_stats')) Object.assign(summary, scanFactsOf(status));

      if (progress === 'failed' || progress === 'cancelled' || progress === 'interrupted') {
        await pool.query(
          `update seo_audit_runs set status = 'failed', summary = $2::jsonb, finished_at = now(), bytes_fetched = $3, cpu_seconds = $4
            where id = $1`,
          [run.id, JSON.stringify(summary), ...meteringOf(status)],
        );
        bust(ws);
        return;
      }

      // THE CRAWLER'S OWN WORD IS 'done' (RunStatus in its store: running,
      // done, failed, cancelled, interrupted). Testing for 'completed' put
      // every successful crawl in the "still running" branch: the row never
      // landed done, never stored its rows, and the stuck sweep eventually
      // called it failed. 'completed'/'finished' stay accepted so a crawler
      // that renames its success does not silently stall this again.
      if (progress !== 'done' && progress !== 'completed' && progress !== 'finished') {
        // The mid-crawl read is free and carries the crawl's own counters,
        // which is what the tab needs to show progress instead of an
        // unqualified spinner. Stored against the still-'posted' row: status
        // untouched, because a half-finished crawl rendered as done reads as
        // "no issues found" rather than "not measured yet".
        await pool.query(
          `update seo_audit_runs set summary = ${KEEP_LIST_SUMMARY}
            where id = $1 and status = 'posted'`,
          [run.id, JSON.stringify(summary)],
        );
        bust(ws);
        return;
      }

      // S50 — THE ROWS STAY ON THE CRAWLER. Until this the poll copied every
      // row of the crawl into `pages`, one jsonb blob, and crawls were capped
      // [removed when published: a note that named a real site or a private business detail]
      // land that way. What this row keeps is the summary and the findings,
      // and `pages` is written NULL: the room reads the rows from the crawler
      // a page at a time (seo-audit-rows.mjs), for as long as this row exists
      // — the crawler holds a workspace's run until the workspace deletes it.
      // Runs stored before this keep their blob, and the room reads it.
      //
      // ONE WINDOW OF ONE ROW is all this asks for: it carries the run's two
      // counts and THE SITE AS A WHOLE (S8) — pass, fail, or "we did not
      // look" — which the crawler works out over the whole run, not the
      // window. Stored with the run, because it is a fact about that crawl and
      // not about the site today.
      //
      // HELD TO THE SAME CONTRACT AS THE SUMMARY. Measured on production
      // 2026-09-02: a sixteen-page crawl landed done with no pages because a
      // read had failed and the row was written done anyway. A failed read
      // leaves the row posted for the next read; it is never a fact about the
      // site.
      const window = await spiderNativePage(env, { ws, runId: run.task_id, limit: 1, offset: 0 });
      const rowsOnCrawler = Number(window?.total);
      if (!Number.isFinite(rowsOnCrawler)) return;
      // GUARDED ON `posted`: the stream-driven tab re-reads twice when a crawl
      // ends, and two polls racing here must not let a later, emptier write
      // land over an earlier good one.
      const landed = await pool.query(
        `update seo_audit_runs
            set status = 'done', summary = ${KEEP_LIST_SUMMARY}, pages = null, finished_at = now(), bytes_fetched = $3, cpu_seconds = $4
          where id = $1 and status = 'posted'`,
        [
          run.id,
          JSON.stringify({
            ...summary,
            // Every row the crawl stored, all of them readable from the
            // crawler. Nothing was left behind, so nothing is truncated.
            rowsStored: rowsOnCrawler,
            truncated: false,
            site: Array.isArray(window?.site) ? window.site : [],
            // CRAWLER S38 — the agent level, the health per adopted pillar
            // and the 103 checks, kept whole by name (or why there are none).
            // CVL-461 S17: when the site's probes were sent is kept only while seo_site_probe_cache is on (it brings Check now).
            agentReadiness: withoutCheckedAt(await spiderAgentReadiness(env, { ws, runId: run.task_id }), await isFlagOn(pool, 'seo_site_probe_cache')),
          }),
          ...meteringOf(status),
        ],
      );
      bust(ws);
      // Only the poll that won the `posted` guard meters the crawl's Jev spend
      // and starts the chain, so each crawl is billed once. The meter goes
      // first: the chain's paid steps read today's spend, which now includes
      // this crawl's model calls. A failed ledger write is logged, never a
      // reason to hold the chain back.
      if ((landed?.rowCount ?? 0) > 0) {
        await meterJevCost(pool, ws, jevCostOf(status), JEV_CRAWL_RUN_TYPE, { ...jevFactsOf(status, run.task_id), actionKind: 'background' }) // owner 2026-10-16: the five judgements on the site's own pages are included — recorded, never charged (was PT-Q8 a)
          .catch((e) => console.error('[seo-audit] jev meter failed:', e.message));
        // CVL-446 B3/B4: a draft whose page this crawl found live and matching is published, and its to-do closed.
        await publishShippedDrafts(rq, ws, async () => (await crawlRows(env, ws, (await rq(`select task_id, provider, pages, summary from seo_audit_runs where id = $1`, [run.id]))[0])).rows)
          .catch((e) => console.error('[seo-audit] shipped-drafts check failed:', e.message));
        // CVL-482 2.1: each published brief page read back from this crawl ticks its checklist and is confirmed live
        // (time-boxed; ctx.briefTickUntil is a sweep's shared deadline for every crawl it lands).
        // CVL-750 (3 Nov): a read-back that throws no longer skips the fill and the chain below.
        await tickPublishedBriefs(rq, ws, run.task_id, (url) => spiderPageFacts(env, { ws, runId: run.task_id, url }), { until: ctx.briefTickUntil ?? Infinity })
          .catch((e) => console.error('[seo-audit] brief read-back failed:', e.message));
        // CVL-750 S1 (flag business_facts, off). What it did is always logged; a fill the deadline stopped is finished by
        // the sweep's catch-up (catchUpBusinessFacts, seo-flow-cron.mjs).
        await fillBusinessFacts(rq, ws, run.task_id, { env, isFlagOn, pool, until: ctx.briefTickUntil ?? Infinity })
          .then((out) => console.log('[business-facts] fill', ws, run.task_id, JSON.stringify(out)), (e) => console.error('[business-facts] fill failed:', e.message));
        await onCrawlDone(ws, run.id).catch((e) => console.error('[seo-flow] enqueue failed:', e.message));
      }
    } catch (err) {
      // CRAWLER A3 — logged and counted on the run (notePollFailure), so the
      // room can say the crawler is unreachable instead of a silent spinner.
      console.warn(`[seo-audit] could not read run ${run.task_id} from the crawler: ${err?.message ?? err}`);
      await notePollFailure(pool, run.id).then(() => bust(ws)).catch(() => {});
      // Crawler unreachable mid-poll: the row stays 'posted' and the next read
      // tries again. Never recorded as failed on our own transport weather.
    }
  }

  /**
   * CRAWLER S38 — A FINISHED CRAWL WHOSE AGENT-READINESS READ FAILED, READ
   * AGAIN. The finished crawl is not held back for it (its findings and rows
   * are the room's first job), so a timeout at that moment would otherwise
   * stay "unread" for good. The newest such crawl of the site is re-read here,
   * on the room's own read path, and only an answer replaces `unread`: a
   * report the crawler does not hold, or a contract this app cannot read, is
   * final. A claimed free scan is never re-read: it crosses the public tenant
   * line once, at the claim.
   *
   * BOUNDED, because it sits on the room's read path: a short timeout, and
   * only for a crawl finished in the last day. After that "could not be read"
   * stands as the stored answer rather than costing every read a request.
   */
  async function rereadAgentReadiness(ws) {
    if (!hasSpiderCredentials(env)) return;
    const { rows } = await pool.query(
      `select id, task_id from seo_audit_runs
        where workspace_id = $1 and status = 'done' and provider = 'spider' and source is distinct from 'free-scan'
          and summary -> 'agentReadiness' ->> 'reason' = 'unread'
          and finished_at > now() - interval '1 day'
        order by started_at desc limit 1`,
      [ws],
    );
    const run = rows[0];
    if (!run) return;
    const next = await spiderAgentReadiness(env, { ws, runId: run.task_id, timeoutMs: 5_000 });
    if (next.reason === 'unread') return;
    await pool.query(
      `update seo_audit_runs set summary = jsonb_set(summary, '{agentReadiness}', $2::jsonb)
        where id = $1 and summary -> 'agentReadiness' ->> 'reason' = 'unread'`,
      [run.id, JSON.stringify(next)],
    );
    bust(ws);
  }

  /** Free crawl poll: a posted audit run's readback costs nothing, so the
   *  READ route finishes it. Errors leave the row 'posted' — a transient
   *  poll failure is not a failed crawl. */
  async function pollAudit(ws) {
    // THE STUCK SWEEP, BEFORE THE READ. A run past the limit is not still
    // crawling — nothing is coming back for it — and `failed` is the status
    // that says "we could not measure", which is exactly true. It runs here,
    // on the read path, because that is the only code that touches a
    // workspace's audit runs on a schedule an owner can feel: opening the tab.
    //
    // WRAPPED, like every other write in this file. It is housekeeping, and a
    // housekeeping failure is not a reason to refuse the read: unwrapped, a
    // failed UPDATE rejected out of `pollAudit` and the route answered 502 for
    // a workspace that may have had nothing stuck in it at all. Our own
    // weather is not a fact about the customer's site.
    try {
      if (await sweepStuckRuns(pool, ws) > 0) bust(ws);
    } catch {
      // Fall through to the read.
    }
    try {
      await rereadAgentReadiness(ws);
    } catch {
      // Housekeeping too: the next read tries again.
    }

    const { rows } = await pool.query(
      `select id, task_id, provider from seo_audit_runs
        where workspace_id = $1 and status = 'posted' and task_id is not null and task_id not like 'recheck-%' -- CVL-461 S9: no crawler run
        order by started_at desc limit 1`,
      [ws],
    );
    const run = rows[0];
    if (!run) return;
    // ONE PROVIDER (S34). Crawls are ours: the spider replaced DataForSEO's
    // `on_page` lane, and this function used to keep a second branch that
    // polled the vendor for rows posted before the swap.
    //
    // WHY IT IS GONE RATHER THAN KEPT FOR THOSE ROWS. Nothing can arrive for
    // them any more: the last DataForSEO crawl was posted before the provider
    // swap, the stuck sweep above has long since marked anything that old
    // `failed` — which is exactly true, we could not measure it — and their
    // stored summaries stay readable as history either way. What the branch
    // cost while it sat here is the thing the design calls out: a second
    // vocabulary for the same question, maintained for good.
    //
    // A row from that era is left alone rather than polled: `provider` says who
    // measured it, and a crawl we have no client for is not a crawl we can
    // finish.
    if (run.provider !== 'spider') return;
    return pollSpiderAudit(ws, run);
  }

  return { pollAudit, pollSpiderAudit, rereadAgentReadiness };
}
