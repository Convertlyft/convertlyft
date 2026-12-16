import type { CreditStore } from './credit-ledger';
import type { MemberStore } from './members';
import { PLAN_IDS, PLANS, isPlanId, type PlanId } from './plans';
import {
  PROMO_COLUMNS, type Promo, type PromoKind, type PromoRow, generatePromoCode, isVanityCode, normalizePromoCode, readPromoRow,
} from './promo';

/**
 * PROMO CODES, THE ADMIN HALF (admin module A3; tab 10, decisions §1.2 "Promo
 * create / deactivate / duplicate", §10 "Promo admin"). The admin API checks
 * the guard (tick for credits / plan_trial, TOTP step-up for discount) and
 * writes the audit row; this file reads the form and writes the record.
 */

export interface TierOption {
  id: PlanId;
  label: string;
}

/** Not sold any more (plans.ts marks a legacy tier); read without assuming the field exists. */
const isLegacy = (id: PlanId): boolean => (PLANS[id] as { legacy?: boolean }).legacy === true;

/**
 * A tier the admin may give (a plan trial, a comp): paid and not legacy. Read
 * from plans.ts, never a list here, so new tiers appear on their own.
 */
export function isGivableTier(v: unknown): v is PlanId {
  return isPlanId(v) && PLANS[v].priceUsdMonthly > 0 && !isLegacy(v);
}

/** The givable tiers in plans.ts order, for the admin's pickers. */
export function tierOptions(): TierOption[] {
  return PLAN_IDS.filter((id) => isGivableTier(id)).map((id) => ({ id, label: PLANS[id].label }));
}

export interface PromoInput {
  kind: PromoKind;
  /** null = generate a high-entropy code. */
  code: string | null;
  credits: number | null;
  trialPlan: PlanId | null;
  trialDays: number | null;
  percentOff: number | null;
  duration: 'once' | 'repeating' | 'forever' | null;
  durationMonths: number | null;
  maxRedemptions: number | null;
  /** `2026-12-31T00:00:00.000Z` (the start of a UTC day) or null. */
  expiresAt: string | null;
  note: string | null;
}

export type PromoInputCheck = { ok: true; input: PromoInput } | { ok: false; error: string; field: string };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const blank = (v: unknown) => v === undefined || v === null || v === '';
const whole = (v: unknown, lo: number, hi: number): number | null | false => {
  if (blank(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= lo && n <= hi ? n : false;
};

/** The create form, checked and normalised. `now` decides "in the future". */
export function readPromoInput(body: unknown, now: Date = new Date()): PromoInputCheck {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const kind = b.kind;
  // CVL-448 (a), owner 2026-10-22: credits are a hidden cost meter, so no new code may give them. Codes made
  // before stay on file (and their redemptions in the ledger); redeeming one answers that the offer ended.
  if (kind === 'credits') return { ok: false, error: 'credit_promos_retired', field: 'kind' };
  if (kind !== 'discount' && kind !== 'plan_trial') return { ok: false, error: 'bad_kind', field: 'kind' };
  let code: string | null = null;
  if (!blank(b.code)) {
    code = normalizePromoCode(b.code);
    if (code === null) return { ok: false, error: 'bad_code', field: 'code' };
  }
  const max = whole(b.max_redemptions, 1, 2_147_483_647);
  if (max === false) return { ok: false, error: 'bad_max', field: 'max_redemptions' };
  let expiresAt: string | null = null;
  if (!blank(b.expires_on)) {
    if (typeof b.expires_on !== 'string' || !DAY.test(b.expires_on) || Number.isNaN(Date.parse(`${b.expires_on}T00:00:00Z`))) {
      return { ok: false, error: 'bad_expiry', field: 'expires_on' };
    }
    expiresAt = `${b.expires_on}T00:00:00.000Z`;
    if (Date.parse(expiresAt) <= now.getTime()) return { ok: false, error: 'expiry_in_past', field: 'expires_on' };
  }
  const note = blank(b.note) ? null : String(b.note).trim().slice(0, 500) || null;
  const input: PromoInput = {
    kind, code, credits: null, trialPlan: null, trialDays: null, percentOff: null, duration: null, durationMonths: null,
    maxRedemptions: max, expiresAt, note,
  };
  if (kind === 'plan_trial') {
    if (!isGivableTier(b.trial_plan)) return { ok: false, error: 'bad_trial_plan', field: 'trial_plan' };
    const d = whole(b.trial_days, 1, 366);
    if (d === false || d === null) return { ok: false, error: 'bad_trial_days', field: 'trial_days' };
    input.trialPlan = b.trial_plan;
    input.trialDays = d;
  } else {
    const p = whole(b.percent_off, 1, 100);
    if (p === false || p === null) return { ok: false, error: 'bad_percent', field: 'percent_off' };
    if (b.duration !== 'once' && b.duration !== 'repeating' && b.duration !== 'forever') return { ok: false, error: 'bad_duration', field: 'duration' };
    input.percentOff = p;
    input.duration = b.duration;
    if (b.duration === 'repeating') {
      const m = whole(b.duration_months, 1, 36);
      if (m === false || m === null) return { ok: false, error: 'bad_duration_months', field: 'duration_months' };
      input.durationMonths = m;
    }
  }
  return { ok: true, input };
}

export type CreatePromoResult = { ok: true; promo: Promo } | { ok: false; reason: 'code_taken' };

/** Insert one code. A typed code that is not in the generated shape is a vanity code. */
export async function createPromo(db: CreditStore, input: PromoInput, actorUserId: string): Promise<CreatePromoResult> {
  const code = input.code ?? generatePromoCode();
  const rows = await db.query<PromoRow>(
    `INSERT INTO promo_codes AS p (code, vanity, kind, credits, trial_plan, trial_days, percent_off, duration, duration_months,
                                   max_redemptions, expires_at, note, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::timestamptz, $12, $13)
     ON CONFLICT (code) DO NOTHING
     RETURNING ${PROMO_COLUMNS}`,
    [code, isVanityCode(code), input.kind, input.credits, input.trialPlan, input.trialDays, input.percentOff, input.duration,
      input.durationMonths, input.maxRedemptions, input.expiresAt, input.note, actorUserId],
  );
  return rows[0] ? { ok: true, promo: readPromoRow(rows[0]) } : { ok: false, reason: 'code_taken' };
}

export async function getPromo(db: MemberStore, id: string): Promise<Promo | null> {
  const [r] = await db.query<PromoRow>(`SELECT ${PROMO_COLUMNS} FROM promo_codes p WHERE p.id = $1`, [id]);
  return r ? readPromoRow(r) : null;
}

/** Newest first. */
export async function listPromos(db: MemberStore, limit = 200): Promise<Promo[]> {
  const rows = await db.query<PromoRow>(`SELECT ${PROMO_COLUMNS} FROM promo_codes p ORDER BY p.created_at DESC, p.code LIMIT $1`, [limit]);
  return rows.map(readPromoRow);
}

export async function deactivatePromo(db: MemberStore, id: string, actorUserId: string): Promise<Promo | null> {
  const [r] = await db.query<PromoRow>(
    `UPDATE promo_codes AS p SET active = false, deactivated_at = now(), deactivated_by = $2
      WHERE p.id = $1 AND p.active RETURNING ${PROMO_COLUMNS}`,
    [id, actorUserId],
  );
  return r ? readPromoRow(r) : null;
}

/** The same offer under a new generated code, counts at zero. */
export function duplicateInput(p: Promo): PromoInput {
  return {
    kind: p.kind, code: null, credits: p.credits, trialPlan: p.trialPlan, trialDays: p.trialDays, percentOff: p.percentOff,
    duration: p.duration, durationMonths: p.durationMonths, maxRedemptions: p.maxRedemptions, expiresAt: p.expiresAt, note: p.note,
  };
}

export interface PromoRedemptionRow {
  id: string;
  billingAccountId: string;
  ownerEmail: string | null;
  status: 'pending' | 'redeemed';
  via: 'link' | 'billing' | 'checkout';
  at: string;
}

/** Who used a code. `ownerEmail` needs the admin's narrow auth.users reader. */
export async function promoRedemptions(db: MemberStore, promoId: string): Promise<PromoRedemptionRow[]> {
  const rows = await db.query<{ id: string; acct: string; email: string | null; status: 'pending' | 'redeemed'; via: PromoRedemptionRow['via']; at: string }>(
    `SELECT r.id::text, r.billing_account_id::text AS acct, u.email, r.status, r.via,
            to_char(coalesce(r.redeemed_at, r.created_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
       FROM promo_redemptions r
       JOIN billing_accounts a ON a.id = r.billing_account_id
       LEFT JOIN admin_private.auth_users() u ON u.id = a.owner_user_id
      WHERE r.promo_id = $1 ORDER BY coalesce(r.redeemed_at, r.created_at) DESC LIMIT 500`,
    [promoId],
  );
  return rows.map((r) => ({ id: r.id, billingAccountId: r.acct, ownerEmail: r.email, status: r.status, via: r.via, at: r.at }));
}
