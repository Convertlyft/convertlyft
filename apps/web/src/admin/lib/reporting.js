// What the A5 tabs say about a figure (admin module A5). Pure functions: the screens
// draw them, apps/web/tests/admin-reporting-ui.test.ts pins them. Nothing here makes a
// number up: an absent figure is a named state ("not entered", "not connected",
// "Paid plans not open / sandbox"), never 0.

/** Amber text on the default light paper (voice law: #b45309), and only with its label. */
export const AMBER_TEXT = '#b45309';

export const TAG_KINDS = ['internal', 'external', 'test', 'partner'];

/* [removed when published: a note that named a real site or a private business detail] */
export function count(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  return Number.isFinite(n) ? Math.round(n).toLocaleString('en-US') : '—';
}

/** USD dollars (a numeric or its string) → "$12.35"; small costs keep cents. */
export function usd(value) {
  const n = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(n)) return '—';
  return `$${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Integer cents in a currency → "USD 49.00". */
export function money(cents, currency) {
  const n = typeof cents === 'string' ? Number(cents) : cents;
  if (!Number.isFinite(n)) return '—';
  return `${String(currency ?? '').toUpperCase()} ${(n / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** [{currency, cents}] → "USD 49.00 · EUR 10.00", or the state text when there is no list. */
export function moneyList(list, emptyText = 'none') {
  if (!Array.isArray(list) || list.length === 0) return emptyText;
  return list.map((m) => money(m.cents, m.currency)).join(' · ');
}

/**
 * One Overview figure → { text, caption }. The caption is always "window · source",
 * because every number in admin shows where it came from and over what time.
 */
export function figure(f, format = count) {
  if (!f) return { text: '—', caption: '' };
  const text = f.value === null || f.value === undefined ? (f.state === 'not_entered' ? 'Not entered' : f.source) : format(f.value);
  return { text, caption: `${f.window} · ${f.source}` };
}

/** A tile's colour: amber only when the server said amber (a real below-target state). */
export function toneColor(tone) {
  return tone === 'amber' ? AMBER_TEXT : 'text.primary';
}

/** The person's internal answer as one word, with where it came from. */
export function kindLabel({ tag, internal }) {
  if (tag) return `${tag} (tagged)`;
  return internal ? 'internal (seed list)' : 'not tagged';
}

/** Attribution at signup: the cohort written then, or "unattributed" when there is no row. */
export function attributionLabel(value) {
  if (value === 'internal' || value === 'external') return `${value} at signup`;
  return 'unattributed';
}

/** A workspace's internal answer. */
export function workspaceKind(row) {
  if (row.treat_as_customer) return 'customer (override)';
  return row.internal ? 'internal' : 'customer';
}

/** A day series [{day, events}] → the largest day (for bar widths), at least 1. */
export function seriesMax(series) {
  return Math.max(1, ...(series ?? []).map((d) => Number(d.events) || 0));
}

/** What the fixed-cost total line says. */
export function fixedCostsText(fc) {
  if (!fc || fc.state === 'not_entered') return 'Not entered';
  if (!Array.isArray(fc.value) || fc.value.length === 0) return 'None active today';
  return fc.value.map((m) => `${m.currency} ${Number(m.amount).toLocaleString('en-US', { minimumFractionDigits: 2 })}`).join(' · ');
}

/** One vendor-cost row: vendor-reported and estimated dollars apart, unpriced calls counted. */
export function costLine(c) {
  const parts = [`${usd(c.vendor_usd)} reported`];
  if (Number(c.estimated_usd)) parts.push(`${usd(c.estimated_usd)} estimated`);
  if (Number(c.unpriced_calls)) parts.push(`${c.unpriced_calls} calls with no cost`);
  const from = c.origin === 'cost_columns' ? ' (cost columns, before per-call records)' : '';
  return `${c.lane}: ${parts.join(', ')}${from}`;
}

/** The line under the Overview's vendor cost: how much of it is estimated, how many calls had no cost. */
export function vendorNote(f) {
  if (!f) return null;
  const parts = [];
  if (f.estimatedUsd) parts.push(`${usd(f.estimatedUsd)} of it estimated`);
  if (f.unpricedCalls) parts.push(`${f.unpricedCalls} calls with no cost (not counted as $0)`);
  return parts.length ? parts.join('; ') : null;
}

/** What a decided proposal did, from the server's own result. */
export function decisionText(result) {
  if (!result) return '';
  const parts = [];
  if (result.ledger === 'clawback_posted') parts.push(`clawed back ${-result.entry.amount} credits (balance ${result.before} → ${result.after})`);
  else if (result.why) parts.push(result.why);
  if (result.planChange) parts.push(result.planChange);
  return parts.length ? ` — ${parts.join('; ')}` : '';
}
