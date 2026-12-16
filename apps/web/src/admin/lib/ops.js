import { formatAt } from './time.js';

// What tabs 7 (Errors & API), 9 (Ask & MCP) and 14 (Email) say about the
// numbers the server sends (admin module A6b). Pure functions: every number on
// those screens carries its window and its source (decisions §1.1), and a
// label always travels with its colour (voice law: green = win, amber = warn,
// red = broken; never decorative).

/** The windows the server accepts (staging/api/_lib/admin-ops-store.mjs WINDOW_DAYS). */
export const WINDOW_OPTIONS = [
  { days: 1, label: 'Today (UTC)' },
  { days: 7, label: 'Last 7 UTC days' },
  { days: 30, label: 'Last 30 UTC days' },
  { days: 90, label: 'Last 90 UTC days' },
  { days: 365, label: 'Last 365 UTC days' },
];
export const DEFAULT_DAYS = 7;

/** "Last 7 UTC days, from 2026-10-05 00:00:00 UTC" — shown in the picked zone. */
export function windowLabel(window, zone) {
  if (!window) return '';
  const opt = WINDOW_OPTIONS.find((o) => o.days === window.days);
  const name = opt ? opt.label : `Last ${window.days} UTC days`;
  return `${name}, from ${formatAt(window.from, zone)} to ${formatAt(window.to, zone)}`;
}

/** The caption under a block: its window and where the numbers come from. */
export function sourceCaption(window, zone, source) {
  const w = windowLabel(window, zone);
  return w ? `${w} · source: ${source}` : `source: ${source}`;
}

/** api_audit's two sources, said once, plainly. */
export function auditSourceText(sources) {
  if (!sources) return '';
  return `${sources.raw} (each call, kept ${sources.rawKeptDays} days) and ${sources.rollup} (one row per day, for days before that)`;
}

/** "Off (by owner)" is a decision, never an outage: no red, no amber. */
export function askStatus(ask) {
  if (ask?.state === 'on') return { label: 'On', tone: 'default', note: `${ask.switch}=1 on this deployment` };
  return { label: 'Off (by owner)', tone: 'default', note: `switched off by the owner (${ask?.switch ?? 'CVL_ASK_ENABLED'} is not 1)` };
}

/** Dollars to 4 places: Ask calls cost fractions of a cent. */
export function usd(n) {
  return `$${Number(n ?? 0).toFixed(4)}`;
}

/**
 * Cost per Ask turn (vendor_calls, 0265). The server divides the window's priced
 * 'ask' dollars by the turns since vendor_calls began; calls with no cost
 * reported are named, never counted as $0. { value: null } when there is nothing to divide.
 */
export function askCostView(cost, zone) {
  if (!cost?.since) return { value: null, note: 'vendor_calls holds no call yet' };
  if (cost.perTurnUsd === null || cost.perTurnUsd === undefined || !cost.turnsCosted) {
    return { value: null, note: 'no Ask turn since vendor_calls began recording, so nothing to divide' };
  }
  const ask = (cost.features ?? []).find((f) => f.feature === 'ask');
  const parts = [`average over ${cost.turnsCosted} Ask ${cost.turnsCosted === 1 ? 'turn' : 'turns'} since ${formatAt(cost.since, zone)} (vendor_calls)`];
  if (ask?.unpriced) parts.push(`${ask.unpriced} ${ask.unpriced === 1 ? 'call' : 'calls'} with no cost reported ${ask.unpriced === 1 ? 'is' : 'are'} not included`);
  if (ask?.estimatedUsd) parts.push(`includes ${usd(ask.estimatedUsd)} estimated`);
  return { value: usd(cost.perTurnUsd), note: parts.join('; ') };
}

/** platform_errors.kind → its rail label and tone. Uncaught is broken; handled is a warning. */
export function errorKind(kind) {
  if (kind === 'uncaughtException') return { label: 'Uncaught', tone: 'error' };
  if (kind === 'unhandledRejection') return { label: 'Unhandled rejection', tone: 'error' };
  if (kind === 'handled') return { label: 'Handled', tone: 'warning' };
  return { label: String(kind ?? 'unknown'), tone: 'default' };
}

/** An HTTP status → tone: 5xx broken, 4xx warning, else nothing. */
export function statusTone(status) {
  const n = Number(status);
  if (n >= 500) return 'error';
  if (n >= 400) return 'warning';
  return 'default';
}

/** email_log.status → label and tone. 'sent' means Resend accepted it and no event has come back yet. */
export function emailStatus(status) {
  switch (status) {
    case 'delivered': return { label: 'Delivered', tone: 'success' };
    case 'bounced': return { label: 'Bounced', tone: 'error' };
    case 'complained': return { label: 'Complained', tone: 'error' };
    case 'failed': return { label: 'Failed to send', tone: 'error' };
    case 'delivery_delayed': return { label: 'Delayed', tone: 'warning' };
    case 'suppressed': return { label: 'Suppressed', tone: 'warning' };
    case 'sent': return { label: 'Sent, awaiting delivery event', tone: 'default' };
    default: return { label: String(status ?? 'unknown'), tone: 'default' };
  }
}

/**
 * The Email tab's tiles. Delivered, bounced and complained only arrive through
 * the Resend webhook; while its secret is not set those are "not recorded",
 * never a zero.
 */
export function emailTiles(totals, webhookConfigured) {
  const t = totals ?? {};
  const fromWebhook = (key, label) => (webhookConfigured
    ? { key, label, value: t[key] ?? 0 }
    : { key, label, value: null, note: 'not recorded: the Resend webhook secret is not set' });
  return [
    { key: 'sends', label: 'Sends', value: t.sends ?? 0 },
    fromWebhook('delivered', 'Delivered'),
    fromWebhook('bounced', 'Bounced'),
    fromWebhook('complained', 'Complained'),
    { key: 'failed', label: 'Failed to send', value: t.failed ?? 0 },
  ];
}

/** The webhook-only statuses: without the webhook they cannot arrive, so they are not shown as counts. */
export const WEBHOOK_STATUSES = ['delivered', 'bounced', 'complained'];

/** "4 calls · 1 refused (4xx) · 1 failed (5xx)". */
export function callSplit(c) {
  if (!c) return '';
  return `${c.calls} ${c.calls === 1 ? 'call' : 'calls'} · ${c.s4xx} refused (4xx) · ${c.s5xx} failed (5xx)`;
}

/** The query string for a tab's request; empty filters are left out. */
export function tabQuery(days, filters = {}) {
  const q = new URLSearchParams({ days: String(days) });
  for (const [k, v] of Object.entries(filters)) if (v !== null && v !== undefined && v !== '') q.set(k, String(v));
  return q.toString();
}
