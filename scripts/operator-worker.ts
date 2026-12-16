/**
 * CVL-86 / CVL-109 — the operator worker: the process that actually makes
 * runs happen.
 *
 * Until this exists, `workerSweep` has no caller in production: rows land
 * in `operator_runs` as `scheduled` and nothing ever claims them, so an
 * owner's Approvals page is honestly empty forever. This is that caller.
 *
 * vite-node rather than bare `node`, for the same reason digest-cron uses
 * it: packages/db is TypeScript with extensionless relative imports that
 * Node's ESM resolver cannot follow.
 *
 * IT REFUSES TO START RATHER THAN RUN BLIND. Four gates, all before the
 * first sweep:
 *
 *   1. the boot gate (assertOperatorBoot) — an agent booted without its
 *      rules produces confident output while ignoring every honesty law;
 *   2. required environment — a missing OPENROUTER_API_KEY would surface
 *      as a per-run exception at 3am rather than a refusal at start;
 *   3. THE SCRIPT PACKS MUST EXIST ON DISK. Every number an operator says
 *      out loud comes from those scripts. A worker that starts with a pack
 *      missing does not fail loudly — it computes nothing and narrates
 *      around the hole, which is the one outcome this codebase refuses.
 *      Missing scripts are named, and the process exits non-zero.
 *   4. EVERY DOCUMENT A PACK ASKS FOR MUST BE PRODUCIBLE by that class's
 *      own providers. `doc()` throws at run time otherwise — after the pull
 *      has already spent real vendor calls — so the wiring is proven at
 *      boot instead, by exercising each step's own arg builder.
 *
 * Gate 4 exists because it did not: the paid pack asked for a document named
 * "probe" and the SEO pack for "serp", while operator-pull keys every doc by
 * PROVIDER (`google_ads`, `google_search_console`, …). Both threw inside
 * compute on every run.
 *
 * The wiring those gates check lives in packages/operator/src/operator-packs.ts,
 * NOT here: this file ends in `main()`, so importing it boots a worker, and a
 * module nobody can import is a module nobody can test — which is how four
 * wiring defects lived in it undetected. This file is composition only.
 *
 * TWO FLAGS, FOR A CRON HOST (MVP launch D11, owner, 2026-09-20; the schedule
 * became weekly in S20). Railway's cron services bill for the minutes a job
 * runs and SKIP an execution while the last one is still going, so a worker
 * that never exits would run once and never again.
 *
 *   npm run operator -- --schedule --once
 *
 *   --schedule        before sweeping, create this period's run for every
 *                     workspace whose tag is sending (`scheduleRuns`).
 *                     Idempotent per workspace per run_date, so a job re-run by
 *                     hand on the same day attaches rather than buying twice.
 *                     The flag says WHEN nothing: the cron line decides that,
 *                     and since S20 it is Monday.
 *   --once            sweep until a sweep claims nothing, then exit 0
 *                     (`sweepUntilIdle`). A sweep that throws exits 1: there is
 *                     no next interval to retry in, and the exit code is all a
 *                     cron host reads.
 *
 * `--once` IS REQUIRED, and the long-lived loop is gone (2026-10-04). D11 is
 * one cron host, and there were two: Railway's `operator-worker`, and the loop
 * [removed when published: a note that named a real site or a private business detail]
 * as `cvl_operator`, sweeping every minute, 514 commits behind master and older
 * than the narration switch. Every one of its sweeps since 2026-08-20 had died
 * in `sweepQuota` on `permission denied for table api_quota` before reaching
 * the claim; giving it the grant would only have revived a second claimer of
 * `operator_runs` racing the first. The unit is disabled, and the refusal sits
 * above every gate so a re-enabled one opens no connection at all.
 */

import { existsSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  OPERATOR_PASS_LIMIT_MS,
  OPERATOR_RUN_LIMIT_MS,
  OPERATOR_SWEEP_LIMIT_MS,
  assertOperatorBoot,
  openDriver,
  passDetail,
  runsLeft,
  sweepUntilIdle,
  type ClaimedRunInfo,
  type PgDriver,
  type WorkerSweepResult,
} from '@convertlyft/db';
import { recordJobRun } from '../packages/db/src/job-runs';
// The leaf, by relative path, the way every other script in this directory
// reaches packages/db (heatmap-capture.ts:64 imports this same module). It
// keeps CVL-92 out of the barrel, which is a shared-spine file.
import { workspaceSiteUrl } from '../packages/db/src/heatmap';
import { rankBatchRunner } from '../apps/web/lib/dataforseo-rank-run';
// ponytail: apps/web archived 2026-08-20; repoint when the new site lands
import { siteCrawlPull } from '../packages/operator/src/site-crawl';
import { dispatchRun, narrationEnabled, scheduleReportRuns } from '../packages/operator/src/operator-dispatch';
import { buildOperatorRunner, type OperatorBindings } from '../packages/operator/src/operator-runner';
import { operatorPull } from '../packages/operator/src/operator-pull';
import { operatorFetchOne } from '../packages/operator/src/operator-fetch';
import { runScriptPack } from '../packages/operator/src/operator-scripts';
import { narrateRun } from '../packages/operator/src/operator-narrate';
import { recordVendorCall } from '../apps/web/vendor-calls.mjs';
import { briefingChanges } from '../apps/web/seo-change-summary.mjs'; // CVL-461 S21 (D25): one count of what changed
import { operatorGate } from '../packages/operator/src/operator-gate';
import { recordRunConsumption } from '../packages/operator/src/operator-meter';
import {
  DECLARED_GAPS_OF,
  PACK_OF,
  PROVIDERS_OF,
  SELF_PRODUCED_OF,
  assertPackDocsProducible,
  assertPacksPresent,
  preflightConfig,
  spineFor,
  toolsDir,
  type PackContext,
} from '../packages/operator/src/operator-packs';

const SKILLS_DIR = resolve(process.cwd(), '.claude/skills');


/** Gate 2. */
function assertEnvironment(): void {
  const missing = ['DATABASE_URL', 'OPENROUTER_API_KEY'].filter((k) => !process.env[k]?.trim());
  if (missing.length > 0) {
    throw new Error(`operator-worker: missing required environment: ${missing.join(', ')}`);
  }
}

/** Gate 1. The skill listing as the agent would receive it. */
function bootInfo(): { skills: string[]; skillListingChars: number } {
  const skills = existsSync(SKILLS_DIR)
    ? readdirSync(SKILLS_DIR, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
    : [];
  return { skills, skillListingChars: skills.join('\n').length };
}

/**
 * The run's measurement window: the tenant's own run_date, one full day.
 * `run_date` is already the TENANT's calendar day (CVL-86's substrate owns
 * that definition) — this never re-derives it from the server clock.
 */
function windowFor(run: ClaimedRunInfo): { startDate: string; endDate: string } {
  return { startDate: run.run_date, endDate: run.run_date };
}

/** The operator core the narration is given, read from disk (CVL-90 / S7). */
const spineOf = (runType: string): string => spineFor(SKILLS_DIR, runType);

function bindingsFor(
  db: PgDriver,
  runType: string,
  win: { startDate: string; endDate: string },
): OperatorBindings {
  const dir = toolsDir(SKILLS_DIR, runType);
  return {
    providers: PROVIDERS_OF[runType] ?? [],
    pull: (workspaceId, providers) =>
      operatorPull(workspaceId, providers, operatorFetchOne(win)),
    compute: async (run, docs) => {
      // The scripts read files and never the network, so what the pull
      // layer fetched is written down before the pack runs. The directory
      // is per-run and removed afterwards: a tenant's pulled data must not
      // outlive the run that fetched it on a shared host.
      const scratch = await mkdtemp(join(tmpdir(), `cvl-run-${run.id}-`));
      try {
        // [removed when published: a note that named a real site or a private business detail]
        // needs no connector and therefore cannot come through operatorPull —
        // that layer is keyed by provider auth. It is materialised here, into
        // the same per-run scratch that is deleted in the `finally` below, and
        // it never throws: an unreachable site produces a document with no
        // robots block, which robots_match.py reports as could-not-measure.
        const siteUrl = await workspaceSiteUrl(db, run.workspace_id);
        const withSelfProduced: Record<string, unknown> = { ...docs };
        if ((SELF_PRODUCED_OF[runType] ?? []).includes('site_crawl')) {
          withSelfProduced.site_crawl = await siteCrawlPull(siteUrl);
        }
        const written = new Map<string, string>();
        for (const [name, value] of Object.entries(withSelfProduced)) {
          const path = join(scratch, `${name}.json`);
          await writeFile(path, JSON.stringify(value), 'utf8');
          written.set(name, path);
        }
        // preflight.py's `--config`: what this worker measured about the
        // tenant (see `preflightConfig`). Written beside the pulled documents,
        // so it is deleted with them.
        const config = join(scratch, 'preflight.json');
        await writeFile(
          config,
          JSON.stringify(
            preflightConfig({
              tenant: run.workspace_id,
              siteUrl,
              connectors: Object.fromEntries((PROVIDERS_OF[runType] ?? []).map((p) => [p, p in docs])),
              listingChars: bootInfo().skillListingChars,
            }),
          ),
          'utf8',
        );
        const ctx: PackContext = {
          run,
          doc: (name) => {
            const path = written.get(name);
            // A step asking for a document the pull never produced is a
            // wiring bug, and it must not reach the script as a path that
            // does not exist — that would surface as a parse failure and
            // read like the tenant's data was unreadable.
            if (!path) throw new Error(`pack step wants document "${name}", which was not pulled`);
            return path;
          },
          config,
          reference: join(dir, '..', 'reference'),
          depth: String(process.env.OPERATOR_DEFAULT_DEPTH ?? 20),
          ceilingUsd: String(process.env.OPERATOR_TENANT_CEILING_USD ?? 1),
          // A display floor, not a power calculation: below it paid_math
          // renders raw counts and no rate. 30 is the archived trial's own
          // stand-in (evals/validation-2026-08-11/payload.json), which
          // labels itself "production floor comes from power_mde.py" — that
          // script needs a per-group pull that does not exist yet.
          floor: String(process.env.OPERATOR_PAID_CLICK_FLOOR ?? 30),
        };
        const pack = await runScriptPack(
          (PACK_OF[run.run_type] ?? []).map((step) => ({
            name: step.file,
            path: join(dir, step.file),
            args: step.args(ctx),
          })),
        );
        // Declared gaps ride in the SAME list the scripts' own exit-2
        // reasons use, so §3 of the report cannot omit an axis the class
        // owes its owner. They are appended, never substituted: a script
        // that ran and could not measure still speaks for itself.
        // CVL-461 S21 (D25, seo_change_push): an SEO briefing quotes the SEO Overview's own "what changed", never a
        // count of its own; absent while the flag is off or nothing was compared.
        const changes = (SELF_PRODUCED_OF[runType] ?? []).includes('site_crawl') ? await briefingChanges(db, run.workspace_id, `${run.run_date}T23:59:59.999Z`).catch(() => null) : null;
        return {
          ...pack,
          ...(changes ? { results: { ...pack.results, seo_changes: changes } } : {}),
          cannot_measure: [...pack.cannot_measure, ...(DECLARED_GAPS_OF[run.run_type] ?? [])],
        };
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    },
    // [removed when published: a note that named a real site or a private business detail]
    // the run class, the way the SEO pulls are (feature = 'run:<run_type>').
    narrate: (runClass, payload, coreText, ctx) =>
      narrateRun(runClass, payload, coreText, {
        onVendorCall: (facts) =>
          recordVendorCall(db, { ...facts, workspaceId: ctx.workspaceId, feature: `run:${runClass}`, meta: { ...(facts.meta ?? {}), runId: ctx.runId } }),
      }),
    gate: (reportMd, payload) =>
      operatorGate(reportMd, payload, {
        lintPath: join(dir, 'output_contract_lint.py'),
        fidelityPath: join(dir, 'numeric_fidelity.py'),
      }),
    meter: (workspaceId, runId, providersRead) =>
      recordRunConsumption(workspaceId, runId, providersRead),
    alert: (message) => console.error(JSON.stringify({ level: 'alert', message })),
    spine: spineOf(runType),
  };
}

/**
 * One sweep needs a runner; the runner's bindings depend on the run class,
 * so the class is resolved per claimed run rather than once at boot.
 *
 * WHICH LANE a run takes is `dispatchRun`'s decision, not this file's — this
 * file is composition only, and the rank batch being reachable in production
 * is exactly the kind of wiring that has to be provable by a test. All that
 * happens here is building the two lanes: the rank batch is a vendor pull
 * (no model, no pack, no spine) that still runs as an operator run so it
 * inherits the ceiling, the attempt fence and the dead-man (CVL-96 seam 1).
 */
function runnerFor(db: PgDriver) {
  const rankBatch = rankBatchRunner(db);
  return (run: ClaimedRunInfo) =>
    dispatchRun(run, {
      rankBatch,
      narrated: (claimed) =>
        buildOperatorRunner(db, bindingsFor(db, claimed.run_type, windowFor(claimed)))(claimed),
      alert: (message) => console.error(JSON.stringify({ level: 'alert', message })),
    });
}

async function main(): Promise<number> {
  const flags = process.argv.slice(2);
  const unknown = flags.filter((f) => f !== '--once' && f !== '--schedule');
  if (unknown.length > 0) throw new Error(`operator-worker: unknown argument ${unknown.join(' ')}`);
  // Above every gate, so a worker started the old way opens no connection.
  if (!flags.includes('--once')) {
    throw new Error(
      "--once is required. The long-lived loop was retired 2026-10-04: Railway's operator-worker " +
        '(--schedule --once) is the one worker, and a second one sweeping every minute only raced it.',
    );
  }

  assertEnvironment();
  assertOperatorBoot(bootInfo());
  assertPacksPresent(SKILLS_DIR);
  assertPackDocsProducible();

  const db = await openDriver();

  if (flags.includes('--schedule')) {
    const nowIso = new Date().toISOString();
    // UTC, like rank-cron and the Ask approval card: every run_date this
    // codebase writes today is the UTC day.
    // None while the written reports are switched off (operator-dispatch.ts).
    const scheduled = await scheduleReportRuns(db, nowIso.slice(0, 10), nowIso);
    console.log(JSON.stringify({ level: 'info', message: 'runs scheduled', scheduled, narration: narrationEnabled() }));
  }

  // A8: one job_runs marker per scheduled pass (the job registry,
  // packages/db/src/job-registry.mjs), so a Monday that never ran is visible.
  // CVL-1033: a run, a sweep and the pass each have a limit (packages/db/src/operator-worker.ts says why these). A
  // pass a limit stopped is a failed marker that says what was done and what was left, and the worker exits 1.
  let crashed: string | null = null;
  let stopped: string | null = null;
  let sweeps: WorkerSweepResult[] = [];
  try {
    sweeps = await sweepUntilIdle(db, runnerFor(db), undefined, undefined, {
      runMs: OPERATOR_RUN_LIMIT_MS,
      sweepMs: OPERATOR_SWEEP_LIMIT_MS,
      passMs: OPERATOR_PASS_LIMIT_MS,
    });
    for (const sweep of sweeps) console.log(JSON.stringify({ level: 'info', ...sweep }));
    if (sweeps.some((s) => s.stoppedBy)) {
      stopped = passDetail(sweeps, await runsLeft(db), Date.now());
      console.error(`operator-worker: ${stopped}`);
    }
  } catch (error) {
    crashed = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    if (flags.includes('--schedule')) {
      const sum = (k: 'timedOut' | 'released') => sweeps.reduce((n, s) => n + s[k], 0);
      await recordJobRun(db, {
        job: 'operator-worker',
        outcome: crashed || stopped ? 'failed' : 'ok',
        counts: { sweeps: sweeps.length, timed_out: sum('timedOut'), released: sum('released') },
        detail: (crashed ?? stopped)?.slice(0, 2000) ?? null,
      }).catch((error: unknown) => console.error(`operator-worker: could not record the run marker: ${String(error).slice(0, 200)}`));
    }
    await db.close();
  }
  return stopped ? 1 : 0;
}

// CVL-1033: exit explicitly. A run the worker stopped waiting for is still pending in this process, and a cron host
// skips the next execution while this one is alive.
main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(`operator-worker: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  },
);
