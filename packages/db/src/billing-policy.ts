/**
 * BILLING POLICY CONSTANTS (pricing spec step 5), in one leaf file with no
 * imports so the connect service, the sweep and the payload read one copy.
 */

/** Spec §5.7: a failed payment gets a seven-day grace with a banner; past it the plan ends. */
export const PAYMENT_GRACE_DAYS = 7;

/** When the grace runs out, as ISO, for a failure stamped at `failedAt`; null when nothing failed. */
export function graceUntil(failedAt: string | Date | null): string | null {
  if (failedAt === null) return null;
  return new Date(new Date(failedAt).getTime() + PAYMENT_GRACE_DAYS * 86_400_000).toISOString();
}
