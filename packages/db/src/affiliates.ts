/**
 * CVL-585 (owner grill 2026-10-29, Q2–Q13; the affiliate wayfinder's "Decisions so far"): the affiliate program's
 * terms, written once. /affiliates (Home Page/site/affiliates.html) states each of them, and
 * apps/web/tests/site-affiliates-page.test.ts holds every figure on the page to these, so a typed figure fails.
 * Nothing here is charged or paid by our code: the program runs in the tool the owner picks (CVL-586).
 */
export const AFFILIATE_TERMS = {
  /** Of every payment a customer makes in the period (Q2, Q4). No cap (Q3), no customer discount (Q5). */
  commissionPercent: 30,
  /** From the customer's first payment (Q2). */
  commissionMonths: 12,
  /** The last click before sign-up wins, within this many days (Q7, owner Q64). OpenPartner's attributionWindowDays (CVL-586). */
  clickWindowDays: 30,
  /** Each commission waits this long after its payment (Q9). */
  holdDays: 30,
  /** Paid monthly on this day (Q9). */
  paydayOfMonth: 15,
  /** Smaller balances roll over (Q9). */
  minimumPayoutUsd: 20,
  /** The rules affiliates agree to (Q13). */
  rules: 8,
  /** We answer an application within this many hours (owner Q105, 2026-11-03, typed "24 hours"). */
  replyHours: 24,
  /** How commissions are paid (owner Q4: a PayPal batch file; 9 Nov "Name PayPal on the page", CVL-586). */
  payoutMethod: 'PayPal',
  /** In what (owner, 9 Nov, CVL-586). */
  payoutCurrency: 'US dollars',
} as const;

/** Where to write with a question about the program (the page names it; it is no longer the way to apply). */
export const AFFILIATES_JOIN_EMAIL = 'support@convertlyft.example';
/**
 * Every Apply link on /affiliates (scripts/affiliates-page.mjs renders them): the join page of our self-hosted partner
 * portal (/join; /partner-signup is its API). CVL-586, owner Q19: sign-up open, the owner reviews each application.
 */
export const AFFILIATES_JOIN = 'https://partners.convertlyft.example/join';
