/**
 * PRICE BOOKS (admin module A4; decisions §6.1, Q6, Q7, Q-B, R7, R9, R15).
 *
 * A price book version is the whole offer at one moment: every plan row (the
 * Scale ladder as one row per step), the credit multiplier the metering trigger
 * [removed when published: a note that named a real site or a private business detail]
 * Versions live in `price_book_versions` / `price_book_plans` (0256); a
 * billing account is PINNED to one (`billing_accounts.price_book_version`),
 * and checkout, the webhook and the metering trigger read the pinned one.
 *
 * VERSION 1 IS plans.ts, NEVER A TYPED COPY. `priceBookSeedPayload()` builds it
 * from the lineup in plans.ts; 0256 seeds it through `cvl_price_book_seed`
 * with the JSON `scripts/price-book-seed.ts` prints, and the seed test compares
 * the database rows with this function, so the two cannot drift silently.
 *
 * ENFORCED OR DISPLAY, said per field (`FIELD_MODES`), because a figure the
 * owner can edit but no code reads must not look like it changes anything.
 */
import {
  CREDITS_PER_VENDOR_USD,
  PLAN_IDS,
  SCALE_STEPS,
  TOPUP_CREDITS_PER_PACK,
  TOPUP_USD_PER_PACK,
  planEntitlements,
  type PlanId,
  type PlanInterval,
} from './plans';

export interface PriceBookStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
}

/** Every figure a version holds. */
export const PRICE_BOOK_FIELDS = [
  'price_usd_monthly', 'price_usd_yearly', 'credits_per_month', 'visits_per_month', 'pages_per_month',
  'event_retention_months', 'legacy', 'credit_multiplier', 'pack_credits', 'pack_usd',
] as const;
export type PriceBookField = (typeof PRICE_BOOK_FIELDS)[number];
export type FieldMode = 'enforced' | 'display';

/**
 * WHAT CODE READS FROM THE PINNED VERSION (enforced) and what it still reads
 * from plans.ts (display). Enforced today: the plan prices (checkout, plan
 * change, the webhook's amount check, the schedule phase), the pack price
 * (checkout, the webhook), and the credit multiplier (the metering trigger,
 * `cvl_credits_for_usd(usd, account)`). Everything else is shown, not applied:
 * the monthly refill, the meters, the pack's credits and the sold/legacy
 * boundary still come from plans.ts.
 */
export const FIELD_MODES: Readonly<Record<PriceBookField, FieldMode>> = {
  price_usd_monthly: 'enforced',
  price_usd_yearly: 'enforced',
  credit_multiplier: 'enforced',
  pack_usd: 'enforced',
  credits_per_month: 'display',
  visits_per_month: 'display',
  pages_per_month: 'display',
  event_retention_months: 'display',
  legacy: 'display',
  pack_credits: 'display',
};

/** One plan row. `step_visits` is the Scale step; 0 on every other tier. */
export interface PriceRow {
  plan: PlanId;
  step_visits: number;
  legacy: boolean;
  price_usd_monthly: number;
  price_usd_yearly: number;
  credits_per_month: number;
  visits_per_month: number | null;
  pages_per_month: number | null;
  event_retention_months: number;
}

export interface PriceBookPayload {
  version: number;
  label: string;
  credit_multiplier: number;
  pack_credits: number;
  pack_usd: number;
  field_modes: Record<PriceBookField, FieldMode>;
  plans: PriceRow[];
}

function rowOf(plan: PlanId, visits: number | null): PriceRow {
  const e = planEntitlements(plan, visits)!;
  return {
    plan,
    step_visits: plan === 'scale' ? e.scaleVisits! : 0,
    legacy: e.legacy,
    price_usd_monthly: e.priceUsdMonthly,
    price_usd_yearly: e.priceUsdYearly,
    credits_per_month: e.creditsPerMonth,
    visits_per_month: e.visitsPerMonth,
    pages_per_month: e.pagesPerMonth,
    event_retention_months: e.eventRetentionMonths,
  };
}

/** Version 1: the lineup in plans.ts, all seven ids, the Scale ladder as rows. */
export function priceBookSeedPayload(): PriceBookPayload {
  const plans: PriceRow[] = [];
  for (const id of PLAN_IDS) {
    if (id === 'scale') for (const s of SCALE_STEPS) plans.push(rowOf('scale', s.visits));
    else plans.push(rowOf(id, null));
  }
  return {
    version: 1,
    label: 'v1 — the plans.ts lineup',
    credit_multiplier: CREDITS_PER_VENDOR_USD,
    pack_credits: TOPUP_CREDITS_PER_PACK,
    pack_usd: TOPUP_USD_PER_PACK,
    field_modes: { ...FIELD_MODES },
    plans,
  };
}

/** Re-run the seed: 'inserted' the first time, 'unchanged' after; a published v1 that differs raises. */
export async function seedPriceBook(db: PriceBookStore, payload: PriceBookPayload = priceBookSeedPayload()): Promise<string> {
  const [r] = await db.query<{ out: string }>('select public.cvl_price_book_seed($1::jsonb) as out', [JSON.stringify(payload)]);
  return r!.out;
}

/* ------------------------------------------------------------------------- *
 * Reading a version
 * ------------------------------------------------------------------------- */

export interface PriceVersion {
  version: number;
  label: string;
  status: 'draft' | 'published';
  basedOn: number | null;
  creditMultiplier: number;
  packCredits: number;
  packUsd: number;
  fieldModes: Record<string, FieldMode>;
  effectiveAt: string | null;
  publishedAt: string | null;
  grandfather: boolean | null;
  tierMap: Record<string, string> | null;
  noticeDays: number | null;
  plans: PriceRow[];
}

const ISO = (col: string) => `to_char(${col} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

interface VersionDbRow {
  version: number; label: string; status: 'draft' | 'published'; based_on: number | null;
  credit_multiplier: number; pack_credits: number; pack_usd: string | number;
  field_modes: Record<string, FieldMode>; effective_at: string | null; published_at: string | null;
  grandfather: boolean | null; tier_map: Record<string, string> | null; notice_days: number | null;
}
const VERSION_COLS = `version, label, status, based_on, credit_multiplier, pack_credits, pack_usd, field_modes,
  ${ISO('effective_at')} as effective_at, ${ISO('published_at')} as published_at, grandfather, tier_map, notice_days`;

function toRow(r: Record<string, unknown>): PriceRow {
  const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return {
    plan: r.plan as PlanId,
    step_visits: Number(r.step_visits),
    legacy: Boolean(r.legacy),
    price_usd_monthly: Number(r.price_usd_monthly),
    price_usd_yearly: Number(r.price_usd_yearly),
    credits_per_month: Number(r.credits_per_month),
    visits_per_month: n(r.visits_per_month),
    pages_per_month: n(r.pages_per_month),
    event_retention_months: Number(r.event_retention_months),
  };
}

const RANK = `(select t.rank from public.plan_tiers t where t.plan = p.plan)`;

export async function loadPlanRows(db: PriceBookStore, version: number): Promise<PriceRow[]> {
  const rows = await db.query<Record<string, unknown>>(
    `select p.* from public.price_book_plans p where p.version = $1 order by ${RANK}, p.step_visits`, [version]);
  return rows.map(toRow);
}

function toVersion(v: VersionDbRow, plans: PriceRow[]): PriceVersion {
  return {
    version: Number(v.version), label: v.label, status: v.status, basedOn: v.based_on === null ? null : Number(v.based_on),
    creditMultiplier: Number(v.credit_multiplier), packCredits: Number(v.pack_credits), packUsd: Number(v.pack_usd),
    fieldModes: v.field_modes, effectiveAt: v.effective_at, publishedAt: v.published_at,
    grandfather: v.grandfather, tierMap: v.tier_map, noticeDays: v.notice_days === null ? null : Number(v.notice_days),
    plans,
  };
}

/** One version with its rows, or null. */
export async function loadVersion(db: PriceBookStore, version: number): Promise<PriceVersion | null> {
  if (!Number.isInteger(version) || version < 1) return null;
  const [v] = await db.query<VersionDbRow>(`select ${VERSION_COLS} from public.price_book_versions where version = $1`, [version]);
  return v ? toVersion(v, await loadPlanRows(db, version)) : null;
}

/** A PUBLISHED version, or null — what checkout and the webhook price against. */
export async function loadPublishedVersion(db: PriceBookStore, version: number): Promise<PriceVersion | null> {
  const v = await loadVersion(db, version);
  return v && v.status === 'published' ? v : null;
}

export async function listVersions(db: PriceBookStore): Promise<PriceVersion[]> {
  const vs = await db.query<VersionDbRow>(`select ${VERSION_COLS} from public.price_book_versions order by version desc`);
  return Promise.all(vs.map(async (v) => toVersion(v, await loadPlanRows(db, Number(v.version)))));
}

/** The version an account is priced at (its pin, a due move, or the current published one). */
export async function accountPriceVersion(db: PriceBookStore, accountId: string): Promise<number | null> {
  const [r] = await db.query<{ v: number | null }>('select public.cvl_account_price_version($1::uuid) as v', [accountId]);
  return r?.v === null || r?.v === undefined ? null : Number(r.v);
}

export async function workspacePriceVersion(db: PriceBookStore, workspaceId: string): Promise<{ accountId: string; version: number | null } | null> {
  const [r] = await db.query<{ acct: string; v: number | null }>(
    `select w.billing_account_id as acct, public.cvl_account_price_version(w.billing_account_id) as v
       from public.workspaces w where w.id = $1`, [workspaceId]);
  if (!r?.acct) return null;
  return { accountId: r.acct, version: r.v === null ? null : Number(r.v) };
}

/* ------------------------------------------------------------------------- *
 * Pricing against a version
 * ------------------------------------------------------------------------- */

/** The row for a tier at a Scale step (null step = the base, the smallest). */
export function versionRow(v: Pick<PriceVersion, 'plans'>, plan: string, visits: number | null | undefined): PriceRow | null {
  const rows = v.plans.filter((r) => r.plan === plan);
  if (rows.length === 0) return null;
  if (plan !== 'scale') return rows[0]!;
  const steps = [...rows].sort((a, b) => a.step_visits - b.step_visits);
  if (visits === null || visits === undefined) return steps[0]!;
  return steps.find((r) => r.step_visits === visits) ?? null;
}

/** Whole dollars for one interval, or null when the version has no such row. */
export function versionPriceUsd(v: Pick<PriceVersion, 'plans'>, plan: string, interval: PlanInterval, visits: number | null): number | null {
  const row = versionRow(v, plan, visits);
  if (!row) return null;
  return interval === 'year' ? row.price_usd_yearly : row.price_usd_monthly;
}

export type PricedPurchase =
  | { readonly kind: 'plan'; readonly plan: string; readonly interval: PlanInterval; readonly visits: number | null }
  | { readonly kind: 'topup'; readonly packs: number };

/** In cents, from the version; null when the version cannot price it (refuse, never fall back). */
export function versionAmountCents(v: Pick<PriceVersion, 'plans' | 'packUsd'>, purchase: PricedPurchase): number | null {
  if (purchase.kind === 'topup') return Math.round(purchase.packs * v.packUsd * 100);
  const usd = versionPriceUsd(v, purchase.plan, purchase.interval, purchase.visits);
  return usd === null ? null : Math.round(usd * 100);
}

/** The metering rule at a version's multiplier: ceil(usd × multiplier), on a float-safe product. */
export function creditsForUsd(usd: number, multiplier: number = CREDITS_PER_VENDOR_USD): number {
  if (!(usd > 0)) return 0;
  return Math.ceil(Number((usd * multiplier).toFixed(6)));
}

/* ------------------------------------------------------------------------- *
 * Retention actually kept (R15 B)
 * ------------------------------------------------------------------------- */

export interface RetentionKept {
  /** Months of events the database is configured to keep; null = unreadable. */
  months: number | null;
  source: 'partman' | 'unreadable';
}

/** partman.part_config.retention for events_v2, read by `cvl_events_retention_months()` (0256). */
export async function readRetentionKept(db: PriceBookStore): Promise<RetentionKept> {
  const [r] = await db.query<{ m: number | null }>('select public.cvl_events_retention_months() as m');
  const m = r?.m === null || r?.m === undefined ? null : Number(r.m);
  return m === null ? { months: null, source: 'unreadable' } : { months: m, source: 'partman' };
}

/** Rows promising more event history than is kept. Unreadable retention flags every row. */
export function retentionViolations(v: Pick<PriceVersion, 'plans'>, kept: RetentionKept): PriceRow[] {
  return v.plans.filter((r) => kept.months === null || r.event_retention_months > kept.months);
}
