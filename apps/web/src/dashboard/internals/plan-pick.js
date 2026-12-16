// THE PLAN PICKED ON /pricing, CARRIED THROUGH SIGN-UP (owner ruling Q35, 2026-10-14).
//
// A paid CTA on /pricing links /start?plan=&interval=&visits= (or, signed in,
// /app/#/billing?plan=…). /start keeps the pick in this browser under
// `cvl_plan_pick`, the way it keeps the free scan's `cvl_scan_id`, so it
// survives either door: the email sign-up and its confirmation link, or
// Google/GitHub out and back to this origin. The first Home load after sign-in
// takes it (useSetupRedirect.js) and opens #/billing with it; BillingTiers
// opens the change summary on that plan. Nothing is charged: Checkout is still
// the summary's own press.
//
// Only what is sold is read: Pro or Scale, month or year, a Scale step the
// published ladder has. Anything else is dropped without a word. The page
// reached is always #/billing on this origin, so the pick can never redirect.
//
// Pure apart from the storage handed in; pinned by tests/pricing-plan-carry.test.ts. How the plan
// picker opens on a pick (`openingPick`) is plans-logic.js's: this file is in the dashboard's first
// load (useSetupRedirect), and that one is not (CVL-693, scripts/ci/bundle-budget.mjs).

import { PLANS as ENTITLEMENTS, PLAN_INTERVALS, SOLD_PLAN_IDS } from '../../../../../packages/db/src/plans';

export const PLAN_PICK_KEY = 'cvl_plan_pick';

// The paid plans sold, and the two intervals, read from plans.ts.
const PLANS = SOLD_PLAN_IDS.filter((id) => ENTITLEMENTS[id].priceUsdMonthly > 0);
const INTERVALS = PLAN_INTERVALS;
const STEP_RE = /^[1-9]\d{0,8}$/;

/** The checked pick from a query: { plan, interval?, visits? } or null. */
export function planPickFromSearch(search) {
  let q;
  try {
    q = new URLSearchParams(search ?? '');
  } catch {
    return null;
  }
  const plan = q.get('plan');
  if (!PLANS.includes(plan)) return null;
  const pick = { plan };
  const interval = q.get('interval');
  if (INTERVALS.includes(interval)) pick.interval = interval;
  const visits = q.get('visits');
  if (plan === 'scale' && STEP_RE.test(visits ?? '')) pick.visits = visits;
  return pick;
}

/** The pick a `#/billing?…` route carries. */
export function planPickFromHash(hash) {
  const i = (hash ?? '').indexOf('?');
  return i < 0 ? null : planPickFromSearch(hash.slice(i));
}

/**
 * On Home only (the page sign-in lands on), the kept pick, spent as it is read.
 * Never throws: a private window's storage can.
 */
export function takeHomePick(page, store) {
  if (page !== 'home' || !store) return null;
  try {
    const raw = store.getItem(PLAN_PICK_KEY);
    if (raw === null) return null;
    store.removeItem(PLAN_PICK_KEY);
    return planPickFromSearch(`?${raw}`);
  } catch {
    return null;
  }
}
