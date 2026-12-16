import {
  OPERATOR_MODEL_ROUTING,
  runPipeline,
  type ClaimedRunInfo,
  type OperatorRunClass,
  type OperatorRunner,
  type PgDriver,
  type RunnerResult,
} from '@convertlyft/db';
import { narrateWorstUsd } from './operator-narrate';
import type { CannotMeasure } from './operator-pull';
import type { PackResult } from './operator-scripts';
import type { GateResult } from './operator-gate';
import type { ConnectProvider } from './connect-channels';

/**
 * CVL-86 s2c-8 — the binding: the six deps assembled into the runner
 * `workerSweep` claims runs for.
 *
 * Each dep is proven in its own suite (pull, script pack, narration, gate,
 * meter); what this module owns is the WIRING, and three rules live here
 * because they only exist once the pieces are joined:
 *
 *   1. The limits ride INTO the payload. A channel we could not read and a
 *      script that could not measure both become `cannot_measure` rows the
 *      model narrates — the report states them; it never shows a zero.
 *   2. The meter counts what was READ. Providers whose docs actually
 *      landed are metered; an unreadable channel consumed nothing and
 *      billing it would charge a tenant for a gap we asked them to fix.
 *   3. A gate failure or a script abort publishes NOTHING, and the alert
 *      carries the named reason (an infra-class gate failure says so, so a
 *      page for our own plumbing never blames the model).
 *
 * The deps are injected rather than imported so this module — and the
 * pipeline under it — stays testable without python, a network, or a
 * [removed when published: a note that named a real site or a private business detail]
 */

export interface OperatorBindings {
  /** The channels this run class reads. */
  providers: readonly ConnectProvider[];
  pull(
    workspaceId: string,
    providers: readonly ConnectProvider[],
  ): Promise<{
    docs: Record<string, unknown>;
    cannot_measure: CannotMeasure[];
    retry: ConnectProvider[];
  }>;
  compute(run: ClaimedRunInfo, docs: Record<string, unknown>): Promise<PackResult>;
  narrate(
    runClass: OperatorRunClass,
    payload: unknown,
    spine: string,
    /** 0265: whose run this is, so the narration's vendor call lands on the
     *  right site's ledger. */
    ctx: { workspaceId: string; runId: string },
  ): Promise<{ reportMd: string; costUsd?: number }>;
  gate(reportMd: string, payload: unknown): Promise<GateResult>;
  meter(
    workspaceId: string,
    runId: string,
    providersRead: readonly ConnectProvider[],
  ): Promise<void>;
  alert(message: string): void;
  /** The operator core, assembled from the skills (CVL-90 / S7). */
  spine: string;
}

export function buildOperatorRunner(db: PgDriver, deps: OperatorBindings): OperatorRunner {
  return async (run: ClaimedRunInfo): Promise<RunnerResult> => {
    // run_type is free text in the DB and the API validates only a shape,
    // so the cast to a run class is a claim — check it HERE, before a pull
    // spends real vendor calls on a run whose model cannot be resolved.
    if (!(run.run_type in OPERATOR_MODEL_ROUTING)) {
      deps.alert(`operator run ${run.id}: unknown run class ${run.run_type}`);
      return { outcome: 'failed', error: `unknown run class: ${run.run_type}` };
    }
    // Carried across the pipeline's two steps: pull states the channel
    // limits, compute states the measurement limits, and the payload must
    // end up holding both.
    type Pulled = Awaited<ReturnType<OperatorBindings['pull']>>;
    let pulled: Pulled | null = null;

    const outcome = await runPipeline(
      db,
      {
        pull: async () => {
          pulled = await deps.pull(run.workspace_id, deps.providers);
          return { docs: pulled.docs, cannot_measure: pulled.cannot_measure };
        },
        compute: async (claimed, docs, cannotMeasure) => {
          const pack = await deps.compute(claimed, docs as Record<string, unknown>);
          if (pack.aborted) {
            return { exit: 3, error: `${pack.aborted.script}: ${pack.aborted.error}` };
          }
          // EVERY limit class lands in ONE list the model narrates: the
          // channels we could not read, the channels the vendor was
          // temporarily unable to serve (ours, not the tenant's), and the
          // scripts that could not measure. A provider that appears in
          // none of these would be a silent hole in the report.
          const limits = [
            ...cannotMeasure,
            ...(pulled?.retry ?? []).map((provider) => ({
              provider,
              reason: 'temporarily_unavailable',
              owner_action:
                'Nothing for you to do — the provider was unreachable this run; we read it next run.',
            })),
            ...pack.cannot_measure.map((c) => ({ script: c.script, reason: c.reason })),
          ];
          return {
            exit: limits.length > 0 ? 2 : 0,
            payload: { results: pack.results, cannot_measure: limits },
          };
        },
        narrateUsdMax: (claimed, payload) => narrateWorstUsd(claimed.run_type as OperatorRunClass, deps.spine, payload),
        narrate: async (claimed, payload) =>
          deps.narrate(claimed.run_type as OperatorRunClass, payload, deps.spine, { workspaceId: claimed.workspace_id, runId: claimed.id }),
        // The infra flag rides through: a gate that could not RUN is our
        // fault and must stay re-claimable, not terminal failed_fidelity.
        gate: async (reportMd, payload) => deps.gate(reportMd, payload),
        alert: deps.alert,
      },
      run,
    );

    // The meter runs only on a published report, and only for the channels
    // whose docs actually landed.
    if (outcome.outcome === 'published' && pulled) {
      const landed: Pulled = pulled;
      const read = deps.providers.filter((p) => landed.docs[p] !== undefined);
      if (read.length > 0) {
        // The ledger is idempotent, so a metering failure NEVER revokes a
        // published report: letting it throw would flip the outcome to a
        // re-claimable `failed` over a report the owner can already read,
        // and the rerun would pay for the model a second time.
        await deps
          .meter(run.workspace_id, run.id, read)
          .catch((error: unknown) =>
            deps.alert(
              `operator run ${run.id} published but not metered: ` +
                (error instanceof Error ? error.message : String(error)),
            ),
          );
      }
    }
    return outcome;
  };
}
