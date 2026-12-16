/**
 * CVL-654 (Orch GO 9 Nov; CVL-712's holds carried onto Ask): the platform-day hold for the runner's model calls.
 *
 * Before it, the live Ask path held nothing against the platform day: its only spend bound was the $1 per-turn ceiling
 * (CVL-647). ask-loop now holds each model call's worst case (the same `worst` the ceiling checks) through 0539's
 * cvl_hold_platform_spend before the call leaves, and lets it go after the call. openRouterChat writes the call's
 * vendor_calls row before it returns or throws, so the release comes after the row.
 *
 * FAILS CLOSED: a hold the database will not give (blocked, suspended, or an error such as a missing grant) is a block,
 * and the call is never made. A release that fails only leaves the hold to lapse in 15 minutes (releasePlatformSpend).
 */
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { holdPlatformSpend, releasePlatformSpend, type SpendBlock } from '../../../packages/db/src/operator-budget.ts';

export type PlatformHold = { block: SpendBlock; release?: undefined } | { block?: undefined; release: () => Promise<void> };
export type PlatformHolder = (worstUsd: number) => Promise<PlatformHold>;

export function platformHolder(db: Pick<PgDriver, 'query'>, workspaceId: string): PlatformHolder {
  return async (worstUsd) => {
    try {
      const held = await holdPlatformSpend(db, workspaceId, worstUsd);
      if (held.block) return { block: held.block }; // holdPlatformSpend already reads an unknown reply as 'platform'
      const id = held.hold;
      return { release: () => releasePlatformSpend(db, id) };
    } catch (error) {
      console.error(`[ask] platform hold not taken, so the call is refused: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
      return { block: 'platform' };
    }
  };
}
