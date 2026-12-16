/**
 * CRAWL-RUN CLEANUP — keep the last 3 crawl runs per site (Pricing v2 V3, 0353).
 *
 *   npm run crawl-run-cleanup                 # Railway cron, 01:40 UTC daily (scripts/railway-fleet.mjs)
 *   npm run crawl-run-cleanup -- --dry-run    # per-site counts; writes nothing
 *
 * The spider's hot store (0202) kept every run of every site, ~85 KB a crawled page a run. Which
 * runs go is decided by the database, not here: cvl_crawl_run_prune_plan (0353) keeps each site's
 * last 3 runs, its newest finished run, anything in progress and anything page types, the form
 * registry or an open content draft names. This job deletes the 'prune' runs one statement at a
 * time through cvl_crawl_run_prune_step — at most BATCH_ROWS rows of one table a statement (the
 * function holds it to 5,000), each in its own transaction under statement and lock timeouts — so
 * it never holds a long lock on the tables the spider is writing. Records its run for cron-health.
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with extensionless relative imports.
 */
import { openDriver, type PgDriver } from '../packages/db/src/driver';
import { recordJobRun } from '../packages/db/src/job-runs';
import { isFlagOn } from '../packages/db/src/runtime-flags';

export const JOB = 'crawl-run-cleanup';
/** The owner's rule (pricing-v2-decisions.md): the last 3 crawl runs per site. */
export const KEEP_RUNS = 3;
/** Rows a statement deletes at most; 0353's step holds any value to 5,000. */
export const BATCH_ROWS = 1_000;
export const STATEMENT_TIMEOUT = '30s';
export const LOCK_TIMEOUT = '5s';
/**
 * CVL-461 S7 (seo_keep_full_scans, default OFF): the job never deletes one of a site's two newest finished FULL
 * crawls. Counting 3 runs of any kind per workspace let re-checks, list crawls and page-type crawls push a site's
 * full scans out within a day (28 of 68 recorded runs gone by 10-24), and the next comparison then had no baseline.
 * A full crawl is a run with no `listUrls` (the spider's list mode); a site is the workspace plus the start host.
 */
export const KEEP_FULL_FLAG = 'seo_keep_full_scans';
export const FULL_KEPT_PER_SITE = 2;
// 0494: read through a SECURITY DEFINER function, as the plan and the step are; this job holds nothing in spider.
const NEWEST_FULL_SQL = `select run_id as id from public.cvl_crawl_run_newest_full(${FULL_KEPT_PER_SITE}) where workspace_id::text = any($1::text[])`;

export async function newestFullRuns(db: PgDriver, workspaces: readonly string[]): Promise<Set<string>> {
  if (workspaces.length === 0) return new Set();
  return new Set((await db.query<{ id: string }>(NEWEST_FULL_SQL, [[...workspaces]])).map((r) => r.id));
}

/** A run that is still not gone after this many statements is reported, never looped on. */
const MAX_STATEMENTS_PER_RUN = 10_000;

export type Verdict = 'in_progress' | 'recent' | 'latest_done' | 'referenced' | 'prune';

export interface PlanRow {
  workspace_id: string;
  run_id: string;
  status: string;
  started_at: string;
  pages: number;
  verdict: Verdict;
}

export interface SiteCount {
  workspaceId: string;
  runs: number;
  kept: number;
  prune: number;
  prunePages: number;
}

export interface CleanupResult {
  dryRun: boolean;
  sites: SiteCount[];
  runsPruned: number;
  /** CVL-461 S7: planned for deletion but one of its site's two newest full crawls, so kept. */
  fullKept: number;
  rowsDeleted: number;
  statements: number;
  errors: string[];
}

export async function prunePlan(db: PgDriver, keep = KEEP_RUNS): Promise<PlanRow[]> {
  const rows = await db.query<PlanRow>(
    'select workspace_id::text, run_id, status, started_at, pages::int as pages, verdict from public.cvl_crawl_run_prune_plan($1)',
    [keep],
  );
  return rows.map((r) => ({ ...r, pages: Number(r.pages) }));
}

export function siteCounts(rows: readonly PlanRow[]): SiteCount[] {
  const by = new Map<string, SiteCount>();
  for (const r of rows) {
    const s = by.get(r.workspace_id) ?? { workspaceId: r.workspace_id, runs: 0, kept: 0, prune: 0, prunePages: 0 };
    s.runs += 1;
    if (r.verdict === 'prune') {
      s.prune += 1;
      s.prunePages += r.pages;
    } else {
      s.kept += 1;
    }
    by.set(r.workspace_id, s);
  }
  return [...by.values()].sort((a, b) => b.prune - a.prune || a.workspaceId.localeCompare(b.workspaceId));
}

/** One statement of the delete: its own transaction, under the timeouts. Returns the rows it deleted. */
async function pruneStep(db: PgDriver, runId: string, batch: number, keep: number): Promise<number> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local statement_timeout = '${STATEMENT_TIMEOUT}'`);
    await tx.exec(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
    const [r] = await tx.query<{ n: number }>('select public.cvl_crawl_run_prune_step($1, $2, $3) as n', [runId, batch, keep]);
    return Number(r?.n ?? 0);
  });
}

export async function runCrawlRunCleanup(
  db: PgDriver,
  opts: { dryRun?: boolean; batch?: number; keep?: number; now?: Date } = {},
): Promise<CleanupResult> {
  const keep = opts.keep ?? KEEP_RUNS;
  const batch = opts.batch ?? BATCH_ROWS;
  const plan = await prunePlan(db, keep);
  const sites = siteCounts(plan);
  const result: CleanupResult = { dryRun: opts.dryRun === true, sites, runsPruned: 0, fullKept: 0, rowsDeleted: 0, statements: 0, errors: [] };
  const planned = plan.filter((r) => r.verdict === 'prune');
  const protectedRuns = await isFlagOn(db as never, KEEP_FULL_FLAG)
    ? await newestFullRuns(db, [...new Set(planned.map((r) => r.workspace_id))])
    : new Set<string>();
  const doomed = planned.filter((r) => !protectedRuns.has(r.run_id));
  result.fullKept = planned.length - doomed.length;
  if (opts.dryRun) return result;

  for (const run of doomed) {
    try {
      let steps = 0;
      for (;;) {
        const n = await pruneStep(db, run.run_id, batch, keep);
        result.statements += 1;
        if (n === 0) break;
        result.rowsDeleted += n;
        if (++steps >= MAX_STATEMENTS_PER_RUN) throw new Error(`still not gone after ${steps} statements`);
      }
      // 0 on the first step: the plan changed under us (a new reference, a resumed run) — kept, not an error.
      if (steps > 0) result.runsPruned += 1;
    } catch (error) {
      result.errors.push(`${run.workspace_id} ${run.run_id}: ${(error as Error).message}`);
    }
  }
  await recordJobRun(db, {
    job: JOB,
    outcome: result.errors.length > 0 ? 'failed' : 'ok',
    counts: {
      sites: sites.length,
      runs_planned: plan.filter((r) => r.verdict === 'prune').length,
      runs_pruned: result.runsPruned,
      full_kept: result.fullKept,
      rows_deleted: result.rowsDeleted,
      statements: result.statements,
      keep,
    },
    detail: result.errors.length > 0 ? result.errors.slice(0, 20).join('; ') : null,
    ranAt: opts.now ? opts.now.toISOString() : undefined,
  });
  return result;
}

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const db = await openDriver();
  try {
    const out = await runCrawlRunCleanup(db, { dryRun });
    for (const s of out.sites) {
      console.log(`${JOB}: site ${s.workspaceId}  runs ${s.runs}  keep ${s.kept}  prune ${s.prune}  (~${s.prunePages} pages)`);
    }
    const planned = out.sites.reduce((n, s) => n + s.prune, 0);
    if (dryRun) {
      console.log(`${JOB}: DRY RUN — ${planned} run(s) across ${out.sites.length} site(s) would be deleted; nothing was written`);
    } else {
      console.log(`${JOB}: ${out.runsPruned} run(s) deleted, ${out.rowsDeleted} row(s) in ${out.statements} statement(s)`);
    }
    if (out.fullKept > 0) console.log(`${JOB}: ${out.fullKept} planned run(s) kept: a site's newest full crawls (seo_keep_full_scans)`);
    for (const e of out.errors) console.error(`${JOB}: ${e}`);
    if (out.errors.length > 0) process.exitCode = 1;
  } finally {
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER (scripts/tests/cron-entry-points.test.ts).
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`${JOB}: ${(error as Error).message}`);
    process.exit(1);
  });
}
