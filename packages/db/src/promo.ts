import { grantWithin } from './credit-admin';
import type { CreditStore } from './credit-ledger';
import type { MemberStore } from './members';
import { PLANS, type PlanId, isPlanId } from './plans';
import { planRank as rank } from './plan-overrides';

/**
 * PROMO CODES — the one validator and the redemption (admin module A3; decisions
 * §6.2 "Promo codes", Q4, Q5, R6, R11). Read 0255's header first: it carries
 * the atomic limit and the effective-plan rule.
 *
 * ONE VALIDATOR, THREE DOORS. `validatePromo` answers for the `?promo=` link
 * (redeemed at the sign-up callback, once the billing account exists), the
 * Billing room's "Redeem code" and Checkout's pre-validation. What each kind
 * does once valid:
 *
 *   credits     a 'promo' ledger row, expiring with the code      (redeemPromo)
 *   plan_trial  a plan_overrides row (source 'promo', ends_at) plus a 'promo'
 *               row of the trial tier's monthly credits, expiring at trial end;
 *               the 00:20 UTC refill closes it (plan-overrides.ts)  (redeemPromo)
 *   discount    a pending reservation at Checkout, attached to the session as
 *               discounts[0][coupon]; 'redeemed' in the webhook  (reserveCheckoutDiscount)
 *
 * Every write here is one transaction: the count, the redemption row and the
 * ledger / override row land together or not at all.
 */

/** 32 letters, no 0/O/1/I: 4 groups of 4 = 80 bits. */
export const PROMO_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const GENERATED_CODE_RE = /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/;
const CODE_RE = /^[A-Z0-9][A-Z0-9-]{2,38}[A-Z0-9]$/;
/** A Checkout discount is held this long: the session is created to expire with it. */
export const RESERVATION_MINUTES = 60;

export type PromoKind = 'discount' | 'credits' | 'plan_trial';
export type PromoDoor = 'link' | 'billing' | 'checkout';

/** A high-entropy code (the Shopify "Generate code" button, and the server's default). */
export function generatePromoCode(random: (n: number) => Uint8Array = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n))): string {
  const bytes = random(16);
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    if (i > 0 && i % 4 === 0) out += '-';
    out += PROMO_ALPHABET[bytes[i]! & 31];
  }
  return out;
}

/** Upper-cased, spaces removed; null when it cannot be a code at all. */
export function normalizePromoCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const code = raw.trim().toUpperCase().replace(/\s+/g, '');
  return CODE_RE.test(code) ? code : null;
}

/** A code that is not in the generated shape is a vanity code (guessable). */
export const isVanityCode = (code: string): boolean => !GENERATED_CODE_RE.test(code);

export interface Promo {
  id: string;
  code: string;
  vanity: boolean;
  kind: PromoKind;
  credits: number | null;
  trialPlan: PlanId | null;
  trialDays: number | null;
  percentOff: number | null;
  duration: 'once' | 'repeating' | 'forever' | null;
  durationMonths: number | null;
  stripeCouponId: string | null;
  maxRedemptions: number | null;
  redeemedCount: number;
  /** `2026-12-31T00:00:00Z`; null = no expiry. */
  expiresAt: string | null;
  active: boolean;
  note: string | null;
  createdAt: string;
}

const TS = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;
export const PROMO_COLUMNS = `p.id::text AS id, p.code, p.vanity, p.kind, p.credits::text AS credits, p.trial_plan,
  p.trial_days, p.percent_off, p.duration, p.duration_months, p.stripe_coupon_id, p.max_redemptions,
  p.redeemed_count, ${TS('p.expires_at')} AS expires_at, p.active, p.note, ${TS('p.created_at')} AS created_at`;

export interface PromoRow {
  id: string; code: string; vanity: boolean; kind: PromoKind; credits: string | null; trial_plan: string | null;
  trial_days: number | null; percent_off: number | null; duration: Promo['duration']; duration_months: number | null;
  stripe_coupon_id: string | null; max_redemptions: number | null; redeemed_count: number; expires_at: string | null;
  active: boolean; note: string | null; created_at: string;
}

export function readPromoRow(r: PromoRow): Promo {
  return {
    id: r.id, code: r.code, vanity: r.vanity, kind: r.kind,
    credits: r.credits === null ? null : Number(r.credits),
    trialPlan: isPlanId(r.trial_plan) ? r.trial_plan : null,
    trialDays: r.trial_days, percentOff: r.percent_off, duration: r.duration, durationMonths: r.duration_months,
    stripeCouponId: r.stripe_coupon_id, maxRedemptions: r.max_redemptions, redeemedCount: Number(r.redeemed_count),
    expiresAt: r.expires_at, active: r.active, note: r.note, createdAt: r.created_at,
  };
}

async function promoByCode(db: MemberStore, code: string): Promise<Promo | null> {
  const [row] = await db.query<PromoRow>(`SELECT ${PROMO_COLUMNS} FROM promo_codes p WHERE p.code = $1`, [code]);
  return row ? readPromoRow(row) : null;
}

export type PromoRefusal =
  | 'bad_code' | 'not_found' | 'inactive' | 'expired' | 'used_up' | 'already_redeemed'
  | 'vanity_not_by_link' | 'discount_at_checkout' | 'not_a_discount'
  | 'paid_subscription' | 'trial_not_higher' | 'trial_used' | 'plan_override_open' | 'no_account'
  /** CVL-448 (a): a credits code made before credit codes were retired. */
  | 'offer_ended';

/** What a valid code gives, said from the record (never from the request). */
export interface PromoOffer {
  code: string;
  kind: PromoKind;
  credits: number | null;
  trialPlan: PlanId | null;
  trialDays: number | null;
  /** The trial tier's monthly credits, from plans.ts. */
  trialCredits: number | null;
  percentOff: number | null;
  duration: Promo['duration'];
  durationMonths: number | null;
  expiresAt: string | null;
}

export function offerOf(p: Promo): PromoOffer {
  return {
    code: p.code, kind: p.kind, credits: p.credits, trialPlan: p.trialPlan, trialDays: p.trialDays,
    trialCredits: p.trialPlan === null ? null : PLANS[p.trialPlan].creditsPerMonth,
    percentOff: p.percentOff, duration: p.duration, durationMonths: p.durationMonths, expiresAt: p.expiresAt,
  };
}

export type PromoCheck = { ok: true; promo: Promo; offer: PromoOffer } | { ok: false; reason: PromoRefusal };


/**
 * THE ONE VALIDATOR. Reads only; the redeem functions call it again inside
 * their transaction and the conditional UPDATE has the last word on the count.
 */
export async function validatePromo(
  db: MemberStore,
  input: { code: unknown; billingAccountId: string; via: PromoDoor; now?: Date },
): Promise<PromoCheck> {
  const code = normalizePromoCode(input.code);
  if (code === null) return { ok: false, reason: 'bad_code' };
  const promo = await promoByCode(db, code);
  if (promo === null) return { ok: false, reason: 'not_found' };
  if (input.via === 'link' && promo.vanity) return { ok: false, reason: 'vanity_not_by_link' };
  const now = input.now ?? new Date();
  if (!promo.active) return { ok: false, reason: 'inactive' };
  if (promo.expiresAt !== null && Date.parse(promo.expiresAt) <= now.getTime()) return { ok: false, reason: 'expired' };
  // CVL-448 (a), owner 2026-10-22: credits are a hidden cost meter, so a credits code gives nothing now — checked,
  // redeemed or at checkout it answers that the offer ended, before anything is claimed or posted. Codes already
  // redeemed keep their ledger rows.
  if (promo.kind === 'credits') return { ok: false, reason: 'offer_ended' };

  const [acct] = await db.query<{ plan: string | null; sub: string | null; effective: string | null; mine: string | null; trials: string; open: string; lapsed: string }>(
    `SELECT a.plan, a.stripe_subscription_id AS sub, public.cvl_effective_plan(a.id) AS effective,
            (SELECT r.status FROM promo_redemptions r WHERE r.promo_id = $2 AND r.billing_account_id = a.id
               AND (r.status = 'redeemed' OR r.expires_at > $3::timestamptz)) AS mine,
            (SELECT count(*) FROM plan_overrides o WHERE o.billing_account_id = a.id AND o.source = 'promo')::text AS trials,
            (SELECT count(*) FROM plan_overrides o WHERE o.billing_account_id = a.id AND o.closed_at IS NULL)::text AS open,
            (SELECT count(*) FROM promo_redemptions r WHERE r.promo_id = $2 AND r.status = 'pending'
               AND r.expires_at <= $3::timestamptz)::text AS lapsed
       FROM billing_accounts a WHERE a.id = $1`,
    [input.billingAccountId, promo.id, now.toISOString()],
  );
  if (!acct) return { ok: false, reason: 'no_account' };
  if (acct.mine === 'redeemed') return { ok: false, reason: 'already_redeemed' };
  // A live reservation by this account counts as its own, not as someone else's
  // use; a lapsed one by anybody is about to be released by the redeemer.
  const usedByOthers = promo.redeemedCount - Number(acct.lapsed) - (acct.mine === 'pending' ? 1 : 0);
  if (promo.maxRedemptions !== null && usedByOthers >= promo.maxRedemptions) return { ok: false, reason: 'used_up' };
  if (acct.mine === 'pending' && input.via !== 'checkout') return { ok: false, reason: 'already_redeemed' };

  if (input.via === 'checkout' && promo.kind !== 'discount') return { ok: false, reason: 'not_a_discount' };
  if (promo.kind === 'plan_trial') {
    if (acct.sub !== null && acct.plan !== null && acct.plan !== 'free') return { ok: false, reason: 'paid_subscription' };
    if (Number(acct.trials) > 0) return { ok: false, reason: 'trial_used' };
    if (rank(acct.effective) >= rank(promo.trialPlan)) return { ok: false, reason: 'trial_not_higher' };
    if (Number(acct.open) > 0) return { ok: false, reason: 'plan_override_open' };
  }
  return { ok: true, promo, offer: offerOf(promo) };
}

/** Thrown inside a transaction to roll it back with a refusal. */
class Refused extends Error {
  constructor(readonly reason: PromoRefusal) {
    super(reason);
  }
}

async function guarded<T>(db: CreditStore, fn: (tx: CreditStore) => Promise<T>): Promise<T | { ok: false; reason: PromoRefusal }> {
  try {
    return await db.transaction(fn);
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.reason };
    throw error;
  }
}

/** Give back the count of every lapsed reservation of this code (rows deleted). */
async function releaseLapsed(tx: CreditStore, promoId: string, now: Date): Promise<void> {
  const gone = await tx.query<{ id: string }>(
    `DELETE FROM promo_redemptions WHERE promo_id = $1 AND status = 'pending' AND expires_at <= $2::timestamptz RETURNING id`,
    [promoId, now.toISOString()],
  );
  if (gone.length > 0) {
    await tx.exec('UPDATE promo_codes SET redeemed_count = redeemed_count - $2 WHERE id = $1', [promoId, gone.length]);
  }
}

/**
 * THE ATOMIC CONDITIONAL COUNT. One UPDATE: the row lock serialises racing
 * redeemers and the loser's re-checked WHERE finds the code used up.
 */
async function claimOne(tx: CreditStore, promoId: string, now: Date): Promise<void> {
  const won = await tx.query<{ id: string }>(
    `UPDATE promo_codes SET redeemed_count = redeemed_count + 1
      WHERE id = $1 AND active AND (expires_at IS NULL OR expires_at > $2::timestamptz)
        AND (max_redemptions IS NULL OR redeemed_count < max_redemptions)
      RETURNING id`,
    [promoId, now.toISOString()],
  );
  if (won.length === 0) throw new Refused('used_up');
}

export type RedeemResult =
  | {
      ok: true;
      redemptionId: string;
      offer: PromoOffer;
      /** The 'promo' ledger row posted (credits and plan_trial). */
      ledgerEntryId: string;
      /** plan_trial: when the trial ends. */
      trialEndsAt: string | null;
    }
  | { ok: false; reason: PromoRefusal };

/**
 * REDEEM a plan_trial code for a billing account (the ?promo link at sign-up and
 * the Billing room). A discount code is refused here: it applies at Checkout, once
 * paid plans are open. A credits code is retired (CVL-448 (a)): offer_ended.
 */
export async function redeemPromo(
  db: CreditStore,
  input: { code: unknown; billingAccountId: string; via: 'link' | 'billing'; actorUserId: string | null; now?: Date },
): Promise<RedeemResult> {
  const now = input.now ?? new Date();
  return guarded(db, async (tx) => {
    const check = await validatePromo(tx, { ...input, now });
    if (!check.ok) throw new Refused(check.reason);
    const { promo } = check;
    if (promo.kind === 'discount') throw new Refused('discount_at_checkout');
    await releaseLapsed(tx, promo.id, now);
    await claimOne(tx, promo.id, now);
    const [row] = await tx.query<{ id: string }>(
      `INSERT INTO promo_redemptions (promo_id, billing_account_id, status, via, actor_user_id, redeemed_at)
       VALUES ($1, $2, 'redeemed', $3, $4, $5::timestamptz)
       ON CONFLICT (promo_id, billing_account_id) DO NOTHING RETURNING id`,
      [promo.id, input.billingAccountId, input.via, input.actorUserId, now.toISOString()],
    );
    if (!row) throw new Refused('already_redeemed');

    // Only a plan trial reaches here: a credits code is refused by validatePromo (CVL-448 (a)).
    const trialEndsAt = new Date(now.getTime() + promo.trialDays! * 86_400_000);
    const posted = await grantWithin(tx, {
      billingAccountId: input.billingAccountId, credits: PLANS[promo.trialPlan!].creditsPerMonth, expiresAt: trialEndsAt,
      actorUserId: input.actorUserId, now, action: 'plan-trial',
      reason: `Promo code ${promo.code}`,
    });
    if (!posted.ok) throw new Refused('no_account');
    await tx.exec('UPDATE promo_redemptions SET ledger_entry_id = $2 WHERE id = $1', [row.id, posted.entry.id]);
    await tx.exec(
      `INSERT INTO plan_overrides (billing_account_id, plan, source, label, reason, actor_user_id,
                                   promo_redemption_id, ledger_entry_id, starts_at, ends_at)
       VALUES ($1, $2, 'promo', 'Plan trial', $3, $4, $5, $6, least($7::timestamptz, now()), $8::timestamptz)`,
      [input.billingAccountId, promo.trialPlan, `Promo code ${promo.code}`, input.actorUserId, row.id,
        posted.entry.id, now.toISOString(), trialEndsAt.toISOString()],
    );
    return {
      ok: true as const, redemptionId: row.id, offer: check.offer, ledgerEntryId: posted.entry.id,
      trialEndsAt: trialEndsAt.toISOString().replace(/\.\d{3}Z$/, 'Z'),
    };
  });
}

/* ------------------------------------------------------------------------- *
 * Checkout (R6 A): reserve → session → webhook confirms
 * ------------------------------------------------------------------------- */

export type ReserveResult =
  | { ok: true; redemptionId: string; promo: Promo; offer: PromoOffer; expiresAt: Date }
  | { ok: false; reason: PromoRefusal };

/** Reserve a discount for one Checkout session: counted now, released if it lapses. */
export async function reserveCheckoutDiscount(
  db: CreditStore,
  input: { code: unknown; billingAccountId: string; actorUserId: string | null; now?: Date },
): Promise<ReserveResult> {
  const now = input.now ?? new Date();
  const expiresAt = new Date(now.getTime() + RESERVATION_MINUTES * 60_000);
  return guarded(db, async (tx) => {
    const check = await validatePromo(tx, { ...input, via: 'checkout', now });
    if (!check.ok) throw new Refused(check.reason);
    const { promo } = check;
    await releaseLapsed(tx, promo.id, now);
    // This account's own live reservation (a second press) is renewed, not re-counted.
    const renewed = await tx.query<{ id: string }>(
      `UPDATE promo_redemptions SET expires_at = $3::timestamptz, stripe_session_id = NULL, actor_user_id = $4
        WHERE promo_id = $1 AND billing_account_id = $2 AND status = 'pending' RETURNING id`,
      [promo.id, input.billingAccountId, expiresAt.toISOString(), input.actorUserId],
    );
    if (renewed[0]) return { ok: true as const, redemptionId: renewed[0].id, promo, offer: check.offer, expiresAt };
    await claimOne(tx, promo.id, now);
    const [row] = await tx.query<{ id: string }>(
      `INSERT INTO promo_redemptions (promo_id, billing_account_id, status, via, actor_user_id, expires_at)
       VALUES ($1, $2, 'pending', 'checkout', $3, $4::timestamptz)
       ON CONFLICT (promo_id, billing_account_id) DO NOTHING RETURNING id`,
      [promo.id, input.billingAccountId, input.actorUserId, expiresAt.toISOString()],
    );
    if (!row) throw new Refused('already_redeemed');
    return { ok: true as const, redemptionId: row.id, promo, offer: check.offer, expiresAt };
  });
}

/** Stripe refused the session: give the reservation back now. */
export async function releaseReservation(db: CreditStore, redemptionId: string): Promise<void> {
  await db.transaction(async (tx) => {
    const gone = await tx.query<{ promo_id: string }>(
      `DELETE FROM promo_redemptions WHERE id = $1 AND status = 'pending' RETURNING promo_id::text`,
      [redemptionId],
    );
    if (gone[0]) await tx.exec('UPDATE promo_codes SET redeemed_count = redeemed_count - 1 WHERE id = $1', [gone[0].promo_id]);
  });
}

export async function attachCheckoutSession(db: MemberStore & { exec: CreditStore['exec'] }, redemptionId: string, sessionId: string): Promise<void> {
  await db.exec('UPDATE promo_redemptions SET stripe_session_id = $2 WHERE id = $1', [redemptionId, sessionId]);
}

/** The one Stripe coupon of a discount code, recorded the first time it is made. */
export async function recordStripeCoupon(db: { exec: CreditStore['exec'] }, promoId: string, couponId: string): Promise<void> {
  await db.exec('UPDATE promo_codes SET stripe_coupon_id = $2 WHERE id = $1 AND stripe_coupon_id IS NULL', [promoId, couponId]);
}

/** The deterministic Stripe coupon id for a promo (create is then idempotent). */
export const stripeCouponIdFor = (promoId: string): string => `cvl_promo_${promoId}`;

export interface ReservedDiscount {
  redemptionId: string;
  promoId: string;
  billingAccountId: string;
  status: 'pending' | 'redeemed';
  percentOff: number;
  stripeCouponId: string | null;
}

/** What the webhook re-derives a discounted session against: OUR record, not the session's word. */
export async function reservedDiscount(db: MemberStore, redemptionId: string): Promise<ReservedDiscount | null> {
  const [r] = await db.query<{ id: string; promo_id: string; acct: string; status: 'pending' | 'redeemed'; pct: number | null; coupon: string | null }>(
    `SELECT r.id::text, r.promo_id::text, r.billing_account_id::text AS acct, r.status, p.percent_off AS pct, p.stripe_coupon_id AS coupon
       FROM promo_redemptions r JOIN promo_codes p ON p.id = r.promo_id
      WHERE r.id = $1 AND p.kind = 'discount'`,
    [redemptionId],
  );
  if (!r || r.pct === null) return null;
  return { redemptionId: r.id, promoId: r.promo_id, billingAccountId: r.acct, status: r.status, percentOff: r.pct, stripeCouponId: r.coupon };
}

/** The discount Stripe takes off `cents` at `percentOff`, rounded to the cent. */
export const discountCents = (cents: number, percentOff: number): number => Math.round((cents * percentOff) / 100);

/** Inside the webhook's transaction: the reservation becomes a redemption. Idempotent. */
export async function confirmCheckoutRedemption(
  tx: Pick<CreditStore, 'exec'>,
  input: { redemptionId: string; sessionId: string | null; now: Date },
): Promise<void> {
  await tx.exec(
    `UPDATE promo_redemptions SET status = 'redeemed', redeemed_at = $3::timestamptz, expires_at = NULL,
            stripe_session_id = coalesce($2, stripe_session_id)
      WHERE id = $1 AND status = 'pending'`,
    [input.redemptionId, input.sessionId, input.now.toISOString()],
  );
}

/* ------------------------------------------------------------------------- *
 * The customer's Promotions list
 * ------------------------------------------------------------------------- */

export interface AccountPromotion {
  code: string;
  kind: PromoKind;
  status: 'pending' | 'redeemed';
  redeemedAt: string | null;
  credits: number | null;
  trialPlan: PlanId | null;
  trialEndsAt: string | null;
  percentOff: number | null;
  expiresAt: string | null;
}

export async function accountPromotions(db: MemberStore, billingAccountId: string): Promise<AccountPromotion[]> {
  const rows = await db.query<{
    code: string; kind: PromoKind; status: 'pending' | 'redeemed'; redeemed_at: string | null; credits: string | null;
    trial_plan: string | null; trial_ends: string | null; percent_off: number | null; expires_at: string | null;
  }>(
    `SELECT p.code, p.kind, r.status, ${TS('r.redeemed_at')} AS redeemed_at, p.credits::text AS credits, p.trial_plan,
            ${TS('o.ends_at')} AS trial_ends, p.percent_off, ${TS('p.expires_at')} AS expires_at
       FROM promo_redemptions r JOIN promo_codes p ON p.id = r.promo_id
       LEFT JOIN plan_overrides o ON o.promo_redemption_id = r.id
      WHERE r.billing_account_id = $1
      ORDER BY coalesce(r.redeemed_at, r.created_at) DESC LIMIT 50`,
    [billingAccountId],
  );
  return rows.map((r) => ({
    code: r.code, kind: r.kind, status: r.status, redeemedAt: r.redeemed_at,
    credits: r.kind === 'plan_trial' && isPlanId(r.trial_plan) ? PLANS[r.trial_plan].creditsPerMonth : r.credits === null ? null : Number(r.credits),
    trialPlan: isPlanId(r.trial_plan) ? r.trial_plan : null, trialEndsAt: r.trial_ends,
    percentOff: r.percent_off, expiresAt: r.expires_at,
  }));
}

/** The billing account a workspace draws from, or null. */
export async function accountOfWorkspace(db: MemberStore, workspaceId: string): Promise<string | null> {
  const [r] = await db.query<{ a: string | null }>('SELECT billing_account_id::text AS a FROM workspaces WHERE id = $1', [workspaceId]);
  return r?.a ?? null;
}

/** Code attempts per person per UTC hour, at the customer doors (decisions §3: DB-backed rate limit). */
export const PROMO_ATTEMPTS_PER_HOUR = 20;

/** Count one attempt; true when this bucket is over the hour's limit. */
export async function promoAttemptOver(db: MemberStore, bucket: string, limit = PROMO_ATTEMPTS_PER_HOUR): Promise<boolean> {
  const [r] = await db.query<{ hits: number }>(
    `INSERT INTO promo_attempts (bucket, window_start, hits) VALUES ($1, date_trunc('hour', now()), 1)
     ON CONFLICT (bucket, window_start) DO UPDATE SET hits = promo_attempts.hits + 1 RETURNING hits`,
    [bucket.slice(0, 200)],
  );
  return Number(r?.hits ?? Number.POSITIVE_INFINITY) > limit;
}
