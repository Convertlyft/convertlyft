// How numbers and times are written. One place, so a figure reads the same in
// the tabs, the chart, the table and the export.

const whole = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
const short = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });

export const int = (n) => whole.format(n);

// CVL-994 A2: a page path never shows a token, a payment id or a long hash (Stripe checkout ids, cs_live_…, were
// listed as pages). Such a part, or such a query value, is written *. Hyphen and underscore slugs are kept.
const TOKEN_PART = [
  /^[a-z]{2,4}_(live|test)_[A-Za-z0-9]{6,}$/, // Stripe-style ids: cs_live_…, pi_test_…, sub_live_…
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, // a uuid
  /^(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{20,}$/, // a long run of letters and digits with no word breaks
];
const tokenish = (p) => TOKEN_PART.some((re) => re.test(p));
const decoded = (v) => { try { return decodeURIComponent(v); } catch { return v; } }; // a stray % (q=100%) is kept as written
/** The path with each token-like part (and query value) written *: /order/cs_live_… → /order/*. */
export function maskPath(path) {
  const s = String(path ?? ''), cut = s.search(/[?#]/), head = cut < 0 ? s : s.slice(0, cut), tail = cut < 0 ? '' : s.slice(cut);
  return head.split('/').map((p) => (tokenish(p) ? '*' : p)).join('/') + tail.replace(/([?&#][^=&#]+=)([^&#]*)/g, (m, k, v) => (tokenish(decoded(v)) ? `${k}*` : m));
}

// CVL-994 A2: a stored value as words, for the screen only (filters and the terminal keep the stored value).
const WORDS = { ai: 'AI assistants' };
const CHANNELS = new Set(['first_channel', 'last_channel']); // names the product gives; a campaign's name stays as written
const NONE_IS_NONE = new Set(['first_source', 'first_campaign', 'first_referrer', 'first_landing']);
/** organic_search → Organic search, ai → AI assistants, (none) → Unknown (or None where the value is simply absent). */
export function valueLabel(v, dim) {
  const s = String(v);
  if (s === '(none)') return NONE_IS_NONE.has(dim) ? 'None' : 'Unknown';
  if (dim === 'first_landing') return maskPath(s);
  if (!CHANNELS.has(dim)) return s;
  if (WORDS[s]) return WORDS[s];
  if (/^[a-z]+(_[a-z]+)*$/.test(s)) { const w = s.replace(/_/g, ' '); return w[0].toUpperCase() + w.slice(1); }
  return s;
}
export const pct = (x, d = 2) => `${(x * 100).toFixed(d)}%`;
/** A rate resting on fewer conversions than this is a hint, not a finding: the screen and the terminal both mark it. */
export const FEW = 20;
/** Whether a figure's rate rests on too few conversions to lean on (a row with no users has no rate at all). */
export const fewConversions = (m) => Number(m?.users) > 0 && Number(m?.converted) < FEW;
export const FEW_NOTE = `* rests on fewer than ${FEW} conversions: a hint, not a finding.`;
export const money = (v, cur) => (cur === 'USD' ? `$${int(v)}` : `${cur} ${int(v)}`);

export function dur(ms) {
  const sec = Math.round(ms / 1000);
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, '0')}s`;
}

/** A measure as text. `m` is the bundle engine.measure() returns. */
export function show(key, m) {
  if (key === 'rate') return m.rate == null ? '–' : pct(m.rate);
  if (key === 'revenue') return revenueParts(m).join(' · ') || '–';
  if (key === 'aov') return aovParts(m).join(' · ') || '–';
  return int(m[key]);
}

/** Revenue as one amount per currency, side by side. The amounts are never added together. */
export const revenueParts = (m) => m.byCurrency.map(([cur, v]) => money(v, cur));
/** The average order per currency (amount over orders), side by side. Never added across currencies. */
export const aovParts = (m) => m.byCurrency.filter(([, , n]) => n).map(([cur, v, n]) => money(v / n, cur));

/** The same measure as a number, for sorting and plotting. Null when there is none. */
export function num(key, m) {
  if (key === 'revenue') return m.currency === 'mixed' ? null : m.revenue;
  if (key === 'aov') return m.currency === 'mixed' ? null : m.aov;
  return m[key];
}

/** A plotted value as text. */
export function plotted(key, v, cur) {
  if (key === 'rate') return pct(v);
  if (key === 'revenue' || key === 'aov') return money(v, cur || 'USD');
  return int(v);
}

/** Decimals a rate axis needs for its step: none for whole percents, one for 0.5%, two for 0.25%. */
const places = (step) => [0, 1, 2].find((d) => Math.abs(Math.round(step * 100 * 10 ** d) - step * 100 * 10 ** d) < 1e-6) ?? 2;

/** An axis tick: shorter than `plotted`, one style per axis. Decimals follow the step, not the top. */
export function tick(key, v, top, cur, step = top) {
  if (key === 'rate') return `${(v * 100).toFixed(places(step))}%`;
  const text = top >= 10000 ? short.format(v) : int(v);
  return (key === 'revenue' || key === 'aov') && cur === 'USD' ? `$${text}` : text;
}

export function delta(now, before) {
  if (now == null || before == null || before === 0) return null;
  return (now - before) / before;
}

export function showDelta(d) {
  if (d == null) return '';
  const p = Math.abs(d * 100), text = `${p >= 100 ? p.toFixed(0) : p.toFixed(1)}%`;
  // Plain text: the arrow carries the direction, never a colour (green and amber mean passed and warning here).
  // No change gets no arrow.
  return Number(text.slice(0, -1)) === 0 ? text : `${d > 0 ? '▲' : '▼'} ${text}`;
}

/**
 * The change from the period before, as a number. A rate moves in percentage points
 * (0.0045 is 0.45 pts), since a share of a share misleads; every other measure moves
 * as a share of the earlier value. Null when there is nothing to compare.
 */
export function change(key, now, before) {
  if (key !== 'rate') return delta(now, before);
  return now == null || before == null ? null : now - before;
}

/** A change from `change` as text: '▲ 12.3%', or for a rate '▼ 0.45 pts'. */
export function showChange(key, d) {
  if (key !== 'rate' || d == null) return showDelta(d);
  const text = `${Math.abs(d * 100).toFixed(2)} pts`;
  return Number(text.slice(0, -4)) === 0 ? text : `${d > 0 ? '▲' : '▼'} ${text}`;
}

const cache = new Map();
function fmt(zone, opts) {
  const key = zone + JSON.stringify(opts);
  if (!cache.has(key)) cache.set(key, new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', ...opts }));
  return cache.get(key);
}

// Buckets are whole days: UTC days, or the days of a site that counts its own (days.js), whose zone is then given.
// Their labels are written in that zone.
export const dayShort = (t, zone = 'UTC') => fmt(zone, { day: 'numeric', month: 'short' }).format(t);
export const dayFull = (t, zone = 'UTC') => fmt(zone, { weekday: 'short', day: 'numeric', month: 'short' }).format(t);
export const hourShort = (t, zone = 'UTC') => fmt(zone, { hour: '2-digit', minute: '2-digit' }).format(t);
export const hourFull = (t, zone = 'UTC') => `${dayFull(t, zone)}, ${hourShort(t, zone)}`;
export const dateLong = (t, zone = 'UTC') => fmt(zone, { day: 'numeric', month: 'short', year: 'numeric' }).format(t);
/** The day a moment falls on, as YYYY-MM-DD, in UTC or in such a site's zone. */
export const dayIso = (t, zone = 'UTC') => new Date(t).toLocaleDateString('en-CA', { timeZone: zone });

/** A moment in the zone the operator chose in the app bar. */
export const stamp = (t, zone) => fmt(zone, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(t);

// CVL-994 A5: how fresh an answer is, in one shape for the screen, the terminal, MCP and a report.
/** When the sample was copied: the sample is as of then, whenever it is read. */
export const SAMPLE_COPIED = Date.parse('2026-11-21T02:14:00Z');
const isoSec = (t) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
/** { from_day, to_day, zone, complete_through, read_from, read_at } for an answer's window, its days (days.js) and its read time. */
export function asOf({ from, to, source, days, readAt, today = false }) {
  const zone = days?.zone || 'UTC', partial = today && source !== 'sample';
  return {
    from_day: dayIso(from, zone), to_day: dayIso(to - 1, zone), zone, complete_through: isoSec(partial ? readAt : to - 1000), ...(partial ? { partial: true } : {}),
    read_from: source === 'sample' ? 'the sample data' : days?.source === 'day tables' ? 'the day tables' : days?.source === 'day tables and visits' ? 'the day tables and the visit table' : 'the visit table',
    read_at: isoSec(source === 'sample' ? SAMPLE_COPIED : readAt),
  };
}
/** "As of: complete through 29 Nov 2026, 23:59 UTC (whole days 23 Nov to 29 Nov, UTC); read from the visit table at …." */
export function asOfLine(a) {
  if (!a) return '';
  const end = Date.parse(a.complete_through), z = a.zone, day = (d) => dayShort(Date.parse(`${d}T12:00:00Z`));
  if (a.partial) return `As of: today so far, NOT complete (${day(a.from_day)} from 00:00 to ${hourShort(end, z)} ${z}; still filling, so it is not compared with earlier days); `
    + `read from ${a.read_from} at ${dateLong(Date.parse(a.read_at))}, ${hourShort(Date.parse(a.read_at))} UTC.`;
  return `As of: complete through ${dateLong(end, z)}, ${hourShort(end, z)} ${z} (whole days ${day(a.from_day)} to ${day(a.to_day)}, ${z}); `
    + `read from ${a.read_from} at ${dateLong(Date.parse(a.read_at))}, ${hourShort(Date.parse(a.read_at))} UTC.`;
}
