/**
 * The weekly rank batch, as a command.
 *
 * `seo_rank_targets` has had a writer since the SEO page's start form shipped,
 * and `rankBatchRunner` has had every rule it needs — but nothing ever created
 * the `operator_runs` row that makes a batch happen, so `seo_rank_intents`
 * stayed empty and the Rank tracking tab said "no run has landed yet" forever.
 * This is that caller.
 *
 *   npm run rank                      every workspace that tracks keywords
 *   npm run rank -- --workspace <id>  one of them
 *   npm run rank -- --date 2026-08-23 a specific tenant day (default: today UTC)
 *   npm run rank -- --dry-run         name what WOULD run, spend nothing
 *
 * [removed when published: a note that named a real site or a private business detail]
 *     npm run --silent rank >> /var/log/cvl-rank.log 2>&1
 *
 * 02:00 UTC, an hour and a half before capture, so a batch that runs long is not
 * holding the same Postgres connection when the morning jobs start.
 *
 * IT WAKES EVERY DAY AND BUYS ONLY WHAT IS DUE (SEO wave 2, P3). S20 made the
 * check weekly — Mondays — because six of seven nightly readings told the owner
 * the same thing. Weekly stays the DEFAULT, and it is now a choice per market:
 * daily, weekly (Mondays), monthly (the first Monday) or manual (Check now
 * only), the four open-seo offers. So the job wakes daily and asks
 * `rankMarketsDueOn` (packages/db/src/seo-rank-schedule.ts) which markets of
 * which sites are due on its run date. A day nothing is due on writes no run
 * row and buys nothing, and the runner asks the same question, so a weekly
 * market is never bought on a Tuesday because a daily one on the same site was.
 *
 * The digest is what reads the result (PRD M2, `digest-seo.ts`), and getting
 * that to be true took two corrections a review caught. The weekly briefing
 * reports COMPLETE days, so its window ends the day BEFORE it runs — a Monday
 * 02:00 run fell outside it, and the block carried the previous Monday's
 * sentence. The SEO section now ends its window on the send day. And the
 * briefing itself moved from 06:30 to 07:30, because the 07:00 cycle writes
 * the drafts the same block reports and it was reading them an hour early.
 *
 * THE CRONTAB IS WHAT FIRES; the line above is documentation of it, and so is
 * [removed when published: a note that named a real site or a private business detail]
 * moment either is edited alone, and whichever a reader opens is the one they
 * believe — so `scripts/tests/cron-installed-jobs.test.ts` holds them equal, the
 * way it already does for insights. Saying nothing here (which is what this
 * header used to do) is not neutrality: it means the wrapper can be moved to any
 * hour and no file in the tree disagrees.
 *
 * IT IS NOT INSTALLED ON THE BOX YET, and the wrapper says so in the same breath
 * as the line to add.
 *
 * The hash-stagger that used to spread tenants across hour 02:00 was deleted on
 * 2026-08-25 — the owner overruled it and asked for backend throttling instead,
 * which now lives at the transport in `apps/web/seo-client.mjs`. So every tenant
 * due tonight is run here in one pass and the throttle decides how many reach
 * the vendor at once.
 *
 * vite-node rather than bare `node`, for the same reason digest-cron uses it:
 * packages/db is TypeScript with extensionless relative imports that Node's
 * ESM resolver cannot follow.
 *
 * IT REFUSES TO START RATHER THAN RUN BLIND. Missing DataForSEO credentials
 * would otherwise surface as a per-workspace refusal AFTER the run rows exist,
 * which reads in the ledger like the provider turned us down.
 *
 * WHAT BOUNDS THE NIGHT, AND WHAT DOES NOT.
 *  - Per tenant: `rankBatchRunner` meters through `addRunCostWithinBudget`, so
 *    a workspace at its daily cap buys nothing here and closes `halted_budget`.
 *  - Per platform: NOTHING. The cap is per tenant; the night's bill grows with
 *    the number of workspaces and no ceiling in this repo bounds the total.
 *  - Per vendor: the throttle added on 2026-08-25 lives at the transport in
 *    `apps/web/seo-client.mjs` and covers the SEO SERVICE's calls. THIS COMMAND
 *    DOES NOT GO THROUGH IT — it runs `rankBatchRunner`, which uses the
 *    TypeScript client in `apps/web/lib/`, and that client is not throttled
 *    yet. Recorded rather than implied: a reader must not take "there is a
 *    throttle" to mean this path is bounded. Routing the TypeScript client
 *    through it is the remaining piece, and it belongs to that lane.
 */

import {
  SEO_RANK_BATCH_RUN_TYPE,
  carryFirstRunForward,
  claimRun,
  closeInterruptedRuns,
  ensureScheduledRun,
  findInterruptedRuns,
  finishRun,
  openDriver,
  rankMarketsDueOn,
  spendBlock,
  type ClaimedRunInfo,
  type ScheduledRankMarket,
  type InterruptedRun,
  type PgDriver,
  type RunnerResult,
} from '@convertlyft/db';
import { recordJobRun } from '../packages/db/src/job-runs';
import { rankBatchRunner } from '../apps/web/lib/dataforseo-rank-run';
import { secondaryDueOn } from '../apps/web/lib/dataforseo-competitors-report';
import { deepOnlyMarkets } from '../packages/db/src/seo-rank-deep';

export interface Args {
  workspaceId?: string;
  runDate: string;
  dryRun: boolean;
}

/** The tenant's calendar day. UTC, like every other date this codebase stores. */
function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function parseArgs(argv: readonly string[]): Args {
  const args: Args = { runDate: todayUtc(), dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--dry-run') args.dryRun = true;
    else if (flag === '--workspace') args.workspaceId = argv[++i];
    else if (flag === '--date') args.runDate = argv[++i] ?? args.runDate;
    else if (flag) throw new Error(`rank-cron: unknown argument ${flag}`);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(args.runDate)) {
    throw new Error(`rank-cron: --date must be YYYY-MM-DD, got ${args.runDate}`);
  }
  return args;
}

/**
 * A DRY RUN IS GATED TOO, on the half of this that it actually uses.
 *
 * It buys nothing, so the provider's credentials are not its business —
 * demanding them would be a gate over money nobody is spending. The DATABASE is
 * its business, and it used to be waived along with them: with no DATABASE_URL,
 * `openDriver()` falls through to an embedded pglite in ./.pgdata — which it
 * also MIGRATES, so the "dry" run wrote DDL — and then reported `due: 0` about
 * that scratch directory. That line is indistinguishable from `due: 0` against
 * production, which is the only question `--dry-run` is ever asked.
 */
function assertEnvironment(dryRun: boolean): void {
  const required = dryRun
    ? ['DATABASE_URL']
    : ['DATABASE_URL', 'DATAFORSEO_LOGIN', 'DATAFORSEO_PASSWORD'];
  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(`rank-cron: missing required environment: ${missing.join(', ')}`);
  }
}

/** WHICH database answered, host and name only — the URL carries a password and
 *  this string goes to a log. Every run says it, so "due: 0" is always a claim
 *  about a named database rather than about whatever was reachable. */
function databaseLabel(): string {
  const url = process.env.DATABASE_URL as string;
  try {
    const parsed = new URL(url);
    return `${parsed.host}${parsed.pathname}`;
  } catch {
    return 'DATABASE_URL is set but is not a URL we can read';
  }
}

/**
 * Who is due: every workspace with at least one market DUE ON THIS RUN DATE —
 * holding keywords, and on a schedule that buys it today (or the site's very
 * first rank run, which buys every market it has). A workspace whose owner has not
 * started tracking, or whose markets are all on another day, is not "due and
 * empty" — it is not due, and creating a run row for it would put a failure in
 * its ledger for having asked for nothing.
 *
 * ONE ROW PER WORKSPACE, NOT PER MARKET, and that is deliberate.
 * `seo_rank_targets` has held one row per market since migration 0114, so a
 * site tracked in three countries matches three times here. It still gets ONE
 * run: `ensureScheduledRun` keys the day on (workspace, run_type, run_date), so
 * a run per market is not a row the substrate can hold, and it should not be —
 * the daily cost ceiling bounds the TENANT, and three run rows would give one
 * site three ceilings and no bound. The market loop lives one level down, in
 * `rankBatchRunner`, inside the single claimed run and under the single budget.
 *
 * `markets` comes back so the log line can say how many a workspace is about to
 * buy, which is the number that multiplies the night's bill. It counts the
 * markets DUE today, not every market the site tracks.
 */
interface DueWorkspace {
  workspace_id: string;
  markets: number;
  /** The due markets themselves, so the dry run counts only what would be bought. */
  due: ScheduledRankMarket[];
}

async function dueWorkspaces(db: PgDriver, runDate: string, workspaceId?: string): Promise<DueWorkspace[]> {
  // CVL-998: sites run one at a time, so a pass the 12-hour limit stops leaves the LAST ones unranked. In id
  // order that was the same site every night. Oldest last published rank day first (a site never published
  // first), the id breaking ties: whoever the limit left out goes first the next night.
  const tracking = await db.query<{ workspace_id: string }>(
    `SELECT t.workspace_id
       FROM (SELECT DISTINCT workspace_id FROM seo_rank_targets
              WHERE cardinality(keywords) > 0
                AND ($1::uuid IS NULL OR workspace_id = $1::uuid)) t
       LEFT JOIN (SELECT workspace_id, max(run_date) AS last_published FROM operator_runs
                   WHERE run_type = $2 AND status = 'published' GROUP BY workspace_id) p USING (workspace_id)
      ORDER BY p.last_published NULLS FIRST, t.workspace_id`,
    [workspaceId ?? null, SEO_RANK_BATCH_RUN_TYPE],
  );
  const out: DueWorkspace[] = [];
  for (const { workspace_id } of tracking) {
    // 0245/0259: a suspended workspace (or a day past the platform ceiling)
    // is not bought for; it is due again on its next date.
    const blocked = await spendBlock(db, workspace_id);
    if (blocked) {
      log({ workspace_id, skipped: blocked });
      continue;
    }
    const due = await rankMarketsDueOn(db, workspace_id, runDate);
    if (due.length > 0) out.push({ workspace_id, markets: due.length, due });
    // S35: a site with no top 10 due today but with 2-weekly deep checks on today's date still gets a run;
    // the runner reads only those (dataforseo-rank-run.ts deepOnlyMarkets).
    else if ((await deepOnlyMarkets(db, workspace_id, runDate, [])).length > 0) out.push({ workspace_id, markets: 0, due: [] });
  }
  return out;
}

function log(fields: Record<string, unknown>): void {
  console.log(JSON.stringify(fields));
}

/** What one pass needs from outside. `runBatch` is `rankBatchRunner(db)` in
 *  production; a test hands in a stub, so no test can reach the vendor. */
export interface RankCronDeps {
  runBatch: (run: ClaimedRunInfo) => Promise<RunnerResult>;
  log: (fields: Record<string, unknown>) => void;
  /** An interrupted run, said on stderr like the worker's own alerts. */
  alert: (fields: Record<string, unknown>) => void;
  /** `databaseLabel()` in production — host and name, never the password. */
  database: string;
}

/**
 * WHAT A RUN WOULD DO FOR ONE SITE, WITHOUT DOING IT — the question a dry run is
 * asked before an interrupted day is re-run by hand. `keywordsBought` were
 * already bought for this day (or may have been: a post whose reply was lost),
 * so a resume collects them and never buys them again. `keywordsToBuy` is the
 * most the run could buy, before the batch's own free recovery and budget gate.
 * `addOnsDue` is the weekly slot the paid add-ons ride (rivals, backlinks, link
 * gap, AI answers); each still checks its own cadence before it buys.
 */
async function preview(db: PgDriver, w: DueWorkspace, runDate: string, interrupted: InterruptedRun[]) {
  const [row] = await db.query<{ status: string }>(
    `SELECT status FROM operator_runs WHERE workspace_id = $1 AND run_type = $2 AND run_date = $3::date`,
    [w.workspace_id, SEO_RANK_BATCH_RUN_TYPE, runDate],
  );
  const stopped = interrupted.some((r) => r.workspace_id === w.workspace_id && r.run_date === runDate);
  // `failed` and `halted_budget` are the states claimRun takes back.
  const action =
    !row || row.status === 'scheduled'
      ? 'run'
      : stopped || row.status === 'failed' || row.status === 'halted_budget'
        ? 'resume'
        : 'skip';
  // Only the markets due today: a weekly market on a Tuesday is not "to buy".
  const [keywords] = await db.query<{ bought: number; to_buy: number }>(
    `SELECT count(*) FILTER (WHERE i.task_id IS NOT NULL OR i.post_attempted_at IS NOT NULL)::int AS bought,
            count(*) FILTER (WHERE i.tag IS NULL OR (i.task_id IS NULL AND i.post_attempted_at IS NULL))::int AS to_buy
       FROM seo_rank_targets t
      CROSS JOIN LATERAL unnest(t.keywords) AS k(keyword)
       LEFT JOIN seo_rank_intents i
         ON i.workspace_id = t.workspace_id AND i.run_date = $2::date AND i.keyword = k.keyword
        AND i.location_code = t.location_code AND i.language_code = t.language_code
        AND i.device = t.device AND i.depth = t.depth
      WHERE t.workspace_id = $1
        AND (t.location_code, t.language_code, t.device) IN (
          SELECT * FROM unnest($3::int[], $4::text[], $5::text[]))`,
    [
      w.workspace_id,
      runDate,
      w.due.map((m) => m.locationCode),
      w.due.map((m) => m.languageCode),
      w.due.map((m) => m.device),
    ],
  );
  return {
    level: 'info',
    workspaceId: w.workspace_id,
    markets: w.markets,
    run: row?.status ?? 'none',
    action,
    keywordsBought: keywords?.bought ?? 0,
    keywordsToBuy: action === 'skip' ? 0 : (keywords?.to_buy ?? 0),
    addOnsDue: action !== 'skip' && secondaryDueOn(w.workspace_id, runDate),
  };
}

/**
 * One pass of the weekly batch. Exported so a test can drive it against a real
 * database; `main()` below is only the environment around it. Answers the runs
 * it found interrupted, which `main` turns into the exit code.
 */
export async function runRankCron(
  db: PgDriver,
  args: Args,
  deps: RankCronDeps,
): Promise<{ interrupted: InterruptedRun[] }> {
  const { log } = deps;
  // SEO-FIXPLAN U1 — A RUN THE LAST PROCESS NEVER FINISHED. A deploy that stops
  // the container mid-batch leaves its row `running` with nothing behind it
  // [removed when published: a note that named a real site or a private business detail]
  // loud; a dry run only reads it. One dated THIS pass's day is then claimed
  // below like any failed run and resumes against what it already bought. One
  // from an earlier day is not bought now — a page read today would be filed
  // under that day — and the next run still collects its bought tasks for free.
  const scope = { runType: SEO_RANK_BATCH_RUN_TYPE, workspaceId: args.workspaceId };
  const interrupted = args.dryRun
    ? await findInterruptedRuns(db, scope)
    : await closeInterruptedRuns(db, scope);
  const workspaces = await dueWorkspaces(db, args.runDate, args.workspaceId);
  const due = new Set(workspaces.map((w) => w.workspace_id));
  for (const run of interrupted) {
    deps.alert({
      level: 'alert',
      message: 'rank run interrupted',
      workspaceId: run.workspace_id,
      runDate: run.run_date,
      runId: run.id,
      attempt: run.attempt,
      claimedAt: run.claimed_at,
      dryRun: args.dryRun,
      next:
        run.run_date === args.runDate && due.has(run.workspace_id)
          ? 'resumed by this pass'
          : `npm run rank -- --workspace ${run.workspace_id} --date ${run.run_date} --dry-run`,
    });
  }
  log({
    level: 'info',
    message: 'rank batch',
    runDate: args.runDate,
    // WHAT WAS INSPECTED, beside what was found. `due: 0` on its own is the
    // same line whether it read production or an empty local database.
    database: deps.database,
    due: workspaces.length,
    // What the night actually buys is keywords x markets, so the market count
    // is the number a dry run has to show. A workspace that quietly went from
    // one market to three costs three times as much and nothing else in this
    // line would say so.
    markets: workspaces.reduce((total, w) => total + w.markets, 0),
    interrupted: interrupted.length,
  });
  if (args.dryRun) {
    for (const w of workspaces) log(await preview(db, w, args.runDate, interrupted));
    return { interrupted };
  }

  // SEO-FIXPLAN U1 — EVERY DUE SITE'S ROW FIRST, THEN ONE CHECK AT A TIME.
  // Created and claimed in one loop, a kill on site one left site two with
  // [removed when published: a note that named a real site or a private business detail]
  // does not exist. Now a kill leaves it `scheduled`: the 04:30 operator
  // worker claims every scheduled row and its dispatcher owns the rank lane,
  // and no tenant schedule names this lane, so the dead-man never turns the
  // row into a terminal `missed` first.
  const prepared: Array<DueWorkspace & { carried: boolean; runId: string }> = [];
  for (const w of workspaces) {
    // S20 — THE FIRST RUN SETUP SCHEDULED, CARRIED TO THE DAY THAT RUNS IT.
    //
    // `startFirstRuns` writes a row on the day the owner finishes setup, and
    // this pass creates and claims the row for ITS OWN run date — so without
    // this line a workspace set up on a Tuesday had a Tuesday row that this
    // Monday never looked at. It sat `scheduled` for ever and the ledger
    // showed a pending first run nothing would claim.
    //
    // Only a row that was never attempted moves: `attempt = 0` and
    // `scheduled` are a marker of intent and nothing else. An attempted row's
    // date is a fact about a day's work, and its retry is the run
    // lifecycle's job, not this one's.
    const carried = await carryFirstRunForward(db, w.workspace_id, args.runDate);
    const { id } = await ensureScheduledRun(db, w.workspace_id, SEO_RANK_BATCH_RUN_TYPE, args.runDate);
    prepared.push({ ...w, carried, runId: id });
  }

  const runBatch = deps.runBatch;
  for (const { workspace_id: workspaceId, markets, carried, runId } of prepared) {
    const claim = await claimRun(db, runId);
    // Null means the row is running elsewhere or already terminal for the
    // day. Not an error: the batch is meant to be safe to fire twice, and
    // the whole never-repost fence exists so that a second attempt costs
    // nothing. Skipping is what "already done" looks like.
    if (!claim) {
      log({ level: 'info', workspaceId, runId, carried, skipped: 'not claimable' });
      continue;
    }
    let result;
    try {
      result = await runBatch({
        id: runId,
        workspace_id: workspaceId,
        run_type: SEO_RANK_BATCH_RUN_TYPE,
        run_date: args.runDate,
        attempt: claim.attempt,
      });
    } catch (error) {
      // A throw still has to close the row, or the dead-man is the only
      // thing that ever will and the tenant's day sits in `running`.
      result = {
        outcome: 'failed' as const,
        error: error instanceof Error ? error.message : String(error),
      };
    }
    const landed = await finishRun(db, runId, claim.attempt, result.outcome, {
      error: result.error,
      summary: result.summary,
      costUsdDelta: result.costUsd,
    });
    log({
      // 'published' is this run type's success: the batch settled and the
      // day's rows may be read. Everything else is a state worth seeing.
      level: result.outcome === 'published' || result.outcome === 'skipped' ? 'info' : 'warn',
      workspaceId,
      // Whether this run started life as a first-run marker from setup.
      carried,
      // How many markets this one run covered. The summary names each market
      // separately; this is the count, so a night that bought three markets
      // cannot be read as a night that bought one.
      markets,
      runId,
      attempt: claim.attempt,
      outcome: result.outcome,
      costUsd: result.costUsd ?? 0,
      // False means the attempt fence refused the close — the row moved
      // under us. Surfaced rather than swallowed: the money left the
      // account and operator_runs is short by exactly that much.
      landed,
      summary: result.summary,
      error: result.error,
    });
  }
  return { interrupted };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  assertEnvironment(args.dryRun);

  const db = await openDriver();
  // A8: one job_runs marker per scheduled pass (the job registry,
  // packages/db/src/job-registry.mjs). A dry run records nothing.
  let crashed: string | null = null;
  let interruptedCount = 0;
  try {
    const { interrupted } = await runRankCron(db, args, {
      runBatch: rankBatchRunner(db),
      log,
      alert: (fields) => console.error(JSON.stringify(fields)),
      database: databaseLabel(),
    });
    interruptedCount = interrupted.length;
    // THE EXIT CODE IS THE ALARM A CRON HOST READS. The pass still did all of
    // its work; a non-zero exit is what marks this execution failed on Railway,
    // so a run that found another one killed under it is not a green one.
    if (interrupted.length > 0 && !args.dryRun) process.exitCode = 1;
  } catch (error) {
    crashed = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    if (!args.dryRun) {
      await recordJobRun(db, {
        job: 'rank-cron',
        outcome: crashed || interruptedCount > 0 ? 'failed' : 'ok',
        counts: { interrupted: interruptedCount },
        detail: crashed ? crashed.slice(0, 2000) : interruptedCount > 0 ? `${interruptedCount} run(s) found interrupted` : null,
      }).catch((error: unknown) => console.error(`rank-cron: could not record the run marker: ${String(error).slice(0, 200)}`));
    }
    await db.close();
  }
}

// THE MODULE IS THE JOB, EXCEPT UNDER THE TEST RUNNER. vite-node puts itself in
// `process.argv[1]`, so there is no honest "am I the entry point" check (the
// note at the foot of insight-cron.ts); `VITEST` is the same guard
// apps/connect-server/server.ts uses to stay importable.
if (!process.env.VITEST) {
  main().catch((error) => {
    console.error(`rank-cron: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
