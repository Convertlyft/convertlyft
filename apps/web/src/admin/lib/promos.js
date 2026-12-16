// Tab 10, Promo codes, and the account's plan panel — the pure half (admin
// module A3; decisions §1.2, §6.2, §6.3, §10 "Promo admin": Stripe's coupon
// form, Shopify's "Generate code", a live summary card, "Copy shareable link",
// a status / used / expires list). Every figure on screen is the server's or
// the admin's own typing; nothing here invents one.

const n = (v) => Number(v).toLocaleString('en-US');
/**
 * A tier id in words. No list of tiers lives here: the pickers' options come
 * from the server (`tiers`, read from plans.ts), and an id reads as its own
 * name ('growth' → 'Growth'), so a new tier needs no change in this file.
 */
export const tierLabel = (k) => (k ? `${k.charAt(0).toUpperCase()}${k.slice(1)}` : 'not set');

/** Where a `?promo=` link sends a person: the app's sign-up, with the code parked. */
export const APP_ORIGIN = 'https://convertlyft.example';
export function shareableLink(code, origin = APP_ORIGIN) {
  return `${origin}/app/?promo=${encodeURIComponent(code)}#/signup`;
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
/** Shopify's "Generate code": 4 groups of 4 from 32 letters (the server's shape, 80 bits). */
export function generateCode(random = (k) => globalThis.crypto.getRandomValues(new Uint8Array(k))) {
  const b = random(16);
  let out = '';
  for (let i = 0; i < 16; i += 1) {
    if (i > 0 && i % 4 === 0) out += '-';
    out += ALPHABET[b[i] & 31];
  }
  return out;
}
export const GENERATED_RE = /^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/;
export const isVanity = (code) => Boolean(code) && !GENERATED_RE.test(String(code).trim().toUpperCase());

export const EMPTY_FORM = {
  kind: 'credits', code: '', credits: '', trialPlan: '', trialDays: '', percentOff: '', duration: 'once',
  durationMonths: '', maxRedemptions: '', expiresOn: '', note: '',
};

const blankToNull = (v) => (String(v ?? '').trim() === '' ? null : String(v).trim());

/** The body for POST /api/admin/promos { op: 'create' }. */
export function promoRequestBody(form, confirm) {
  const body = {
    op: 'create', confirm: confirm === true, kind: form.kind, code: blankToNull(form.code),
    max_redemptions: blankToNull(form.maxRedemptions), expires_on: blankToNull(form.expiresOn), note: blankToNull(form.note),
  };
  if (form.kind === 'credits') body.credits = blankToNull(form.credits);
  if (form.kind === 'plan_trial') {
    body.trial_plan = form.trialPlan;
    body.trial_days = blankToNull(form.trialDays);
  }
  if (form.kind === 'discount') {
    body.percent_off = blankToNull(form.percentOff);
    body.duration = form.duration;
    if (form.duration === 'repeating') body.duration_months = blankToNull(form.durationMonths);
  }
  return body;
}

/** The live summary card: what the code will do, in the admin's own figures. */
export function summaryLines(form) {
  const lines = [];
  if (form.kind === 'credits') lines.push(form.credits ? `Adds ${n(form.credits)} credits to the account that redeems it.` : 'Adds credits (enter how many).');
  if (form.kind === 'plan_trial') {
    lines.push(form.trialDays && form.trialPlan
      ? `${tierLabel(form.trialPlan)} for ${n(form.trialDays)} days, with that tier's monthly credits; unspent trial credits are clawed back when it ends.`
      : 'Plan trial (choose the tier and how many days).');
    lines.push('Only for accounts below that tier, with no paid subscription and no trial before.');
  }
  if (form.kind === 'discount') {
    const how = form.duration === 'forever' ? 'every month' : form.duration === 'repeating' ? `for ${form.durationMonths || '…'} months` : 'on the first payment';
    lines.push(form.percentOff ? `${form.percentOff}% off a paid plan ${how}, at checkout.` : `Percent off a paid plan ${how} (enter the percentage).`);
    lines.push('Usable once paid plans open. Creating it needs your authenticator.');
  }
  lines.push(form.maxRedemptions ? `Up to ${n(form.maxRedemptions)} accounts, once each.` : 'Any number of accounts, once each.');
  lines.push(form.expiresOn ? `Expires ${form.expiresOn} (00:00 UTC).` : 'No expiry.');
  lines.push(!form.code ? 'Code: generated (shareable as a link).' : isVanity(form.code) ? 'Vanity code: redeemable only in Billing, never through a link.' : 'Generated-style code: shareable as a link.');
  return lines;
}

/** The list's status chip. Label and colour travel together. */
export function statusChip(status) {
  return {
    active: { label: 'Active', color: 'success' },
    expired: { label: 'Expired', color: 'default' },
    used_up: { label: 'Used up', color: 'default' },
    inactive: { label: 'Inactive', color: 'default' },
  }[status] ?? { label: status, color: 'default' };
}

/** "Used" column: 3 / 10, or 3 / no limit. */
export const usedLine = (p) => `${n(p.redeemedCount)} / ${p.maxRedemptions === null ? 'no limit' : n(p.maxRedemptions)}`;

/** What a code gives, for the list. */
export function valueLine(p) {
  if (p.kind === 'credits') return `${n(p.credits)} credits`;
  if (p.kind === 'plan_trial') return `${tierLabel(p.trialPlan)} trial, ${n(p.trialDays)} days`;
  const how = p.duration === 'forever' ? 'forever' : p.duration === 'repeating' ? `${p.durationMonths} months` : 'once';
  return `${p.percentOff}% off, ${how}`;
}

const ERRORS = {
  confirm_required: 'Tick the box to confirm.',
  bad_kind: 'Choose what the code gives.',
  bad_code: 'A code is 4 to 40 letters, digits or dashes.',
  credit_promos_retired: 'Credit codes are retired. Choose a plan trial or a discount.',
  bad_max: 'Max redemptions must be a whole number above zero.',
  bad_expiry: 'The expiry must be a date (YYYY-MM-DD).',
  expiry_in_past: 'The expiry must be in the future.',
  bad_credits: 'Credits must be a whole number above zero.',
  bad_trial_plan: 'Choose a paid tier for the trial.',
  bad_trial_days: 'Trial days must be a whole number from 1 to 366.',
  bad_percent: 'Percent off must be a whole number from 1 to 100.',
  bad_duration: 'Choose once, repeating or forever.',
  bad_duration_months: 'Months must be a whole number from 1 to 36.',
  code_taken: 'That code already exists.',
  not_active: 'That code is already inactive.',
  step_up_required: 'Confirm with your authenticator first.',
  nonce_used_or_expired: 'That request has expired or was already used. Create it again.',
  // plans
  reason_required: 'A reason is required (up to 500 characters).',
  bad_plan: 'Choose a paid tier.',
  bad_end: 'The end date must be a future date (YYYY-MM-DD).',
  not_above_paid_tier: 'A comp must be above the tier they pay for. The higher of the two always applies.',
  no_open_override: 'There is no override to end.',
  unknown_account: 'That billing account does not exist.',
  paid_plans_not_open: 'Paid plans are not open (PAID_PLANS_OPEN is false), so there is nothing to change on Stripe.',
  no_subscription: 'This account has no Stripe subscription to change.',
  same_plan: 'That is already their plan and interval.',
  downgrade_not_supported: 'A downgrade on Stripe is not built.',
  stripe_refused: 'Stripe refused the change. Nothing was changed.',
  payment_not_configured: 'Stripe is not configured on this deployment.',
  no_hold: 'There is no held plan change on this account.',
  change_in_flight: 'A plan change is running on this account right now. Try again in 5 minutes.',
  hold_changed: 'The held plan change was settled or replaced since the preview. Nothing was cleared. Load the account again.',
};
export function promoErrorText(code) {
  return ERRORS[code] ?? 'Nothing was changed.';
}

/** Why "Change paid plan" is disabled, or null when it can run. */
export const paidChangeReason = (state) => (state?.paidChange?.enabled ? null : promoErrorText(state?.paidChange?.reason));

/** The override line in the plan panel. */
export function overrideLine(o) {
  if (!o) return 'No override.';
  const who = o.source === 'promo' ? 'Plan trial' : o.source === 'sandbox' ? (o.label ?? 'Sandbox test checkout') : 'Comp';
  return `${who}: ${tierLabel(o.plan)}${o.endsAt ? ` until ${o.endsAt.slice(0, 10)} (UTC)` : ', until ended'}.`;
}

/** What a held plan change asked for (billing_accounts.plan_change_to, 0447), in words. */
export function holdAskedLine(to) {
  if (to === 'downgrade') return 'a downgrade at the end of the billing period';
  if (to === 'keep') return 'keep the current plan (cancel a downgrade)';
  if (to === 'admin-move') return 'a price change from the price book';
  const [plan, interval, visits] = String(to ?? '').split('/');
  if (!plan) return 'not recorded';
  const billed = interval === 'year' ? 'yearly' : interval === 'month' ? 'monthly' : null;
  const v = Number(visits);
  return [tierLabel(plan), billed, Number.isFinite(v) && v > 0 ? `${n(v)} visits` : null].filter(Boolean).join(', ');
}

/** The held plan change in the plan panel: what was asked and since when. */
/** CVL-448 #1472 review: what a clear leaves for a human (the automatic Stripe check would have settled it). */
export function leftOverLine(l) {
  const parts = [
    ...(l?.unconfirmedMoves ?? []).map((m) => `a price-book move to ${tierLabel(m.plan)}${m.visits ? ` (${n(m.visits)} visits)` : ''} still pending as unconfirmed`),
    ...(l?.pendingDowngrade ? [`the owner's scheduled downgrade to ${tierLabel(l.pendingDowngrade.plan)}`] : []),
  ];
  return parts.length ? `On this account, check by hand: ${parts.join('; ')}.` : 'Nothing else on this account is left pending.';
}

export const holdLine = (h) => `A plan change Stripe never confirmed is held. Asked for: ${holdAskedLine(h.to)}. Held since ${h.heldSince.replace('T', ' ').replace('Z', '')} UTC.`;

/** One sentence for a comp / end preview, from the server's before/after. */
export function overridePreviewLine(preview) {
  if (!preview?.ok) return null;
  if (preview.hold) return `Clears the held plan change (asked for: ${holdAskedLine(preview.hold.to)}). Nothing is sent to Stripe. ${leftOverLine(preview.leftOver)}`;
  if (preview.from) return `Stripe: ${tierLabel(preview.from.plan)} → ${tierLabel(preview.to.plan)} (${preview.to.interval}ly), charged by Stripe now.`;
  const claw = preview.clawedBack > 0 ? ` Ends a trial: ${n(preview.clawedBack)} unspent trial credits are clawed back.` : '';
  return `Effective plan ${tierLabel(preview.before.effectivePlan)} → ${tierLabel(preview.after.effectivePlan)}.${claw}`;
}
