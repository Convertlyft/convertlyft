/**
 * Backlog #90 — the spend class on the machine door: what a paid call would
 * cost, said BEFORE it runs, and a caller's own ceiling on it.
 *
 *   dry_run: true      buys nothing; answers how much of today's limit is used (rounded),
 *                      whether the call fits (fits_today) and the plan's allowances (CVL-446 #7, CVL-448)
 *   confirm_cost: N    compared only with Pricing v2 off; with it on it is accepted and ignored
 *
 * Estimates are the code's own worst cases (the research gate's reserve, a
 * crawl's page cap at 1 credit a page), converted by 0245's rule. They are
 * estimates: the charge is what the work actually cost.
 */
import { creditsFor, readUsage } from '../../../../packages/db/src/usage';
import { spendBlock } from '../../../../packages/db/src/operator-budget';
import { ToolFailure, type ToolContext } from '../registry';
import { pricingV2On } from '../../../../packages/db/src/pricing-v2';
import { accountAllowances, type AllowanceKind } from '../../../../packages/db/src/allowances';
// @ts-expect-error — plain ESM JavaScript, no types (as the room's other modules).
import { readAllowance } from '../../../web/seo-allowances.mjs';

export { creditsFor };

/**
 * Today's limit for this site, ROUNDED (CVL-446 #7, daily-limit.ts), and whether paid work is paused. The credit
 * fields stay as contract, always null: reads around a call would give the hidden limit away.
 */
export async function todayLimit(ctx: ToolContext) {
  const [usage, blocked] = await Promise.all([readUsage(ctx.db, ctx.workspaceId, { credits: false }), spendBlock(ctx.db, ctx.workspaceId)]);
  const d = usage.daily_limit;
  return {
    used_percent: d.used_percent,
    used_step: d.used_step,
    used_words: d.used_words,
    near_limit: d.near_limit,
    limit_credits: null,
    used_credits: null,
    left_credits: null,
    paused: d.paused ?? blocked ?? null,
    resets_at: d.resets_at,
  };
}

/**
 * CVL-446 #7 (owner decision c): whether this call fits today's limit, from the ROUNDED state only — never from the
 * call's estimate against what is left (varying a call's size would then measure what is left, and so the limit).
 * no when paused or used up, unsure near the limit, yes otherwise.
 */
export function fitsToday(today: { paused: unknown; used_step: string; near_limit: boolean }): 'yes' | 'no' | 'unsure' {
  if (today.paused || today.used_step === 'used_up') return 'no';
  return today.near_limit ? 'unsure' : 'yes';
}

/** CVL-446 #7: which plan allowance an action uses, and how many (atMost: an upper bound, the chain decides). */
export interface AllowanceUse { kind: AllowanceKind; count: number; atMost?: boolean }
const ALLOWANCE_NAMES: Record<AllowanceKind, string> = { page_plans: 'SEO content briefs', fix_drafts: 'fix drafts', keywords: 'tracked keywords', competitors: 'competitors' };

/**
 * CVL-446 #7 (owner, CVL-448: credits are a hidden cost meter that never blocks; plan allowances are the only limits a
 * customer sees): the allowance a paid action uses, what is left before and after it, and whether it fits, by the
 * gate's own arithmetic (seo-allowances.mjs allowanceLeft: a brief still building holds its place). Null when nothing
 * gates the action: it uses no allowance, Pricing v2 is off, or the plan sets no limit for it.
 */
export async function allowanceAfter(ctx: ToolContext, use: AllowanceUse | null) {
  if (!use || !pricingV2On()) return null;
  const one = async (sql: string, p: unknown[]) => (await ctx.db.query<Record<string, unknown>>(sql, p))[0] ?? null;
  const r = (await readAllowance(one, ctx.workspaceId, use.kind)) as { lim: unknown; used: unknown; building: unknown } | null;
  if (!r || r.lim == null) return null;
  return allowanceAfterOf({ limit: Number(r.lim), used: Number(r.used), building: Number(r.building ?? 0) }, use);
}

/**
 * The arithmetic, as the gate's (allowanceRefusal / allowanceLeft): left is limit − used − building, never below 0.
 * An upper bound (at_most: the chain makes what fits and skips the rest) fits when at least one fits; an exact count
 * fits when all of it does.
 */
export function allowanceAfterOf(a: { limit: number; used: number; building: number } | null, use: AllowanceUse) {
  if (!a) return null;
  const left = Math.max(0, a.limit - a.used - a.building);
  return {
    kind: use.kind, name: ALLOWANCE_NAMES[use.kind], uses: use.count, at_most: use.atMost === true,
    used: a.used, limit: a.limit, building: a.building, left, left_after: Math.max(0, left - use.count),
    fits: use.count === 0 || (use.atMost === true ? left > 0 : use.count <= left),
  };
}

/**
 * The dry-run answer: the plan's allowances, the allowance this action uses, and a fair-use note. CVL-448 (a): one
 * wording, switch or not — credits are a hidden cost meter, so `estimated_credits_max` is always null (the field stays
 * as contract).
 */
export async function dryRun(ctx: ToolContext, tool: string, extra: Record<string, unknown> = {}, use: AllowanceUse | null = null) {
  const allowance = await allowanceAfter(ctx, use);
  const today = await todayLimit(ctx);
  const fits_today = fitsToday(today);
  return {
    evidence: 'modelled' as const,
    dry_run: true,
    tool,
    estimated_credits_max: null,
    allowance,
    today,
    fits_today,
    allowances: await accountAllowances(ctx.db as never, ctx.workspaceId),
    note: 'Nothing was done. This is included in your plan, inside today’s limit for paid search data; an SEO content brief uses one of the month’s (see allowances).',
    ...extra,
  };
}

/** Refuses when the caller's `confirm_cost` is below the estimate. */
export function holdToConfirmCost(args: Record<string, unknown>, estimate: number): void {
  const cap = args.confirm_cost;
  if (typeof cap !== 'number' || !Number.isFinite(cap)) return;
  // CVL-446 #7 (owner decision c): under Pricing v2 nothing is charged per call, so confirm_cost is accepted and not
  // compared — comparing it let a caller binary-search the hidden estimate.
  if (pricingV2On()) return;
  if (estimate > cap) {
    // CVL-448: the sentence can be relayed to an owner, so it never names credits (the figure stays in the fields).
    throw new ToolFailure(`This call is estimated above your confirm_cost of ${cap}, so nothing was done.`, {
      code: 'over_confirm_cost', estimated_credits_max: estimate, confirm_cost: cap, http_status: 402,
    });
  }
}
