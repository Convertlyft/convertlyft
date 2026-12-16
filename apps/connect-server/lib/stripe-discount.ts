import { discountCents } from '../../../packages/db/src/promo.ts';

/**
 * AMOUNT MINUS DISCOUNT (admin A3, R6 A) — the webhook's check for a session
 * that carries one of our promo reservations. Before 0255 any discount made the
 * exact-amount check fail, so a discounted purchase was acknowledged and
 * granted nothing.
 *
 * The price is re-derived from plans.ts as before (`expected`); the discount is
 * re-derived from OUR promo record (`percentOff`), never from the session; and
 * Stripe's subtotal, discount and total must all agree with both. The coupon on
 * the session must be the one we attached. Returns why it is refused, or null.
 */
export function discountedTotalRefusal(
  object: Record<string, unknown>,
  expected: number,
  discount: { readonly percentOff: number; readonly couponId: string | null },
): string | null {
  const off = discountCents(expected, discount.percentOff);
  const total = object.amount_total;
  const subtotal = object.amount_subtotal;
  const taken = (object.total_details as { amount_discount?: unknown } | undefined)?.amount_discount;
  if (subtotal !== expected || taken !== off || total !== expected - off) {
    // The figures, never the session object: a session carries an address.
    return `amount_total ${String(total)} (subtotal ${String(subtotal)}, discount ${String(taken)}) is not the ${expected} we priced less ${off} off`;
  }
  const first = (object.discounts as Array<{ coupon?: unknown }> | undefined)?.[0]?.coupon;
  const coupon = typeof first === 'string' ? first : (first as { id?: unknown } | undefined)?.id;
  if (discount.couponId !== null && coupon !== discount.couponId) {
    return 'the discount on the session is not the one we reserved';
  }
  return null;
}
