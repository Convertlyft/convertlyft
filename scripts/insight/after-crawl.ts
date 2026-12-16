/**
 * CVL-530 — A FINISHED CRAWL RUNS ITS SITE'S INSIGHT CHECK, instead of What to do waiting for Monday.
 *
 * The crawl lands where the SEO room's poll writes its seo_audit_runs row 'done' (apps/web/seo-audit-poll.mjs,
 * run by the 5-minute sweep and the crawler's finish callback). That code is plain ESM on Vercel and cannot run
 * this TypeScript pass, so the landed row IS the queue: the 5-minute page-types job (scripts/page-types-cron.ts)
 * takes each site whose crawl finished after its insights last ran, as it takes the crawls nobody has typed yet.
 * Only a finished crawl that is not failed, not a list re-check and not a free scan counts: lastCrawl's rules
 * (apps/web/seo-room-dashboard.mjs).
 *
 * A CRAWL-DAY RUN IS NOT MONDAY'S (runWorkspace kind 'after_crawl', persistRun's run_kind 'after_crawl'): it adds
 * the findings that are new and makes them to-dos, the weekly run's own rows (todos(workspace_id, problem_key),
 * problem_key = 'insight:' || insights.stable_key; neither key holds a week). It changes no finding Monday wrote
 * (status, numbers, prediction, Do line), resolves and regresses nothing, judges no prediction, learns nothing,
 * words no Do line, drafts nothing, and sends nothing (notify-jobs reads weekly runs only). It reads the rules
 * switched off and the tiers mode Monday's last run used (insight_runs), not this service's environment.
 *
 * ONE CHECK OF A SITE AT A TIME, INSIDE ITS TIME. Each site is claimed before it starts (site-claim.ts, 0495; Monday's
 * job claims too), the claim records the crawl tried so one crawl is tried once, no site is started once BUDGET_MS has
 * passed, and one site is given up on at SITE_DEADLINE_MS: marked failed, reported, and the pass stops.
 *
 * Runtime flag insights_on_crawl_done, default OFF.
 */
import { randomUUID } from 'node:crypto';
import type { PgDriver } from '../../packages/db/src/driver';
import { RULES_OFF_REASON } from '../../packages/db/src/insight/fire';
import type { TiersMode } from '../../packages/db/src/insight/engine';
import { recordJobRun } from '../../packages/db/src/job-runs';
import { AFTER_CRAWL_JOB } from '../../packages/db/src/ops-alerts';
import { isFlagOn } from '../../packages/db/src/runtime-flags';
import { captureAndSend } from '../../packages/db/src/server-errors';
import { afterProducer, markSourceFailed } from '../../packages/db/src/todos';
import { AFTER_CRAWL_CLAIM_MS, SITE_DEADLINE_MS, claimSite, releaseSite } from './site-claim';
import { lastCompleteDay } from './windows';
import { runWorkspace } from './run-workspace';

export const INSIGHTS_ON_CRAWL_FLAG = 'insights_on_crawl_done';
export { AFTER_CRAWL_JOB };
/** Sites checked per pass at most, the oldest finished crawl first; the rest wait for the next pass. */
export const AFTER_CRAWL_SITES = 3;
/* [removed when published: a note that named a real site or a private business detail] */
export const BUDGET_MS = 120_000;

/**
 * Each site's newest crawl (lastCrawl's rules) that finished in the last day AFTER its insights last ran, ok or
 * failed (todo_source_checks), that no after-crawl check has tried yet (attempted_crawl) and that nobody holds now.
 */
export const CRAWLS_AWAITING_INSIGHTS_SQL = `
  select n.workspace_id, n.crawl_id
    from (select distinct on (r.workspace_id) r.workspace_id, r.id::text crawl_id, r.finished_at
            from seo_audit_runs r
           where r.status = 'done' and coalesce(r.source, 'app') not in ('list', 'free-scan')
             and r.finished_at > now() - interval '1 day'
           order by r.workspace_id, r.finished_at desc) n
    left join todo_source_checks c on c.workspace_id = n.workspace_id and c.source = 'insights'
   where n.finished_at > greatest(coalesce(c.last_ok_at, '-infinity'), coalesce(c.last_failed_at, '-infinity'))
     and c.attempted_crawl is distinct from n.crawl_id
     and (c.claimed_until is null or c.claimed_until <= now())
   order by n.finished_at, n.workspace_id
   limit $1`;

/** The rules switched off and the tiers mode of the site's last weekly run (none yet: this service's defaults). */
export async function weeklySettings(db: PgDriver, ws: string): Promise<{ tiers?: TiersMode; rulesOff?: string[] }> {
  const [r] = await db.query<{ tiers_mode: string | null; off: string[] | null }>(
    `select tiers_mode,
            (select array_agg(distinct d->>'ruleId') from jsonb_array_elements(
               case when jsonb_typeof(suppressed_detail) = 'array' then suppressed_detail else '[]'::jsonb end) d
              where d->>'reason' = $2) off
       from insight_runs where workspace_id = $1 and run_kind = 'weekly' order by computed_at desc limit 1`, [ws, RULES_OFF_REASON]);
  if (!r) return {};
  const tiers = r.tiers_mode === 'on' || r.tiers_mode === 'shadow' || r.tiers_mode === 'off' ? r.tiers_mode : undefined;
  return { ...(tiers ? { tiers } : {}), rulesOff: r.off ?? [] };
}

/** How far under the site's deadline each statement's server-side timeout ends (a tenth of a shorter deadline). */
export const STATEMENT_MARGIN_MS = 2_000;

/**
 * `db` for one site's check, bounded on the server: every statement runs in its own transaction (and every
 * transaction the check opens, persistRun's) under `set local statement_timeout` = the time left before `deadline`
 * less STATEMENT_MARGIN_MS, so a site given up on has its query cancelled by Postgres rather than left running; past
 * that point no statement is started. `set local`, never a session SET: Supavisor's transaction mode would leak a
 * session setting to other clients (CVA-60, 2026-10-23).
 */
export function boundedDb(db: PgDriver, deadline: number, marginMs = STATEMENT_MARGIN_MS, clock: () => number = Date.now): PgDriver {
  const capped = async <T>(fn: (tx: PgDriver) => Promise<T>): Promise<T> => {
    const ms = Math.floor(deadline - clock() - marginMs);
    if (ms <= 0) throw new Error('past the site\'s deadline: no statement started');
    return db.transaction(async (tx) => {
      await tx.exec(`set local statement_timeout = ${ms}`);
      return fn(tx);
    });
  };
  return {
    query: (sql, params) => capped((tx) => tx.query(sql, params)),
    exec: (sql, params) => capped((tx) => tx.exec(sql, params)),
    transaction: (fn) => capped(fn),
    close: () => db.close(),
  };
}

type Result = { ran: string[]; failed: string[] };
type Run = (db: PgDriver, ws: string, to: string, opts: Parameters<typeof runWorkspace>[3]) => Promise<unknown>;
type Capture = (service: string, error: unknown, context: { workspace: string; step?: string }) => Promise<unknown>;

export async function insightsAfterCrawl(
  db: PgDriver,
  opts: { now?: Date; limit?: number; budgetMs?: number; clock?: () => number; deadlineMs?: number; run?: Run; capture?: Capture } = {},
): Promise<Result> {
  const out: Result = { ran: [], failed: [] };
  if (!(await isFlagOn(db, INSIGHTS_ON_CRAWL_FLAG))) return out;
  const clock = opts.clock ?? Date.now;
  const started = clock();
  const now = opts.now ?? new Date();
  const run = opts.run ?? runWorkspace;
  const capture = opts.capture ?? captureAndSend;
  const deadlineMs = opts.deadlineMs ?? SITE_DEADLINE_MS;
  const holder = `after_crawl:${randomUUID()}`;
  const due = await db.query<{ workspace_id: string; crawl_id: string }>(CRAWLS_AWAITING_INSIGHTS_SQL, [opts.limit ?? AFTER_CRAWL_SITES]);
  for (const { workspace_id: ws, crawl_id: crawl } of due) {
    if (clock() - started >= (opts.budgetMs ?? BUDGET_MS)) break;
    // Another pass or Monday's job has it now: theirs.
    if (!(await claimSite(db, ws, holder, Math.max(AFTER_CRAWL_CLAIM_MS, deadlineMs), crawl))) continue;
    let gaveUp = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Every statement of the site's check is cancelled on the server a little before the deadline (boundedDb).
      // CVL-543: on the pass's own clock, as the budget is.
      const site = boundedDb(db, clock() + deadlineMs, Math.min(STATEMENT_MARGIN_MS, Math.floor(deadlineMs / 10)), clock);
      const work = (async () => {
        await run(site, ws, lastCompleteDay(now), { now, kind: 'after_crawl', ...(await weeklySettings(site, ws)) });
        if (!gaveUp) await afterProducer(site, ws, 'insights', true);
      })();
      work.catch(() => {}); // a site given up on may still fail later: already reported
      await Promise.race([work, new Promise<never>((_, reject) => {
        timer = setTimeout(() => { gaveUp = true; reject(new Error(`gave up after ${deadlineMs} ms`)); }, deadlineMs);
      })]);
      out.ran.push(ws);
      await releaseSite(db, ws, holder);
    } catch (err) {
      // One site's failure: logged, reported, marked stale (as Monday's job does). Never the crawl's or the pass's.
      // CVA-219: the read it failed in (windows.ts named()), which a stack of parallel reads does not say.
      const step = (err as { step?: unknown } | null)?.step;
      const at = typeof step === 'string' ? { step } : {};
      console.error(`[insights-after-crawl] ${ws}${at.step ? ` (${at.step})` : ''}: ${String((err as Error)?.message ?? err).slice(0, 300)}`);
      await capture(`job:${AFTER_CRAWL_JOB}`, err, { workspace: ws, ...at }).catch(() => {});
      await markSourceFailed(db, ws, 'insights').catch((e: unknown) => console.error(`[insights-after-crawl] ${ws}: could not mark it failed: ${String(e).slice(0, 200)}`));
      out.failed.push(ws);
      // A site given up on keeps its claim until it expires (its work may still be running) and ends the pass.
      if (gaveUp) break;
      await releaseSite(db, ws, holder).catch(() => {});
    } finally {
      clearTimeout(timer);
    }
  }
  // CVL-863 B2: a pass that checked a site writes its own job_runs row, naming each failed site (counts.failed_sites,
  // read by big_site_job_failed). A pass with nothing to check writes none: the 5-minute job would bury the last
  // attempt under no-op rows.
  if (out.ran.length + out.failed.length > 0) {
    await recordJobRun(db, {
      job: AFTER_CRAWL_JOB,
      outcome: out.failed.length ? 'failed' : 'ok',
      counts: { ran: out.ran.length, failed: out.failed.length, failed_sites: out.failed },
      detail: out.failed.length ? `failed ${out.failed.length}: ${out.failed.join(', ')}` : null,
    }).catch((e: unknown) => console.error(`[insights-after-crawl] job_runs not written: ${String(e).slice(0, 200)}`));
  }
  return out;
}
