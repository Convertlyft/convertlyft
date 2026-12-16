/**
 * SEO WAVE 4, UNIT E — SITE AUDIT › SPEED, IN THE ROOM'S WORDS.
 *
 * The door (apps/web/seo-speed.mjs) hands back every tested page's latest
 * phone and computer result: Google's Lighthouse scores and lab timings, and
 * Chrome's real-visitor field data beside them where Chrome has any. This file
 * is the rows, the sort, the filter and the words, pure, so the screen only
 * lays them out.
 *
 * TWO KINDS OF NUMBER, NEVER MIXED (page-vitals.js says why). A LAB number is
 * one load on Google's machine on a simulated device: reproducible, and not
 * what anybody experienced. A FIELD number is what Chrome measured on this
 * site's real visitors (the 75th percentile over Google's last 28 days). They
 * sit in separate column groups, each labelled, and a page Chrome has no
 * field data for says so rather than borrowing the lab's.
 *
 * THE BANDS ARE GOOGLE'S OWN. A Lighthouse score of 90–100 is good, 50–89
 * needs work, 0–49 is poor (lighthouse-view.js). The timings use Google's Core
 * Web Vitals limits (web.dev/vitals): LCP 2.5 s / 4 s, INP 200 ms / 500 ms, CLS
 * 0.1 / 0.25; and Lighthouse's for TBT, which stands in for INP in the lab
 * (no one taps a lab load): 200 ms / 600 ms. A missing number has no band.
 */
import { BANDS, labValue, scoreBand } from './lighthouse-view.js';
import { siteCaption } from './labels.js';

export const SPEED_DOOR = '/seo/speed';
export { BANDS };

/** Phone first: Google ranks the phone version of a page. */
export const DEVICES = Object.freeze([
  { key: 'mobile', label: 'Phone' },
  { key: 'desktop', label: 'Computer' },
]);

/** Google's limits: [good up to, poor above]. */
const LIMITS = Object.freeze({
  lcp: [2500, 4000], fieldLcp: [2500, 4000],
  cls: [0.1, 0.25], fieldCls: [0.1, 0.25],
  tbt: [200, 600], fieldInp: [200, 500],
});

/** The columns, in order. `group` is the header they sit under. */
export const COLUMNS = Object.freeze([
  { key: 'page', label: 'Page' },
  { key: 'performance', label: 'Score', name: 'Lighthouse performance', group: 'lab' },
  { key: 'lcp', label: 'Main content shows', name: 'LCP', group: 'lab' },
  { key: 'cls', label: 'Layout moves', name: 'CLS', group: 'lab' },
  { key: 'tbt', label: 'Blocked from responding', name: 'TBT', group: 'lab' },
  { key: 'fieldLcp', label: 'Main content shows', name: 'LCP', group: 'field' },
  { key: 'fieldInp', label: 'Responds to a tap', name: 'INP', group: 'field' },
  { key: 'fieldCls', label: 'Layout moves', name: 'CLS', group: 'field' },
  { key: 'tested', label: 'Tested' },
]);

export const GROUPS = Object.freeze({
  lab: 'Lab: one test by Google',
  field: 'Field: real visitors, last 28 days',
});

/** What to show. */
export const SHOWS = Object.freeze([
  { key: 'all', label: 'Every tested page' },
  { key: 'work', label: 'Score under 90' },
  { key: 'poor', label: 'Score under 50' },
  { key: 'field', label: 'With field data' },
]);

/** "Worst first": the lowest score at the top, untested last. */
export const WORST_FIRST = Object.freeze({ key: 'performance', dir: 'asc' });

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The path of a page, for the Page column (the address in full rides the title). */
export function pagePath(url) {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}` || '/';
  } catch {
    return String(url ?? '');
  }
}

/** One row per page, with its phone and computer results (either may be null). */
export function pageRows(results) {
  const byUrl = new Map();
  for (const r of results ?? []) {
    if (!r?.url || (r.strategy !== 'mobile' && r.strategy !== 'desktop')) continue;
    const row = byUrl.get(r.url) ?? { url: r.url, path: pagePath(r.url), mobile: null, desktop: null };
    row[r.strategy] = r;
    byUrl.set(r.url, row);
  }
  return [...byUrl.values()];
}

/** One cell's value for one device: a number, a date string, or null. */
export function valueOf(row, device, key) {
  const r = row?.[device];
  if (key === 'page') return row?.path ?? null;
  if (!r) return null;
  switch (key) {
    case 'performance': return num(r.scores?.performance);
    case 'lcp': return num(r.lab?.lcpMs);
    case 'cls': return num(r.lab?.cls);
    case 'tbt': return num(r.lab?.tbtMs);
    case 'fieldLcp': return num(r.field?.lcpMs);
    case 'fieldInp': return num(r.field?.inpMs);
    case 'fieldCls': return num(r.field?.cls);
    case 'tested': return r.measuredAt ?? null;
    default: return null;
  }
}

/** Google's band for one cell, or null for a missing value or a column with none. */
export function cellBand(key, value) {
  if (key === 'performance') return scoreBand(value);
  const limits = LIMITS[key];
  const v = num(value);
  if (!limits || v === null) return null;
  if (v <= limits[0]) return 'good';
  if (v <= limits[1]) return 'needs-work';
  return 'poor';
}

/** One cell as text. A missing number says why in the row's own terms. */
export function cellText(row, device, key) {
  const v = valueOf(row, device, key);
  if (key === 'page') return v ?? '';
  if (key === 'tested') return v ? siteCaption(v) : 'Not tested';
  if (key === 'performance') return v === null ? '—' : String(v);
  if (v === null) return key.startsWith('field') ? 'No field data' : 'not measured';
  if (key === 'cls' || key === 'fieldCls') return v.toFixed(2);
  return labValue(`${key}Ms`, v);
}

/** Sort a page list on one device. Missing values go last whichever way. */
export function sortRows(rows, device, { key, dir }) {
  const sign = dir === 'desc' ? -1 : 1;
  return [...rows].sort((a, b) => {
    const x = valueOf(a, device, key);
    const y = valueOf(b, device, key);
    if (x === null && y === null) return a.path.localeCompare(b.path);
    if (x === null) return 1;
    if (y === null) return -1;
    const c = typeof x === 'string' ? x.localeCompare(y) : x - y;
    return c !== 0 ? c * sign : a.path.localeCompare(b.path);
  });
}

/** Narrow a page list: an address match, and what to show on the chosen device. */
export function filterRows(rows, device, { q = '', show = 'all' } = {}) {
  const needle = q.trim().toLowerCase();
  return rows.filter((row) => {
    if (needle && !row.url.toLowerCase().includes(needle)) return false;
    const score = valueOf(row, device, 'performance');
    if (show === 'work') return score !== null && score < 90;
    if (show === 'poor') return score !== null && score < 50;
    if (show === 'field') return ['fieldLcp', 'fieldInp', 'fieldCls'].some((k) => valueOf(row, device, k) !== null);
    return true;
  });
}

/** Why a page has no field data, in plain words. */
export function fieldReasonText(reason) {
  if (!reason) return null;
  if (reason === 'no-field-data') return 'Chrome has too few real visits to this page to publish any.';
  // A refused key (403) is a deployment that has not switched Chrome's API on: not set up, not a fault of the page.
  if (reason === 'crux-key-not-configured' || reason === 'refused-403') return 'Field data is not set up on this deployment yet.';
  return 'Chrome’s field data could not be read when this page was tested.';
}

/** Why a queued test did not produce a result. */
export function failedReasonText(reason) {
  switch (reason) {
    case 'could_not_measure': return 'Google could not load the page';
    case 'not_configured': return 'Google refused the test for this deployment';
    case 'stopped': return 'the test stopped three times';
    default: return 'Google did not answer';
  }
}

/** How the batch picked its pages. */
export function basisLine(basis) {
  return basis === 'visits'
    ? 'Most visited first, by your tracker’s last 28 days; pages without a visit counted follow in crawl order.'
    : 'In crawl order: your tracker has no visits counted on these pages in the last 28 days.';
}

/** The latest batch, as one sentence. */
export function batchLine(batch) {
  if (!batch) return null;
  const tests = batch.pages * 2;
  const failed = batch.failed?.length ?? 0;
  const failedText = failed ? ` ${failed} could not be measured.` : '';
  if (batch.status === 'queued') {
    return `Testing ${batch.pages} page${batch.pages === 1 ? '' : 's'} on a phone and a computer: ${batch.done} of ${tests} tests done.${failedText} `
      + `Queued ${siteCaption(batch.requestedAt)}. The tests run in the background, a few every five minutes; you can leave this page.`;
  }
  return `Last batch: ${batch.pages} page${batch.pages === 1 ? '' : 's'}, ${batch.done} of ${tests} tests done, finished ${siteCaption(batch.finishedAt ?? batch.requestedAt)}.${failedText}`;
}

/** What the press answered, as one line with its severity. */
export function queueLine(status, body) {
  if (status === 200 && body?.batch) {
    const b = body.batch;
    const short = body.short === 'cap'
      ? ` That is fewer than ${body.asked}: the rest would pass today’s limit.`
      : body.short === 'pages' ? ` The crawl has ${b.pages} page${b.pages === 1 ? '' : 's'} to test.` : '';
    return { severity: 'success', text: `Queued ${b.pages} page${b.pages === 1 ? '' : 's'}, ${b.tests} tests.${short}` };
  }
  if (typeof body?.reason === 'string' && body.reason) return { severity: status === 409 || status === 429 ? 'info' : 'warning', text: body.reason };
  return { severity: 'warning', text: 'Nothing was queued just now. Try again in a moment.' };
}

/** How many pages the owner may still queue today. */
export function pagesLeftToday(cap) {
  if (!cap) return 0;
  return Math.max(0, Number(cap.pagesPerDay ?? 0) - Number(cap.queuedToday ?? 0));
}

/** The stored table, or the state that stands in for it. Reading never asks Google. */
export async function readSpeed(ws, fetchFn = fetch) {
  try {
    const res = await fetchFn(`${SPEED_DOOR}?ws=${encodeURIComponent(ws)}`);
    const body = await res.json().catch(() => null);
    if (res.status === 401 || res.status === 403) return { state: 'refused' };
    if (res.status === 503 && body?.error === 'not_migrated') return { state: 'not-migrated', reason: body.reason };
    if (!res.ok || !body) return { state: 'error' };
    return { state: 'ready', data: body };
  } catch {
    return { state: 'error' };
  }
}

/** One press of "Test the top N pages". A network failure is status 0, never a throw. */
export async function queueSpeed(ws, top, fetchFn = fetch) {
  try {
    const res = await fetchFn(`${SPEED_DOOR}?ws=${encodeURIComponent(ws)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ top }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}
