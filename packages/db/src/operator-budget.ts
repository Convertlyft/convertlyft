import type { PgDriver } from './driver';
import { addRunCost } from './operator-runs';

/**
 * CVL-86 S3 — the per-tenant hard budget stop (pre-mortem Tier-1 #10).
 *
 * Spend is metered from what actually happened: the sum of
 * operator_runs.cost_usd over the tenant-calendar day, fed by the runner's
 * incremental meters (vendor `cost` fields + LLM spend — never a price
 * table). The ceiling is the workspace's own column when the owner set
 * one, else the platform safety net below. Crossing the ceiling HALTS the
 * run (the runner ends the attempt `halted_budget`), but the spend that
 * crossed still lands — it happened, and un-recording it would be the
 * invented number.
 */

/**
 * Platform safety net when no per-workspace ceiling is set — an internal
 * guardrail bounding a runaway run's blast radius, not a price (CVL-115
 * owns customer-facing credit economics; the owner tunes the real ceiling
 * per workspace).
 */
export const DEFAULT_DAILY_OPERATOR_COST_CAP_USD = 5;

/** This workspace's spend on this tenant-calendar day. 0276: the greater of
 *  the day's operator_runs sum (every run and attempt) and its vendor_calls
 *  sum, so spend the runners never mirrored — Ask, drafts, error fixes —
 *  counts against the ceiling too. */
export async function dailyOperatorSpend(
  db: PgDriver,
  workspaceId: string,
  runDate: string,
): Promise<number> {
  const rows = await db.query<{ spend: string }>(
    `SELECT cvl_site_day_spend($1, $2::date)::text AS spend`,
    [workspaceId, runDate],
  );
  return Number(rows[0]?.spend ?? 0);
}

/**
 * The ceiling in force for this workspace, and whether the owner chose it.
 * A pre-flight that must REFUSE before spending needs the same number the
 * meter will judge against, and telling an owner a limit was "set for this
 * site" when it is the platform net asserts a decision they never made.
 */
export async function operatorCostCap(
  db: PgDriver,
  workspaceId: string,
): Promise<{ capUsd: number; isPlatformDefault: boolean }> {
  const rows = await db.query<{ cap: string | null }>(
    `SELECT operator_daily_cost_cap_usd::text AS cap FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  const cap = rows[0]?.cap;
  return cap != null
    ? { capUsd: Number(cap), isPlatformDefault: false }
    : { capUsd: DEFAULT_DAILY_OPERATOR_COST_CAP_USD, isPlatformDefault: true };
}

/**
 * 0245 — the ceiling ABOVE this site's: today's platform-wide vendor spend
 * (every workspace, UTC day). One SQL function decides it (`cvl_spend_block`),
 * so this and the SEO service's `spendBlock` in apps/web/seo-guards.mjs cannot
 * disagree. Credits never block (0451, CVL-448): they are a hidden cost meter.
 */
export const DEFAULT_PLATFORM_DAILY_COST_CAP_USD = 20;

/** 'suspended' (0259, admin A7): the account was suspended by Convertlyft. It is
 *  0259's first branch of cvl_spend_block; an unknown value still reads as go. */
export type SpendBlock = 'suspended' | 'platform';

export function platformCapUsd(env: Record<string, string | undefined> = process.env): number {
  const v = Number(env.CVL_PLATFORM_DAILY_COST_CAP_USD);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_PLATFORM_DAILY_COST_CAP_USD;
}

/** Null = go. Asked BEFORE paid work starts; a metered cost may take the pool below zero, which blocks nothing. */
export async function spendBlock(db: Pick<PgDriver, 'query'>, workspaceId: string): Promise<SpendBlock | null> {
  const rows = await db.query<{ block: string | null }>('SELECT cvl_spend_block($1, $2::numeric) AS block', [
    workspaceId,
    platformCapUsd(),
  ]);
  const block = rows[0]?.block ?? null;
  // A database before 0451 may still answer 'credits'; it reads as go (CVL-448).
  return block === 'suspended' || block === 'platform' ? block : null;
}

/**
 * CVL-712 (0539): the platform day, RESERVED, for the TypeScript callers: apps/web/seo-guards.mjs holdPlatformSpend's
 * twin. Holds `usdMax` against today's platform spend under one advisory lock, so concurrent paid steps cannot each pass
 * the check and overshoot it, and a step whose worst case would cross the cap is refused before the vendor is asked.
 * A suspended account is refused first. `{ hold }` is let go with releasePlatformSpend once the cost is recorded.
 */
export type PlatformHold = { hold: string; block?: undefined } | { hold?: undefined; block: SpendBlock };

export async function holdPlatformSpend(db: Pick<PgDriver, 'query'>, workspaceId: string, usdMax: number): Promise<PlatformHold> {
  const rows = await db.query<{ r: { hold?: unknown; block?: unknown } | null }>(
    'SELECT cvl_hold_platform_spend($1, $2::numeric, $3::numeric) AS r', [workspaceId, usdMax, platformCapUsd()]);
  const r = rows[0]?.r ?? {};
  if (typeof r.hold === 'string') return { hold: r.hold };
  // No hold and no block we know: closed, as the platform ceiling.
  return { block: r.block === 'suspended' ? 'suspended' : 'platform' };
}

/** A release that fails only leaves the hold to lapse after 15 minutes (0539): never the step's failure. */
export async function releasePlatformSpend(db: Pick<PgDriver, 'query'>, hold: string | null | undefined): Promise<void> {
  if (!hold) return;
  try {
    await db.query('SELECT cvl_release_platform_spend($1)', [hold]);
  } catch (error) {
    console.error(`[spend] platform hold ${hold} not released (it lapses in 15 min): ${(error as Error)?.message ?? String(error)}`);
  }
}

/** The owner-facing sentence for a refusal. */
export function spendBlockReason(block: SpendBlock): string {
  if (block === 'suspended') {
    return 'This account is suspended by Convertlyft, so nothing was bought. Write to support@convertlyft.example to find out why.';
  }
  return 'Paid work is paused across Convertlyft while we check spending, so nothing was bought. It resumes at 00:00 UTC.';
}

export interface BudgetedMeterResult {
  /** false = the attempt fence refused (nothing metered). */
  landed: boolean;
  /** true = the day's spend now meets or exceeds the ceiling — the runner
   *  must end this attempt `halted_budget`. */
  halted: boolean;
  daySpendUsd: number;
  capUsd: number;
}

/**
 * The runner's one metering call: land the delta onto the RUNNING attempt
 * (attempt-fenced, like everything that touches a run), then judge the
 * day's total against the ceiling. One call, both jobs — a runner that
 * meters through here cannot forget to check the stop.
 */
export async function addRunCostWithinBudget(
  db: PgDriver,
  opts: {
    runId: string;
    attempt: number;
    workspaceId: string;
    runDate: string;
    deltaUsd: number;
    /** Test/override hook; production resolves the workspace column. */
    capUsd?: number;
  },
): Promise<BudgetedMeterResult> {
  const capUsd = opts.capUsd ?? (await operatorCostCap(db, opts.workspaceId)).capUsd;

  const landed = await addRunCost(db, opts.runId, opts.attempt, opts.deltaUsd);
  const daySpendUsd = await dailyOperatorSpend(db, opts.workspaceId, opts.runDate);
  return {
    landed,
    // Only a landed meter can newly cross; a fenced call reports the
    // standing state without claiming to have spent anything.
    // 0245/0259: a suspension or the platform ceiling stops the run too (credits never do, CVL-448).
    halted: daySpendUsd >= capUsd || (await spendBlock(db, opts.workspaceId)) !== null,
    daySpendUsd,
    capUsd,
  };
}
