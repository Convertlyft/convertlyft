import { recordRunUsage } from './connect-vault';
import type { ConnectProvider } from './connect-channels';

/**
 * CVL-86 s2c-7 — the operator's half of CVL-122's metering obligation.
 *
 * The connection ledger is CVL-122's, and its rule is explicit: operators
 * NEVER insert usage rows directly — they call the vault's exported meter
 * with a required run_ref. This module is that call, and nothing more.
 *
 * ONE ROW PER (workspace, provider, run). The ref is the run id, prefixed
 * so an operator run can never collide with an apply key in the shared
 * kind='run' namespace (see seo-connectors' mutate). The table's unique
 * index makes a replay a no-op, so a re-run of the same row — the single
 * transport-class rerun — never double-counts a tenant's consumption.
 *
 * Only providers the run actually READ are metered: a channel that was
 * unreadable (a cannot-measure limit) consumed nothing, and billing it
 * would charge a tenant for a gap we asked them to fix.
 */
export async function recordRunConsumption(
  workspaceId: string,
  runId: string,
  providersRead: readonly ConnectProvider[],
): Promise<void> {
  for (const provider of providersRead) {
    await recordRunUsage(workspaceId, provider, `run:${runId}`);
  }
}
