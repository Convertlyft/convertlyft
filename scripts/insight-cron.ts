/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * One run per workspace: compute this week's signals and the week before it,
 * fire the rules, verify every prediction that has come due, fold the verdicts
 * back into the rules, and write the ranked list.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *     npm run --silent insights >> /var/log/cvl-insights.log 2>&1
 *
 * Monday 07:00 UTC, an hour after the daily digest, so a Monday morning holds
 * a finished week rather than two jobs racing for the same connection.
 *
 * ORDER MATTERS. Verify BEFORE persist: the verdict has to be measured against
 * the baseline the finding was issued with, and persisting first would re-arm
 * predictions on rows that were about to be judged. Learn LAST, because its
 * only inputs are verdicts that already exist.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with
 * extensionless relative imports, which Node's ESM resolver cannot follow —
 * the same reason `digest-cron.ts` runs this way, and `vite-node` is a pinned
 * entry in `dependencies` for the same reason too.
 *
 * Arguments (all optional):
 *   --workspace=<uuid>  one workspace instead of the estate
 *   --to=<YYYY-MM-DD>   pretend the week ended then (a backfill or a repair)
 *   --dry-run           compute and print; write nothing
 *   --json              with --dry-run: old (INSIGHT_TIERS=off) vs new (on)
 *                       outcome per candidate, held-back ones included, as JSON
 *
 * Environment: INSIGHT_TIERS=on|shadow|off (default on) — #4 strength tiers,
 * shadow records the tier but admits by the old 0.12 floor, off is the old path.
 *   --candidates=<glob> one or more JSON documents from the operator's lane
 *                       readers (`tools/*.py`), admitted through
 *                       `insight/external.ts` and ranked beside the rules.
 *                       Comma-separated paths; a refused row lands in the
 *                       run's suppressed list rather than vanishing.
 */

import { readFileSync } from 'node:fs';
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { isFlagOn } from '../packages/db/src/runtime-flags';
import { recordJobRun } from '../packages/db/src/job-runs';
import { archivedReach, insightReach } from '../packages/db/src/events-read';
import { shadowSummary } from '../packages/db/src/insight/claim-checks';
import { jevCalibrate } from './insight/jev-calibrate';
import { captureAndSend } from '../packages/db/src/server-errors';
import type { ExternalCandidateDoc } from '../packages/db/src/insight/external';
import { lastCompleteDay } from './insight/windows';
import { runWorkspace } from './insight/run-workspace';
import { afterProducer } from '../packages/db/src/todos';
import { claimForWeekly, releaseSite, weeklyHolder, weeklyRunId, WEEKLY_JOB } from './insight/site-claim';

// The job's pieces live in scripts/insight/ (split 2026-10-12, no change in
// behaviour). Re-exported so every caller keeps the one import path.
export { digestSeoForTests, withCrawlRows } from './insight/seo-digest';
export { conversionEventKeys, stepLabel, watchableFunnels, windowFor } from './insight/windows';
export { runWorkspace } from './insight/run-workspace';

export const JOB_INSIGHTS = WEEKLY_JOB; // 'insight-weekly'

/** CVL-461: the weekly Jev calibration (OpenRouter spend, a site's text to the checker, the Telegram push) runs only
 *  while this runtime flag is on. Default OFF. */
export const JEV_CALIBRATION_FLAG = 'jev_calibration';

/** CVL-388 S12b: label the week's checks and prove each group's floor; a failure costs the floors a week, not the run. */
export async function calibrationStep(
  db: Parameters<typeof jevCalibrate>[0],
  { skip }: { skip: boolean },
  deps: { isFlagOn: (db: never, name: string) => Promise<boolean>; jevCalibrate: typeof jevCalibrate } = { isFlagOn, jevCalibrate },
): Promise<Awaited<ReturnType<typeof jevCalibrate>> | null> {
  if (skip || !(await deps.isFlagOn(db as never, JEV_CALIBRATION_FLAG))) return null;
  return deps.jevCalibrate(db).catch((error: unknown) => {
    console.error('jev calibration failed:', (error as Error).message);
    return null;
  });
}

/** The weekly marker's calibration counts. CVL-943: `calibration_groups` is the claim groups fitted, null when no
 *  calibration came back (off, dry or failed), so a check tells a run that fitted none from one that did not run. */
export function calibrationCounts(c: Awaited<ReturnType<typeof calibrationStep>>) {
  return { calibration_cost_usd: c?.costUsd ?? 0, calibration_groups_live: c?.live ?? 0, calibration_disputed: c?.disputed ?? 0, calibration_groups: c ? c.groups : null };
}

/** CVL-846 S9: why a site was skipped, led by the read that failed when it names one (insight/windows.ts named()). */
export function skipReason(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  const step = err instanceof Error ? (err as Error & { step?: unknown }).step : undefined;
  return typeof step === 'string' && step ? `${step}: ${message}` : message;
}

/** A site the weekly run skipped, and why (CVL-786: counts.skipped_sites). */
export interface SkippedSite { workspace: string; name: string; reason: string }

/**
 * CVL-388 S0: one workspace that throws is skipped, not the estate's run: the others still run, and each skipped one
 * also reaches platform_errors on its own.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * when other sites finished: run-job does not retry it (scripts/run-job.ts), since a retry re-runs every site and
 * times out on the same one again. Every site failing is a whole-run failure, which run-job retries.
 */
export function insightOutcome(done: number, failures: readonly SkippedSite[]): {
  outcome: 'ok' | 'failed'; partial: boolean; skipped: number; skippedSites: SkippedSite[]; detail: string | null;
} {
  return {
    outcome: failures.length > 0 ? 'failed' : 'ok',
    partial: failures.length > 0 && done > 0,
    skipped: failures.length,
    skippedSites: failures.map((f) => ({ ...f, reason: f.reason.slice(0, 200) })),
    detail: failures.length ? `skipped ${failures.length}: ${failures.map((f) => `${f.name}: ${f.reason}`).join('; ')}`.slice(0, 2000) : null,
  };
}

/**
 * CVL-786: the run's job_runs marker and whether the process exits 1, from its outcome and the rest of its counts.
 * run-job reads counts.partial to skip the retry, and the "newest good run" reads (job-registry.mjs DID_WORK_SQL) count
 * a partial run as one that did its work; the exit is 1 only for a whole-run failure.
 */
export function weeklyMarker(result: ReturnType<typeof insightOutcome>, counts: Record<string, unknown>): {
  outcome: 'ok' | 'failed'; counts: Record<string, unknown>; detail: string | null; exitFailed: boolean;
} {
  return {
    outcome: result.outcome,
    counts: { ...counts, skipped: result.skipped, partial: result.partial, skipped_sites: result.skippedSites },
    detail: result.detail,
    exitFailed: result.outcome === 'failed' && !result.partial,
  };
}

/** CVL-863 A3 (Orch, 10 Nov): each statement of a site's weekly run may take this long. The heatmap read measured
 * [removed when published: a note that named a real site or a private business detail]
 *  ponytail: one timeout for every read of the run; ceiling = the heatmap read grows with a week of points on the
 * [removed when published: a note that named a real site or a private business detail] */
export const WEEKLY_STATEMENT_TIMEOUT_MS = 600_000;

/**
 * `db` for one site's weekly run: every statement runs in its own transaction under `set local statement_timeout`
 * [removed when published: a note that named a real site or a private business detail]
 * SET: Supavisor's transaction mode would leak a session setting to other clients (CVA-60). This job only; the claim,
 * the to-dos and the job's own row use `db` as before.
 */
export function weeklyDb(db: PgDriver, ms = WEEKLY_STATEMENT_TIMEOUT_MS): PgDriver {
  const timed = <T>(fn: (tx: PgDriver) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await tx.exec(`set local statement_timeout = ${ms}`);
      return fn(tx);
    });
  return {
    query: (sql, params) => timed((tx) => tx.query(sql, params)),
    exec: (sql, params) => timed((tx) => tx.exec(sql, params)),
    transaction: timed,
    close: () => db.close(),
  };
}

const arg = (name: string): string | undefined => {
  const hit = process.argv.slice(2).find((a) => a.startsWith(`--${name}=`));
  return hit?.slice(name.length + 3);
};
const flag = (name: string): boolean => process.argv.slice(2).includes(`--${name}`);

async function main(): Promise<void> {
  const db = await openDriver();
  const now = new Date();
  const to = arg('to') ?? lastCompleteDay(now);
  const dryRun = flag('dry-run');
  // #4: with --dry-run, print one JSON document of old-vs-new outcomes per
  // candidate (suppressed included) instead of the ranked list. Writes nothing.
  const json = dryRun && flag('json');
  const reports: Array<Record<string, unknown>> = [];
  // Lane-reader output, if the caller ran any. Read once for the whole estate:
  // a document names its own workspace-agnostic producer, and a reader that
  // emitted nothing simply contributes no candidates.
  // A reader that did not run, or wrote nothing readable, costs its own
  // candidates and nothing else — the same rule the engine already applies to
  // a rule that throws. The first version of this read threw ENOENT and took
  // the whole estate down over one absent file.
  const candidateDocs: ExternalCandidateDoc[] = (arg('candidates') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((path): ExternalCandidateDoc => {
      try {
        return JSON.parse(readFileSync(path, 'utf8')) as ExternalCandidateDoc;
      } catch (err) {
        console.warn(`insight-cron: skipping ${path} — ${(err as Error).message}`);
        return { producer: path, candidates: [] };
      }
    });
  const only = arg('workspace');
  const totals = { workspaces: 0, issued: 0, suppressed: 0, verified: 0, archived: 0 };
  let failed: string | null = null;
  const failures: SkippedSite[] = [];

  try {
    const workspaces = only
      ? [{ id: only, name: only }]
      : await db.query<{ id: string; name: string }>('select id, name from workspaces order by name');

    // CVL-530: each site is claimed before its run (0495), so an after-crawl check (scripts/insight/after-crawl.ts)
    // and this run never check one site at once; this run waits for one in flight. A dry run writes nothing: no claim.
    // The holder names this run (CVL-543: run-job's CVL_JOB_RUN_ID, `<start ms>:<id>`), so the next run takes this run's
    // claims at once once this run's end marker, or run-job's failure marker for it, names it (site-claim.ts).
    const runId = weeklyRunId(process.env.CVL_JOB_RUN_ID, now.getTime());
    const holder = weeklyHolder(runId);
    for (const w of workspaces) {
      let claimed = false;
      // CVL-582 S17c GATE 7: an operator's --to (a backfill) can reach an archived month; the scheduled run (last week)
      // never can. The rules read the last 28 days and the window before it, so 150 days back covers them with room.
      // Such a site is skipped with a line, not failed: it is the flag's range that is wrong, not the site.
      const archived = arg('to') ? await archivedReach(db, w.id, ...insightReach(to)) : null;
      if (archived) {
        totals.archived += 1;
        console.log(`${w.name}: skipped (--to=${to}): ${archived}`);
        continue;
      }
      try {
        if (!dryRun) {
          // A claim that cannot be written (0495 not applied yet) never costs a site its weekly run: it runs unclaimed.
          const got = await claimForWeekly(db, w.id, holder).catch((error: unknown) => {
            console.warn(`insight-cron: ${w.name}: no claim (${String((error as Error)?.message ?? error).slice(0, 200)}); running unclaimed`);
            return null;
          });
          if (got === false) throw new Error('another weekly run holds this site');
          claimed = got === true;
        }
        const r = await runWorkspace(weeklyDb(db), w.id, to, { dryRun, json, now, candidateDocs });
        // CVL-388 S8: the site's open findings become its to-dos (packages/db/src/todos.ts).
        if (!dryRun) await afterProducer(db, w.id, 'insights', true);
        if (r.report) reports.push({ workspace: w.id, name: w.name, ...r.report });
        totals.workspaces += 1;
        totals.issued += r.issued;
        totals.suppressed += r.suppressed;
        totals.verified += r.verified;
        if (!json) {
          console.log(
            `${w.name}: ${r.issued} issued, ${r.suppressed} suppressed, ${r.verified} verified (week ending ${to})`,
          );
        }
      } catch (err) {
        // One workspace's bad payload must not cost the estate its run.
        failures.push({ workspace: w.id, name: w.name, reason: skipReason(err) });
        console.error(`${w.name} failed:`, (err as Error).message);
        if (!dryRun) await captureAndSend(`job:${JOB_INSIGHTS}`, err, { workspace: w.id });
        if (!dryRun) await afterProducer(db, w.id, 'insights', false); // stale, not cleared
      } finally {
        if (claimed) await releaseSite(db, w.id, holder).catch(() => {});
      }
    }

    const result = insightOutcome(totals.workspaces, failures);
    // CVL-388 S12 (for S12b): the week's shadow Do-line checks per kind, and what they cost the platform.
    const shadow = dryRun ? null : await shadowSummary(db, new Date(now.getTime() - 7 * 86_400_000).toISOString()).catch(() => null);
    if (shadow) console.log(JSON.stringify({ level: 'info', message: 'do line shadow summary', ...shadow }));
    // CVL-388 S12b, behind jev_calibration (default OFF): calibrationStep above.
    const calibration = await calibrationStep(db, { skip: dryRun || Boolean(only) });
    // CVL-530/543: claim_holder (this run's id) ends this run's site claims for the next weekly run (ENDED_WEEKLY).
    const marker = weeklyMarker(result, { ...totals, claim_holder: runId, do_line_cost_usd: shadow?.costUsd ?? 0, do_lines_checked: shadow?.lines.checked ?? 0,
      ...calibrationCounts(calibration) });
    failed = marker.exitFailed ? marker.detail : null;
    if (!dryRun) await recordJobRun(db, { job: JOB_INSIGHTS, outcome: marker.outcome, counts: marker.counts, detail: marker.detail });
  } finally {
    await db.close();
  }
  if (json) console.log(JSON.stringify({ to, failed, workspaces: reports }, null, 2));

  if (failed) process.exitCode = 1;
}

// Same entry shape as `rank-cron.ts`: under vite-node `process.argv[1]` is the
// runner, not this file, so there is no honest "am I the entry point" test —
// the module IS the job, EXCEPT under the test runner: a test that imports
// `windowFor` must not boot the job (under CI load its connect failed and its
// process.exit(1) killed the vitest worker — PR #581's run, 2026-10-13).
if (!process.env.VITEST) {
  main().catch((err) => {
    console.error(`insight-cron: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
