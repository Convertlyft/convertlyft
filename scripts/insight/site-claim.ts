/**
 * CVL-530 — ONE INSIGHT CHECK OF A SITE AT A TIME (migration 0495). Monday's insight-cron and the after-crawl check
 * (after-crawl.ts) both run a site's check; each claims the site first with one atomic upsert on its 'insights' row
 * in todo_source_checks. A claim is taken when the row has none or its claimed_until has passed (a crashed holder's
 * claim is taken over), and let go by its holder when the run ends. No advisory lock: a session lock leaks on the
 * :6543 pooler, and an xact lock idles a pooled client for the whole run.
 */
import { randomUUID } from 'node:crypto';
import type { PgDriver } from '../../packages/db/src/driver';

/** The after-crawl check gives up on one site after this long (after-crawl.ts). */
export const SITE_DEADLINE_MS = 90_000;
/** An after-crawl claim outlives its deadline a little, so a site given up on is not taken while its work may still
 *  be finishing; Monday's job waits at most this long for one. */
export const AFTER_CRAWL_CLAIM_MS = SITE_DEADLINE_MS + 30_000;
/** Monday's claim on one site: longer than any weekly pass of one site. */
export const WEEKLY_CLAIM_MS = 30 * 60_000;
const WAIT_STEP_MS = 5_000;
/** Monday's job, as job_runs names it (scripts/insight-cron.ts JOB_INSIGHTS). */
export const WEEKLY_JOB = 'insight-weekly';

/**
 * CVL-543: a weekly run's id, `<its start, epoch ms>:<id>`: scripts/run-job.ts hands each attempt one
 * (CVL_JOB_RUN_ID) and names it on the failure marker it writes; a run started some other way makes its own.
 */
export const RUN_ID = /^[0-9]+:[A-Za-z0-9-]{1,64}$/;
export function weeklyRunId(env: string | undefined, startedMs: number = Date.now()): string {
  const given = env?.trim();
  return given && RUN_ID.test(given) ? given : `${Math.floor(startedMs)}:${randomUUID()}`;
}
/** A weekly run's holder: `weekly:<run id>`, so a later run can tell whether that run has ended. */
export const weeklyHolder = (runId: string): string => `weekly:${runId}`;

/**
 * A weekly claim whose run has ENDED: a job_runs marker for Monday's job since that run started that NAMES that run
 * (counts.claim_holder = its run id): its own end marker, or the failure marker scripts/run-job.ts writes when it dies.
 * A marker naming no run (another run's, an older run-job's) ends nothing.
 */
const ENDED_WEEKLY = `todo_source_checks.claimed_by ~ '^weekly:[0-9]+:'
  and exists (select 1 from job_runs j
               where j.job = '${WEEKLY_JOB}'
                 and j.ran_at >= to_timestamp(split_part(todo_source_checks.claimed_by, ':', 2)::bigint / 1000.0)
                 and j.counts->>'claim_holder' is not null
                 and 'weekly:' || (j.counts->>'claim_holder') = todo_source_checks.claimed_by)`;

/**
 * Claim `ws` for `holder` for `ttlMs`; `crawl` (after-crawl only) records the crawl being tried. True when taken.
 * `takeOverEnded` (Monday's job only) also takes a claim whose weekly run has ended (a crash): never a live one.
 */
export async function claimSite(
  db: PgDriver, ws: string, holder: string, ttlMs: number, crawl: string | null = null, takeOverEnded = false,
): Promise<boolean> {
  const rows = await db.query<{ ok: number }>(
    `insert into todo_source_checks (workspace_id, source, claimed_until, claimed_by, attempted_crawl)
     values ($1, 'insights', now() + $3::int * interval '1 millisecond', $2, $4)
     on conflict (workspace_id, source) do update set
       claimed_until = excluded.claimed_until, claimed_by = excluded.claimed_by,
       attempted_crawl = coalesce(excluded.attempted_crawl, todo_source_checks.attempted_crawl)
     where todo_source_checks.claimed_until is null or todo_source_checks.claimed_until <= now()
        or ($5::boolean and ${ENDED_WEEKLY})
     returning 1 as ok`,
    [ws, holder, Math.round(ttlMs), crawl, takeOverEnded]);
  return rows.length > 0;
}

/** Let go of `holder`'s claim on `ws` (another holder's claim is left alone). */
export async function releaseSite(db: PgDriver, ws: string, holder: string): Promise<void> {
  await db.exec(
    `update todo_source_checks set claimed_until = null, claimed_by = null
      where workspace_id = $1 and source = 'insights' and claimed_by = $2`, [ws, holder]);
}

/**
 * Monday's claim (`holder` from weeklyHolder): takes a crashed weekly run's claim at once, and waits while an
 * after-crawl check holds the site (at most AFTER_CRAWL_CLAIM_MS, after which its claim has expired and is taken
 * over). False only when the site is still held then (another weekly run, still running).
 */
export async function claimForWeekly(
  db: PgDriver, ws: string, holder: string,
  o: { sleep?: (ms: number) => Promise<void>; waitMs?: number; now?: () => number } = {},
): Promise<boolean> {
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const now = o.now ?? Date.now;
  const until = now() + (o.waitMs ?? AFTER_CRAWL_CLAIM_MS + WAIT_STEP_MS);
  for (;;) {
    if (await claimSite(db, ws, holder, WEEKLY_CLAIM_MS, null, true)) return true;
    if (now() >= until) return false;
    await sleep(WAIT_STEP_MS);
  }
}
