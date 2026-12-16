import type { PgDriver } from './driver';
import { addRunCostWithinBudget, holdPlatformSpend, releasePlatformSpend } from './operator-budget';
import type { ClaimedRunInfo, RunnerResult } from './operator-worker';

/**
 * CVL-86 s2c (PRD CVL-109) — THE run pipeline seam:
 * run(tenant, run_type, today) → {report, payload, proposals[]}.
 *
 * This module is the ORCHESTRATION: the budget stops, the outcome paths,
 * the publish rule, the alerting. The five externals are injected —
 * adapter pulls, script packs, the routed model call, the lint/fidelity
 * gate, the alert channel — because each is its own process-level contract
 * with its own proof (the packs and gates carry their own pytest suites;
 * recorded model responses keep the LLM out of THIS test loop, per the
 * PRD's testing decision). The worker binds the real implementations on
 * [removed when published: a note that named a real site or a private business detail]
 *
 * The PINNED rules this module owns:
 *   - pre-flight: a tenant at/over the stop → halted_budget BEFORE any
 *     external call; consumes nothing, touches nothing.
 *   - COST IS METERED THE MOMENT IT IS INCURRED, onto the row, never
 *     buffered in a local: a throw anywhere downstream (or process death)
 *     would otherwise drop every dollar already spent — the run lands
 *     `failed` with no cost and the spend never counts against the cap.
 *     The pipeline therefore returns costUsd: 0; the row already has it.
 *   - mid-run: the stop is re-checked as each cost lands (the meter answers
 *     halted) and before the LLM call; crossing halts, partials discarded.
 *   - script exit 3 → aborted_script + alert; no retry (it is a contract
 *     failure, not weather).
 *   - gate failure → failed_fidelity + alert; NO report row, EMPTY
 *     proposals — nothing publishes from a non-published run.
 *   - only the publish path writes operator_reports, in the same breath as
 *     the outcome.
 */

export interface PipelineDeps {
  /** Adapter pulls → the packs' transport-fed docs. Vault-status honesty
   *  (needs_* → cannot-measure, unavailable → skip-and-retry) lives in the
   *  real implementation. */
  pull(run: ClaimedRunInfo): Promise<{
    docs: unknown;
    /** Channels that could not be read and the one owner action each needs
     *  — carried INTO the payload so the report states the limit (the
     *  packs' exit-2 class), never silently dropped. */
    cannot_measure?: unknown[];
    costUsd?: number;
  }>;
  /** The script packs (argv → single-JSON stdout, exit 0/2/3). exit 2 =
   *  cannot-measure rows INSIDE the payload — the run continues and the
   *  report says so; exit 3 = contract abort. */
  compute(
    run: ClaimedRunInfo,
    docs: unknown,
    cannotMeasure: unknown[],
  ): Promise<{ exit: 0 | 2; payload: unknown } | { exit: 3; error: string }>;
  /** CVL-712: the most `narrate` can cost for this payload (narrateWorstUsd), held on the platform day before it. */
  narrateUsdMax(run: ClaimedRunInfo, payload: unknown): number;
  /** The routed model call (recorded responses in tests). */
  narrate(run: ClaimedRunInfo, payload: unknown): Promise<{ reportMd: string; costUsd?: number }>;
  /** Output-contract lint + numeric-fidelity gate (deterministic CLIs).
   *  `infra: true` = the gate could not RUN (our plumbing), which is a
   *  RETRYABLE failure, not the model failing fidelity. */
  gate(
    reportMd: string,
    payload: unknown,
  ): Promise<{ ok: true } | { ok: false; reason: string; infra?: true }>;
  /** The platform-owner page (dead-man channel family). */
  alert(message: string): void;
}

export interface PipelineOutcome extends RunnerResult {
  reportId?: string;
}

/** Meter a cost onto the RUN ROW as it is incurred, and answer whether the
 *  day's ceiling is now met — one call, both jobs (operator-budget owns the
 *  cap resolution, so there is exactly one place that reads it). */
async function meter(
  db: PgDriver,
  run: ClaimedRunInfo,
  deltaUsd: number,
): Promise<{ halted: boolean; daySpendUsd: number; capUsd: number }> {
  const result = await addRunCostWithinBudget(db, {
    runId: run.id,
    attempt: run.attempt,
    workspaceId: run.workspace_id,
    runDate: run.run_date,
    deltaUsd,
  });
  return { halted: result.halted, daySpendUsd: result.daySpendUsd, capUsd: result.capUsd };
}

/**
 * WHERE A WITHHELD REPORT BROKE — for the operator's log, never the owner.
 *
 * A withheld report is never stored (the absence of the row is the publish
 * rule), so the gate's reason was all anyone could see — and "numerals absent
 * from the payload: 301" cannot tell a model that invented a figure from one
 * writing "a 301 redirect". This returns only the lines of the report that
 * carry what the reason names: the numerals after "payload:", and any quoted
 * word. At most three, each cut to 300 characters.
 */
export function offendingLines(reportMd: string, reason: string, max = 3): string[] {
  const numerals = [...(reason.match(/payload:\s*([\d.,\s]+)/)?.[1] ?? '').matchAll(/\d+(?:\.\d+)?/g)].map((m) => m[0]);
  const words = [...reason.matchAll(/'([^']+)'/g)].map((m) => m[1]!.toLowerCase());
  const hit = (line: string) =>
    numerals.some((n) => new RegExp(`(^|[^\\d.])${n.replace('.', '\\.')}(?![\\d])`).test(line)) ||
    words.some((w) => line.toLowerCase().includes(w));
  return reportMd
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && hit(l))
    .slice(0, max)
    .map((l) => l.slice(0, 300));
}

/**
 * CVL-712: the run holds its one paid call's worst case on the platform day from just before that call until the run
 * ends, whichever way it ends: the hold is taken inside, let go here.
 */
export async function runPipeline(
  db: PgDriver,
  deps: PipelineDeps,
  run: ClaimedRunInfo,
): Promise<PipelineOutcome> {
  const held: { hold?: string } = {};
  try {
    return await runHeldPipeline(db, deps, run, held);
  } finally {
    await releasePlatformSpend(db, held.hold);
  }
}

async function runHeldPipeline(
  db: PgDriver,
  deps: PipelineDeps,
  run: ClaimedRunInfo,
  held: { hold?: string },
): Promise<PipelineOutcome> {
  // Pre-flight AND the before-pull re-check share this first evaluation:
  // at/over the stop, nothing external ever fires. A zero-delta meter reads
  // the standing state without pretending to have spent anything.
  const pre = await meter(db, run, 0);
  if (pre.halted) {
    return { outcome: 'halted_budget', error: 'budget stop: pre-flight', costUsd: 0 };
  }
  const pulled = await deps.pull(run);
  // Landed BEFORE anything else can throw: the dollars are on the row even
  // if the next line dies.
  const afterPull = await meter(db, run, pulled.costUsd ?? 0);

  const computed = await deps.compute(run, pulled.docs, pulled.cannot_measure ?? []);
  if (computed.exit === 3) {
    deps.alert(
      `operator run ${run.id} (${run.run_type}, ${run.run_date}) aborted: script contract failure`,
    );
    return { outcome: 'aborted_script', error: computed.error, costUsd: 0 };
  }

  // Mid-run stop before the LLM call, judged on the row's real accumulated
  // spend (the pull's cost is already there). Partials are discarded.
  if (afterPull.halted) {
    return { outcome: 'halted_budget', error: 'budget stop: mid-run', costUsd: 0 };
  }

  // CVL-712 (0539; review finding 5, closes Q13): the narration is the run's one paid call (the pulls are the free
  // connector reads, the packs our own scripts), and its worst case is known: held on the platform day just before it,
  // so a concurrent buyer cannot take it from under the run. A figure that is not above 0 holds nothing: refused.
  const usdMax = deps.narrateUsdMax(run, computed.payload);
  const platform = usdMax > 0 ? await holdPlatformSpend(db, run.workspace_id, usdMax) : null;
  if (!platform?.hold) {
    return { outcome: 'halted_budget', error: `budget stop: ${platform?.block === 'suspended' ? 'account suspended' : 'platform ceiling'}`, costUsd: 0 };
  }
  held.hold = platform.hold;

  const narrated = await deps.narrate(run, computed.payload);
  await meter(db, run, narrated.costUsd ?? 0);

  const gated = await deps.gate(narrated.reportMd, computed.payload);
  if (!gated.ok) {
    if (gated.infra) {
      // OUR plumbing could not run the check. Publication still stops, but
      // the outcome must stay RE-CLAIMABLE (failed_fidelity is terminal) —
      // and the page must not blame the model for our broken gate.
      deps.alert(
        `operator run ${run.id} (${run.run_type}, ${run.run_date}) gate could not run: ${gated.reason}`,
      );
      return { outcome: 'failed', error: gated.reason.slice(0, 500), costUsd: 0 };
    }
    deps.alert(
      `operator run ${run.id} (${run.run_type}, ${run.run_date}) failed fidelity: ${gated.reason}`,
    );
    for (const line of offendingLines(narrated.reportMd, gated.reason)) {
      deps.alert(`operator run ${run.id} withheld line: ${line}`);
    }
    // NO report row, and the outcome says exactly why — the absence of the
    // row IS the publish rule.
    return { outcome: 'failed_fidelity', error: gated.reason.slice(0, 500), costUsd: 0 };
  }

  const rows = await db.query<{ id: string }>(
    `INSERT INTO operator_reports (run_id, workspace_id, body_md, payload)
     VALUES ($1, $2, $3, $4::jsonb)
     ON CONFLICT (run_id) DO UPDATE SET body_md = excluded.body_md, payload = excluded.payload
     RETURNING id`,
    [run.id, run.workspace_id, narrated.reportMd, JSON.stringify(computed.payload)],
  );
  return { outcome: 'published', costUsd: 0, reportId: rows[0]!.id };
}
