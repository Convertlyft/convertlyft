// PROMO CODES AND PLAN TRIALS, the customer's half (admin A3; decisions §6.2,
// §10 UX references). Pure: no fetch, no JSX, pinned by
// apps/web/tests/promo-logic.test.ts.
//
// EVERY FIGURE COMES FROM THE SERVER'S ANSWER (the trial's tier and days, a
// discount's percentage and the totals Checkout pre-validation returns). This
// file only says them in words. CVL-448 (a): credit codes are retired and credits
// are a hidden cost meter, so a 'credits' offer or redemption is never put in
// credit words: no offer line, a plain "Code applied." and a plain list row.

/** Billing's refusal for a Shopify-billed site; defined here, where the sign-in page reads it, and re-exported
 *  by billing-logic.js, so /app's first download does not carry the Billing room's logic (CVL-693). */
export const BILLED_BY_SHOPIFY = 'This site’s plan is billed through Shopify. Change it in the Convertlyft app in your Shopify admin.';

/** A tier id in words ('growth' → 'Growth'). No tier list here: ids come from the server. */
export const tierName = (key) => (key ? `${key.charAt(0).toUpperCase()}${key.slice(1)}` : '');

const DAY_MS = 86_400_000;

/** `Dec 31, 2026` (UTC — the server stamps UTC). */
export function fmtDate(iso) {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** Whole days left until `endsAt`, rounded up; 0 once it has passed. */
export function daysLeft(endsAt, now = Date.now()) {
  const end = Date.parse(endsAt ?? '');
  if (Number.isNaN(end)) return null;
  return Math.max(0, Math.ceil((end - now) / DAY_MS));
}

/** Apply is disabled until something is typed (Uber). */
export const canApply = (code, busy = false) => !busy && String(code ?? '').trim().length > 0;

/** The inline line under the field for a refusal, by the server's word (Uber: "Promotion has expired"). */
const REFUSALS = {
  billed_by_shopify: BILLED_BY_SHOPIFY,
  bad_code: 'That does not look like a promotion code.',
  not_found: 'We do not know that code. Check it and try again.',
  inactive: 'This promotion is no longer active.',
  expired: 'Promotion has expired.',
  used_up: 'This promotion has been fully used.',
  already_redeemed: 'This account has already used this code.',
  vanity_not_by_link: 'Type this code in Billing, under Redeem code.',
  discount_at_checkout: 'This code takes money off a paid plan. It applies at checkout.',
  not_a_discount: 'This code is not a discount. Redeem it in Billing instead.',
  paid_subscription: 'Plan trials are for accounts without a paid subscription.',
  trial_not_higher: 'Your plan already includes everything this trial offers.',
  trial_used: 'This account has already had a plan trial.',
  plan_override_open: 'This account already has a plan from Convertlyft, so a trial cannot start.',
  no_account: 'This site has no billing account yet.',
  rate_limited: 'Too many tries. Wait an hour and try again.',
  promo_plans_only: 'A discount code applies to a plan only.',
  // CVL-448 (a): a retired credit code answers that its offer has ended; nothing is granted.
  offer_ended: 'This offer has ended.',
};
export function refusalLine(error) {
  return REFUSALS[error] ?? 'The code was not applied. Nothing was changed.';
}

/** What a valid code gives, from the server's offer. */
export function offerLine(o) {
  if (!o || o.kind === 'credits') return null;
  const until = o.expires_at ? ` Code valid until ${fmtDate(o.expires_at)}.` : '';
  if (o.kind === 'plan_trial') {
    return `${tierName(o.trial_plan)} for ${o.trial_days} ${o.trial_days === 1 ? 'day' : 'days'}.${until}`;
  }
  const how = o.duration === 'forever' ? 'every month' : o.duration === 'repeating' ? `for ${o.duration_months} months` : 'on the first payment';
  return `${o.percent_off}% off a paid plan ${how}.${until}`;
}

/** The success banner after Apply. */
export function appliedLine(o, trialEndsAt) {
  if (o?.kind === 'plan_trial') return `Your ${tierName(o.trial_plan)} trial has started. It ends ${fmtDate(trialEndsAt)}.`;
  return 'Code applied.';
}

/** One row of the Promotions list. */
export function promotionLine(p, now = Date.now()) {
  if (p.kind === 'credits') return 'Promotion';
  if (p.kind === 'plan_trial') {
    const left = daysLeft(p.trial_ends_at, now);
    const tail = left === null ? '' : left > 0 ? ` · ${left} ${left === 1 ? 'day' : 'days'} left` : ' · ended';
    return `${tierName(p.trial_plan)} trial${tail}`;
  }
  return `${p.percent_off}% off${p.status === 'pending' ? ' · waiting for checkout' : ''}`;
}

/**
 * The plan chip (Loom "N days left") and the app-wide bar (Dropbox) for an
 * override, or null. Label and colour travel together: an override is
 * information (nothing is wrong), so it is never amber or red.
 */
export function overrideChip(o, now = Date.now()) {
  if (!o) return null;
  if (o.source === 'promo') {
    const left = daysLeft(o.ends_at, now);
    if (left === null) return null;
    const when = left === 0 ? 'ends today' : `${left} ${left === 1 ? 'day' : 'days'} left`;
    // CVL-388 S36a: the chip names the plan ("Pro trial · 14 days left").
    return {
      label: `${tierName(o.plan)} trial · ${when}`,
      severity: 'info',
      bar: `${tierName(o.plan)} trial: ${when}. It ends ${fmtDate(o.ends_at)}.`,
    };
  }
  if (o.source === 'admin') {
    return { label: 'Complimentary', severity: 'info', bar: null };
  }
  return { label: o.label ?? 'Test checkout', severity: 'info', bar: null };
}

/** The sign-up banner while a `?promo=` code waits for the account. */
export const signupBannerLine = (code) => `Code ${code} will be applied when your account is ready.`;

/** The code a `?promo=` link carries, upper-cased, or null when it is not code-shaped. */
export function promoFromSearch(search) {
  let v = null;
  try {
    v = new URLSearchParams(search ?? '').get('promo');
  } catch {
    v = null;
  }
  const code = String(v ?? '').trim().toUpperCase();
  return /^[A-Z0-9][A-Z0-9-]{2,38}[A-Z0-9]$/.test(code) ? code : null;
}

/** The callback's one-word outcome (`?promo_status=`), or null. */
export function promoStatusFromSearch(search) {
  try {
    const v = new URLSearchParams(search ?? '').get('promo_status');
    return v && /^[a-z_]{2,40}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * The toast after sign-up with a code. Applied: the
 * newest redemption, as the server lists it. Anything else: why not, and that
 * the account itself is fine.
 */
export function signupToast(status, promotions) {
  if (!status) return null;
  if (status === 'applied') {
    const p = promotions?.[0];
    if (!p) return { severity: 'win', text: 'Your code was applied.' };
    if (p.kind === 'plan_trial') return { severity: 'win', text: `Your ${tierName(p.trial_plan)} trial has started. It ends ${fmtDate(p.trial_ends_at)}.` };
    return { severity: 'win', text: 'Your code was applied.' };
  }
  if (status === 'failed' || status === 'unavailable') {
    return { severity: 'warn', text: 'Your account is ready, but the code could not be applied just now. Redeem it in Billing.' };
  }
  return { severity: 'warn', text: `Your account is ready. The code was not applied: ${refusalLine(status)}` };
}

/** `$49` from cents. */
export const dollars = (cents) => `$${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 })}`;

/** The applied-discount line at checkout (Hotjar): "20% discount applied: $49 → $39.20". */
export function discountAppliedLine(o, total) {
  if (!o || o.kind !== 'discount') return null;
  const base = `${o.percent_off}% discount applied`;
  return total ? `${base}: ${dollars(total.price_cents)} → ${dollars(total.total_cents)}` : `${base}.`;
}
