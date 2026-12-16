import { ACTIONS, STUCK } from '../../../../../packages/db/src/owner-words';
// Pure math behind the Analytics and Friction pages: compare windows, scroll
// funnel, event labels, friction ordering. (Site health's own rules live in
// healthReport.js and healthPage.js since its redesign.) No fetches, no JSX —
// seam-tested in tests/analyticsInsights.test.ts.

const sum = (arr) => (arr ?? []).reduce((a, b) => a + (b ?? 0), 0);

// ---------------------------------------------------------- shared display ---

// {key: count} objects from the server become "mobile 9 · desktop 5" lines.
export const objSplit = (obj) =>
  Object.entries(obj ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(' · ');

// ---------------------------------------------------------------- compare ---

// The same-length window immediately before [start, end] (calendar indices).
// null when it would reach before the workspace's first tracked day — never
// compare against days that don't exist.
export function priorWindow(start, end) {
  const days = end - start + 1;
  if (start - days < 0) return null;
  return { start: start - days, end: start - 1 };
}

// Signed whole-percent change; null when there is no prior base to rate.
export function deltaPct(cur, prev) {
  if (cur == null || prev == null || prev === 0) return null;
  return Math.round(((cur - prev) / prev) * 100);
}

// "+12% vs prior 7d" chip content; null when either side is missing.
export function deltaLabel(cur, prev, days) {
  if (cur == null || prev == null) return null;
  if (prev === 0) return { trend: 'neutral', label: `prior ${days}d: 0` };
  const pct = Math.round(((cur - prev) / prev) * 100);
  return {
    trend: pct > 0 ? 'up' : pct < 0 ? 'down' : 'neutral',
    label: `${pct > 0 ? '+' : ''}${pct}% vs prior ${days}d`,
  };
}

// --------------------------------------------------------------- behavior ---

// Plain-English names for tracked event keys; unknown keys fall back to the
// raw key so nothing is hidden behind a label we can't source.
export const EVENT_LABELS = {
  pageview: 'Page views',
  contact_click: ACTIONS.contact_click,
  scroll: 'Scroll depth',
  dead_click: STUCK.dead_click,
  dead_swipe: STUCK.dead_swipe,
  rageclick: STUCK.rageclick,
  outbound_click: 'Outbound clicks',
  exception: 'JS errors',
  resource_error: 'Load failures',
  form_start: 'Form starts',
  web_vitals: 'Web vitals',
};
export const eventLabel = (key) => EVENT_LABELS[key] ?? key;

// Keys that mean nothing to an owner reading the Analytics page; the Health
// variant keeps the full raw list.
const TECHNICAL_KEYS = ['autocapture', 'bot_filtered', 'web_vitals', 'resource_error', 'exception', 'search_box', 'cart_button'];
export function curatedEventKeys(keys, variant) {
  if (variant === 'health') return keys;
  return keys.filter((k) => !TECHNICAL_KEYS.includes(k));
}

// Scroll buckets as a share-of-first-bucket funnel, with an honest takeaway.
// null when there is nothing to normalise against.
export function scrollFunnel(scroll) {
  const rows = scroll ?? [];
  const first = rows[0];
  if (!first || !(first.n > 0)) return null;
  const reached = rows.find((s) => s.depth === 100)?.n ?? 0;
  return {
    rows: rows.map((s) => ({ ...s, pct: Math.round((s.n / first.n) * 100) })),
    reached,
    total: first.n,
    takeaway: `${reached} of ${first.n} scrolling page views reach the bottom.`,
  };
}

// --------------------------------------------------------------- friction ---

// Pages where a click is close to money. Matches the audit's list.
export const isMoneyPage = (path) => /\/(contact|pricing|book|checkout)/i.test(path ?? '');

// Impact-aware ordering: volume first, and at equal volume the money pages
// beat the noise.
export function sortFriction(rows) {
  return [...(rows ?? [])].sort(
    (a, b) => b.n - a.n || Number(isMoneyPage(b.path)) - Number(isMoneyPage(a.path)),
  );
}

// Mirrors the `ctaWords` broken-CTA rule in internals/actions.js (not exported
// there) — keep the two in sync.
const CTA_WORDS = /whatsapp|call|contact|book|\+971/i;
export const isCtaDead = (row) =>
  row?.kind === 'dead_click' && row?.sampleQuote !== false && CTA_WORDS.test(row?.sampleText ?? '');

// {device: count} → the dominant device when it holds >= 80% of the row.
export function deviceConcentration(devices) {
  const entries = Object.entries(devices ?? {}).sort((a, b) => b[1] - a[1]);
  const total = entries.reduce((a, [, n]) => a + n, 0);
  if (total === 0) return null;
  const [device, count] = entries[0];
  return count / total >= 0.8 ? { device, count, total } : null;
}

// Most-seen device of a row regardless of share; null when not recorded.
export function topDeviceOf(devices) {
  const entries = Object.entries(devices ?? {}).sort((a, b) => b[1] - a[1]);
  return entries.length > 0 ? entries[0][0] : null;
}

// Events per 1000 pageviews (1 decimal); null without pageview data.
export function per1000(n, pageviews) {
  if (!(pageviews > 0)) return null;
  return Math.round((n / pageviews) * 10000) / 10;
}

// Element-wise dead + rage counts per day from the /analytics frictionDaily
// series (eventDaily's shape, cut from the friction table's own clicks).
export function frictionDaily(eventDaily) {
  const of = (key) => (eventDaily ?? []).find((e) => e.key === key)?.daily ?? [];
  const dead = of('dead_click');
  const rage = of('rageclick');
  const len = Math.max(dead.length, rage.length);
  if (len === 0) return [];
  return Array.from({ length: len }, (_, i) => (dead[i] ?? 0) + (rage[i] ?? 0));
}

// First half vs last half of a daily array (middle day of an odd window sits
// in neither, same as the digest trend). null when under 4 days — halves of a
// shorter window are single days and read as noise.
export function halves(daily) {
  const n = (daily ?? []).length;
  if (n < 4) return null;
  return {
    older: sum(daily.slice(0, Math.floor(n / 2))),
    newer: sum(daily.slice(Math.ceil(n / 2))),
  };
}
