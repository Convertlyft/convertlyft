import type { PgDriver } from './driver';
import { PRICING } from './owner-words';
import { pricingV2On } from './pricing-v2';

/**
 * PRICING V2 — NAMED ALLOWANCES (pricing-v2-V2-allowances.md). The account's monthly allowances and
 * what it has used, read from `cvl_account_allowances` (0348), whose numbers are pricing-v2.ts's.
 * A null limit means the account is not on a v2 tier (a legacy or Scale plan before V9's move):
 * nothing is gated on a number nobody set.
 */

export type AllowanceKind = 'page_plans' | 'fix_drafts' | 'keywords' | 'competitors';

export interface Allowance {
  readonly limit: number | null;
  readonly used: number;
  /** null with no limit. Never below zero. */
  readonly left: number | null;
  /** Keywords only: how often they are checked (Free weekly, paid daily). */
  readonly cadence: 'daily' | 'weekly' | null;
  /** A support grant in force (0404), already inside `limit`; 0 with none. Shown as "+N … (support)". */
  readonly granted: number;
}

export type Allowances = Record<AllowanceKind, Allowance>;

/**
 * Kinds kept as a silent fair-use cap and never shown (owner 2026-10-17: fix drafts stay, their
 * allowance is on no pricing page, so no owner or agent surface names a count for them).
 */
export const HIDDEN_KINDS: readonly AllowanceKind[] = ['fix_drafts'];

/** What an owner or agent may see; the gates pass `{ includeHidden: true }`. */
export async function accountAllowances(db: PgDriver, workspaceId: string, opts: { includeHidden?: boolean } = {}): Promise<Allowances | null> {
  const rows = await db.query<{ kind: AllowanceKind; lim: number | null; used: string | number; cadence: 'daily' | 'weekly' | null }>(
    `select a.kind, a.lim, a.used, a.cadence
       from public.workspaces w, public.cvl_account_allowances(w.billing_account_id) a
      where w.id = $1 and w.billing_account_id is not null`,
    [workspaceId],
  );
  if (rows.length === 0) return null;
  const grants = await db.query<{ kind: AllowanceKind; extra: number }>(
    `select g.kind, g.extra
       from public.workspaces w, public.cvl_account_allowance_grants(w.billing_account_id) g
      where w.id = $1`,
    [workspaceId],
  );
  const out = {} as Record<AllowanceKind, Allowance>;
  for (const r of rows) {
    if (!opts.includeHidden && HIDDEN_KINDS.includes(r.kind)) continue;
    const used = Number(r.used);
    const limit = r.lim === null ? null : Number(r.lim);
    const granted = Number(grants.find((g) => g.kind === r.kind)?.extra ?? 0);
    out[r.kind] = { limit, used, left: limit === null ? null : Math.max(0, limit - used), cadence: r.cadence, granted };
  }
  return out;
}

/** Whether adding `adding` more of `kind` would pass its limit. */
export function overAllowance(a: Allowance | undefined, adding = 1): boolean {
  return a !== undefined && a.limit !== null && a.used + adding > a.limit;
}

const NOUN: Record<AllowanceKind, readonly [string, string]> = {
  page_plans: ['SEO content brief', 'SEO content briefs'], // D27 (was "page plans")
  fix_drafts: ['fix draft', 'fix drafts'],
  keywords: ['keyword', 'keywords'],
  competitors: ['competitor', 'competitors'],
};

/** The support grant's line beside a meter (0404): "+100 SEO content briefs this month (support)". Null with none. */
export function grantLine(kind: AllowanceKind, granted: number): string | null {
  if (!(granted > 0) || HIDDEN_KINDS.includes(kind)) return null;
  const noun = NOUN[kind][granted === 1 ? 0 : 1];
  const when = kind === 'keywords' || kind === 'competitors' ? 'for now' : 'this month';
  return `+${granted.toLocaleString('en-US')} ${noun} ${when} (support)`;
}

/** A hidden kind's refusal names no number (apps/web/seo-allowances.mjs says the same). */
export const FAIR_USE_LINE = 'Fix drafts are paused for the rest of this month (fair use). They start again on the 1st.';

/** The sentence every door returns when an allowance is used up (apps/web/seo-allowances.mjs says the same). */
export function allowanceLine(kind: AllowanceKind, limit: number): string {
  if (HIDDEN_KINDS.includes(kind)) return FAIR_USE_LINE;
  const noun = NOUN[kind][limit === 1 ? 0 : 1];
  if (kind === 'keywords' || kind === 'competitors') return `Your plan covers ${limit.toLocaleString('en-US')} ${noun}. ${PRICING.moveUp} for more.`;
  return `All ${limit.toLocaleString('en-US')} ${noun} for this month are used. ${PRICING.refills}, or ${PRICING.moveUp.toLowerCase()}.`;
}

/** Null when `adding` more fits, the switch is off, or the tier has no v2 numbers; else the sentence. */
export async function allowanceRefusalLine(
  db: PgDriver, workspaceId: string, kind: AllowanceKind, adding = 1, v2: boolean = pricingV2On(),
): Promise<string | null> {
  if (!v2) return null;
  const a = (await accountAllowances(db, workspaceId, { includeHidden: true }))?.[kind];
  return a && a.limit !== null && overAllowance(a, adding) ? allowanceLine(kind, a.limit) : null;
}
