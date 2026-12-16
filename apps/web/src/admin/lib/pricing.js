// Tab 11, Pricing — the pure half (admin module A4; decisions §6.1, Q6, Q7,
// R7–R9, R15, D). Every figure on screen is the server's (price books read
// from the database, retention read from partman, the switches read from
// code) or the admin's own typing; nothing here invents one.

const n = (v) => Number(v).toLocaleString('en-US');

/** Whole dollars without cents, otherwise two places: $39, $12.50. */
export function usd(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const x = Number(v);
  return `$${x.toLocaleString('en-US', { minimumFractionDigits: x % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

export const cents = (c) => (c === null || c === undefined ? null : usd(c / 100));

/** What "enforced" and "display" mean, said once. */
export const MODE_TEXT = {
  enforced: 'Enforced: checkout, the webhook or the metering trigger read this from the account’s pinned version.',
  display: 'Display only: shown in the book; the product still reads plans.ts for it.',
};

/** The figures of a version's rows, in column order, with their field key. */
export const ROW_FIELDS = [
  ['price_usd_monthly', 'Monthly $'],
  ['price_usd_yearly', 'Yearly $'],
  ['credits_per_month', 'Credits'],
  ['visits_per_month', 'Visits'],
  ['pages_per_month', 'Pages'],
  ['event_retention_months', 'Events kept (months)'],
];

export const planName = (k) => (k ? `${k.charAt(0).toUpperCase()}${k.slice(1)}` : 'no plan');
export const rowKey = (r) => `${r.plan}:${r.step_visits}`;
export const rowName = (r) => (r.step_visits > 0 ? `${planName(r.plan)} · ${n(r.step_visits)} visits` : planName(r.plan));

/** Events kept, as the database says, or why it cannot say. */
export function retentionLine(kept) {
  if (!kept || kept.months === null) return 'Events kept: cannot be read (no partman configuration). A publish is refused until it can.';
  return `Events kept: ${n(kept.months)} months (partman retention for events_v2).`;
}

export function noticeLine(days) {
  return days === null || days === undefined
    ? 'Notice period: not set. A publish that moves existing accounts is refused until it is.'
    : `Notice period: ${n(days)} days. A move applies at each account’s first renewal after it ends.`;
}

/** The switches the tab shows and never sets. */
export function switchLines(state) {
  const s = state?.stripe ?? {};
  return [
    state?.paid_plans_open ? 'Paid plans: open (PAID_PLANS_OPEN = true).' : 'Paid plans: not open (PAID_PLANS_OPEN = false). The Billing room shows no tier prices.',
    s.mode === 'live_key_refused'
      ? 'Stripe: a live key is set and refused — this build is sandbox only.'
      : s.mode === 'test_key_in_production'
      ? 'Stripe: production holds a TEST key while paid plans are open — payments are off until the live key is set.'
      : s.mode === 'live'
      ? `Stripe: live key set, webhook secret ${s.webhook_secret ? 'set' : 'not set'}.`
      : `Stripe: sandbox only (live keys refused by code). Test key ${s.test_key ? 'set' : 'not set'}, webhook secret ${s.webhook_secret ? 'set' : 'not set'}.`,
    state?.notices_signed_off
      ? 'Price notices: signed off; due notices are sent.'
      : 'Price notices: NOT SIGNED OFF. The §10a lane widening and the wording wait for the owner; notices are recorded and held, nothing is sent.',
  ];
}

/** A version's status chip: label and tone travel together (amber = warn, never decoration). */
export function versionChip(v) {
  if (v.status === 'draft') return { label: 'Draft', tone: 'default' };
  if (v.retention_violations?.length > 0) return { label: 'Promises more history than is kept', tone: 'warning' };
  return { label: v.grandfather === false ? 'Published · moved accounts' : 'Published · grandfathered', tone: 'success' };
}

export function violationLine(v, kept) {
  const list = v.retention_violations ?? [];
  if (list.length === 0) return null;
  const rows = list.map((r) => `${rowName(r)} ${n(r.event_retention_months)} months`).join(', ');
  return kept?.months === null || kept?.months === undefined
    ? `${rows}: what is kept cannot be read.`
    : `${rows}: above the ${n(kept.months)} months kept. Publish refuses this until it is within.`;
}

/** The draft edit for one cell: '' clears a nullable figure, anything else is sent as typed. */
export function cellEdit(row, field, text) {
  const t = String(text ?? '').trim();
  return { plan: row.plan, step_visits: row.step_visits, [field]: t === '' ? null : Number(t) };
}

/** Tier-mapping targets: the plans the draft holds that a subscriber can be moved onto. */
export function mapTargets(version) {
  const seen = new Set();
  return (version?.plans ?? [])
    .filter((r) => !r.legacy && r.price_usd_monthly > 0)
    .map((r) => r.plan)
    .filter((p) => (seen.has(p) ? false : seen.add(p)));
}

/** The tier map sent: only the tiers the owner moved. */
export function tierMapBody(map) {
  return Object.fromEntries(Object.entries(map ?? {}).filter(([from, to]) => to && to !== from));
}

export function publishBody({ version, grandfather, tierMap, hash, confirm }) {
  return { op: 'publish', version, grandfather: grandfather !== false, tier_map: tierMapBody(tierMap), hash, confirm: confirm === true };
}

/** The MRR line: measured from live payments, or said to be unmeasurable. */
export function mrrLine(impact) {
  if (!impact) return null;
  if (impact.grandfather) return 'MRR change: none — a grandfathered publish moves no existing account.';
  if (impact.mrrBasis !== 'live_payments' || impact.mrrDeltaCents === null) {
    return 'MRR change: not measurable — no moving subscriber has a live payment (sandbox only).';
  }
  const sign = impact.mrrDeltaCents >= 0 ? '+' : '−';
  return `MRR change: ${sign}${cents(Math.abs(impact.mrrDeltaCents))} a month, from the latest live payment of each moving subscriber.`;
}

/** One impact row per moving account, in words. */
export function impactRows(impact) {
  return (impact?.accounts ?? []).map((a) => ({
    key: a.accountId,
    account: a.accountId.slice(0, 8),
    plan: a.toPlan && a.toPlan !== a.plan ? `${planName(a.plan)} → ${planName(a.toPlan)}` : planName(a.plan),
    subscription: a.subscriptionId ? 'Stripe schedule at renewal' : 'No subscription: price list moves',
    effective: a.effectiveAt.slice(0, 10),
    now: a.currentMonthlyCents === null ? 'no live payment' : `${cents(a.currentMonthlyCents)}/mo`,
    next: a.newMonthlyCents === null ? '—' : `${cents(a.newMonthlyCents)}/mo`,
  }));
}

export function impactSummary(impact) {
  if (!impact) return null;
  if (impact.grandfather) return `Grandfathered: no existing account moves. New accounts start on version ${impact.version} from ${impact.newAccountsFrom.slice(0, 10)}.`;
  return `${n(impact.affected)} account${impact.affected === 1 ? '' : 's'} move to version ${impact.version}; notice ends ${impact.noticeEndsAt?.slice(0, 10) ?? '—'}.`;
}

const ERRORS = {
  confirm_required: 'Tick the box first.',
  reason_required: 'Say why — it goes in the audit log.',
  bad_days: 'Days must be a whole number above zero.',
  notice_not_set: 'Set the notice period before a publish that moves existing accounts.',
  retention_above_kept: 'A row promises more event history than the database keeps.',
  retention_unknown: 'What the database keeps cannot be read, so nothing can be checked against it.',
  bad_tier_map: 'A subscriber can only be moved onto a tier the new version sells at a price.',
  subscription_unreadable: 'A subscription could not be read from Stripe, so its renewal date is unknown.',
  not_draft: 'Only a draft can be changed or published.',
  draft_open: 'A draft is already open. Publish or delete it first.',
  not_published: 'A draft starts from a published version.',
  bad_value: 'That figure is not one the book can hold.',
  bad_label: 'Give the draft a name (up to 80 characters).',
  preview_required: 'Preview the impact first.',
  preview_stale: 'Something changed since the preview. Preview again.',
  step_up_required: 'Confirm with your authenticator.',
  nonce_used_or_expired: 'That publish expired. Preview and publish again.',
  read_only_role: 'Your role can read this tab, not change it.',
};
export const pricingErrorText = (code) => ERRORS[code] ?? 'That did not work. Nothing was changed.';
