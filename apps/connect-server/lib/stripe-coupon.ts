import type { StripeEnv } from './stripe-env.ts';
import { stripeCall } from './stripe-client.ts';

/* ------------------------------------------------------------------------- *
 * The one Stripe coupon behind a discount promo (0255, R6 A)
 * ------------------------------------------------------------------------- */

export interface CouponRequest {
  /** Deterministic (`cvl_promo_<uuid>`), so a second create is the same coupon. */
  readonly id: string;
  readonly percentOff: number;
  readonly duration: 'once' | 'repeating' | 'forever';
  readonly durationMonths: number | null;
  /** What the buyer sees on Stripe's page: the code. */
  readonly name: string;
}

/** Create the coupon, or accept that it already exists. */
export async function ensureStripeCoupon(
  stripe: StripeEnv,
  req: CouponRequest,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: true; id: string } | { ok: false; reason: 'stripe_refused'; detail: string }> {
  const pairs: Array<readonly [string, string]> = [
    ['id', req.id],
    ['percent_off', String(req.percentOff)],
    ['duration', req.duration],
    ['name', req.name],
  ];
  if (req.duration === 'repeating' && req.durationMonths !== null) pairs.push(['duration_in_months', String(req.durationMonths)]);
  const made = await stripeCall(stripe, '/coupons', { method: 'POST', pairs }, fetchImpl);
  if (made.ok) return { ok: true, id: req.id };
  if (/already exists/i.test(made.detail)) return { ok: true, id: req.id };
  return made;
}
