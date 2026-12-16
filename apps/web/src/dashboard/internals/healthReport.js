// Site health's ONE generator (redesign, app audit 2026-09-30, 03-fix/health).
// The verdict at the top of What to fix first and the items under it come out
// of this file, from the same read and the same rules, so the two cannot say
// opposite things (the fix PR #360 made, kept). actions.js `actionsFor('health')`
// returns `healthItems` unchanged (errors-room-2026-09-25.md Q17).
// Pure: no fetch, no JSX. Pinned by tests/health-report.test.ts.
import { dayLabel } from './homeFormat';
import { SPEED } from '../../../../../packages/db/src/owner-words';
// Google's published limits live in metricGlossary.js, which Home's speed tooltips read, so the
// dashboard's first load does not carry this whole report for one table (CVL-693). Re-exported here.
import { VITAL_LIMITS } from './metricGlossary';

export { VITAL_LIMITS };
export const VITAL_KEYS = ['lcp', 'inp', 'cls', 'fcp', 'ttfb'];

/**
 * THE FLOOR (proposed in the brief, owner to confirm; every rule reads this
 * one constant). Below it a measure gets no verdict, no colour and no item, and
 * a page is listed but never "Start here": a red verdict and two Fix tickets
 * [removed when published: a note that named a real site or a private business detail]
 */
export const MIN_LOADS = 50;
/**
 * A page is flagged in amber once at least this share of its measured loads
 * was poor — the 3% line the old slow-tail rule used. Below it the page is
 * still named, as a neutral note (owner to confirm, beside MIN_LOADS).
 */
export const SLOW_TAIL_SHARE = 3;

// Plain names first; the codes stay as secondary labels (Search Console and
// Shopify use them).
// The owner's words (GLOSSARY.md D5). The tile prints the Core Web Vitals code beside the name, so the
// bracketed code is left off here rather than said twice.
const plainSpeed = (k) => SPEED[k].replace(/ \([A-Z]+\)$/, '');
export const VITAL_NAMES = {
  lcp: plainSpeed('lcp'),
  inp: plainSpeed('inp'),
  cls: plainSpeed('cls'),
  fcp: plainSpeed('fcp'),
  ttfb: plainSpeed('ttfb'),
};
/** The measure as a noun in a sentence. */
export const VITAL_NOUNS = {
  lcp: 'main content',
  inp: 'reaction to a tap',
  cls: 'layout shift',
  fcp: 'first content',
  ttfb: 'server',
};
const FULL_PHRASE = { lcp: 'the main content shows in', fcp: 'the first content shows in', ttfb: 'the server answers in', inp: 'the reaction to a tap takes', cls: 'the layout shift reaches' };
const SHORT_PHRASE = { lcp: 'the main content in', fcp: 'the first content in', ttfb: 'the server in', inp: 'the reaction to a tap in', cls: 'the layout shift at' };
const ITEM = {
  lcp: ['The main content shows late for the typical visitor', 'Usually large images or a slow server.'],
  fcp: ['The first content shows late for the typical visitor', 'Usually files that must load before anything can show.'],
  ttfb: ['Your server answers slowly for the typical visitor', 'Usually hosting or caching.'],
  inp: ['The page reacts slowly to taps and clicks for the typical visitor', 'Usually long-running code.'],
  cls: ['The layout jumps while loading for the typical visitor', 'Usually images or embeds without space kept for them.'],
};
const MOST = {
  lcp: (l) => `the main content took more than ${l} to show`,
  fcp: (l) => `the first content took more than ${l} to show`,
  ttfb: (l) => `the server took more than ${l} to answer`,
  inp: (l) => `the reaction to a tap took more than ${l}`,
  cls: (l) => `the layout shifted by more than ${l}`,
};
export const RATE_WORD = { good: 'Good', mid: 'Needs work', poor: 'Poor' };
const RATE_SEVERITY = { poor: 'broken', mid: 'warn', good: 'win' };

// ------------------------------------------------------------- formats ---

const EN = new Intl.NumberFormat('en-US');
/** Tables, sentences, drill-downs, tickets and hovers: 1,760. */
export const fullCount = (n) => EN.format(Number(n) || 0);
/* [removed when published: a note that named a real site or a private business detail] */
export function compactCount(n) {
  const a = Math.abs(Number(n) || 0);
  const r1 = (v) => Math.round(v * 10) / 10;
  if (r1(a) < 1000) return fullCount(r1(a));
  for (const [unit, div] of [['K', 1e3], ['M', 1e6], ['B', 1e9]]) {
    const v = r1(a / div);
    if (v < 1000 || unit === 'B') return `${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}${unit}`;
  }
  return fullCount(a);
}
/** A share with one decimal on every value (6.0%, so three shares line up); a real tiny share never reads 0. */
export function shareText(num, den) {
  const d = Number(den) || 0;
  if (!d) return '0%';
  const p = (Number(num) / d) * 100;
  if (p === 0) return '0%';
  if (p < 0.1) return '<0.1%';
  return `${p.toFixed(1)}%`;
}
/** One time rule: under 1,000 ms in ms, from 1,000 ms in seconds with two decimals. CLS has no unit. */
export function vitalText(key, v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '—';
  if (key === 'cls') return Number(v).toFixed(2);
  const r = Math.round(Number(v));
  if (r < 1000) return `${r}ms`;
  const [int, dec] = (Number(v) / 1000).toFixed(2).split('.');
  return `${fullCount(int)}.${dec}s`;
}
export const limitText = (key, which) => vitalText(key, VITAL_LIMITS[key][which]);
const plural = (n, one, many) => (Number(n) === 1 ? one : many);
const andJoin = (a) => (a.length <= 2 ? a.join(' and ') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);

// ------------------------------------------------------------- reading ---

export const nOf = (data, key) => Number(data?.vitals?.[`n${key[0].toUpperCase()}${key.slice(1)}`] ?? 0);

/** 'none' (nothing measured), 'few' (under the floor), or Google's band. */
export function rateVital(data, key) {
  const v = data?.vitals?.[key];
  const n = nOf(data, key);
  if (!n || v === null || v === undefined) return 'none';
  if (n < MIN_LOADS) return 'few';
  if (Number(v) > VITAL_LIMITS[key].poor) return 'poor';
  if (Number(v) > VITAL_LIMITS[key].good) return 'mid';
  return 'good';
}

/** The measure (or tied measures) that crossed the poor line most often on one page. */
export function mostOften(overLine) {
  const over = Object.fromEntries(VITAL_KEYS.map((k) => [k, Number(overLine?.[VITAL_LIMITS[k].label] ?? 0)]));
  const top = Math.max(0, ...Object.values(over));
  return { top, keys: top > 0 ? VITAL_KEYS.filter((k) => over[k] === top) : [], over };
}

/** The page to start with: the most poor loads among pages with at least MIN_LOADS measured. */
export function startPageIndex(data) {
  if (!VITAL_KEYS.some((k) => ['good', 'mid', 'poor'].includes(rateVital(data, k)))) return -1;
  return (data?.slowPages ?? []).findIndex((p) => Number(p.n) >= MIN_LOADS && Number(p.poor) > 0);
}

// ------------------------------------------------------------- verdict ---

function phrase(data, key, i, which) {
  const head = i === 0 ? FULL_PHRASE[key] : SHORT_PHRASE[key];
  return `${head} ${vitalText(key, data.vitals[key])} (${which} is ${which === 'good' ? 'under' : 'over'} ${limitText(key, which)})`;
}

/**
 * The one verdict about the typical visitor. First match wins: nothing
 * measured ('none' — the page shows its empty card instead), every measure
 * under the floor ('few', no colour), a poor measure (red), a measure that
 * needs work (amber), else fast (green). `range` ({ from, to }) names the
 * window in the under-the-floor sentence.
 */
/** @param {any} data @param {{ from?: string | null, to?: string | null }} [range] */
export function healthVerdict(data, range = {}) {
  const rates = Object.fromEntries(VITAL_KEYS.map((k) => [k, rateVital(data, k)]));
  const judged = VITAL_KEYS.filter((k) => ['good', 'mid', 'poor'].includes(rates[k]));
  const few = VITAL_KEYS.filter((k) => rates[k] === 'few' || rates[k] === 'none');
  const poor = judged.filter((k) => rates[k] === 'poor');
  const mid = judged.filter((k) => rates[k] === 'mid');
  const site = data?.vitalsSite ?? null;
  const base = { rates, judged, few, poor, mid };
  if (VITAL_KEYS.every((k) => rates[k] === 'none')) return { ...base, level: 'none', tone: null, lines: [] };
  const siteEst = estimatedIn(data, 'vitalsSite.visits');
  const based = site ? `Based on ${fullCount(site.n)} measured loads from ${visitsText(site.visits, siteEst)}.` : null;
  if (!judged.length) {
    const window = range.from && range.to ? ` between ${dayLabel(range.from)} and ${dayLabel(range.to)}` : '';
    const counted = site
      ? `: ${fullCount(site.n)} measured ${plural(site.n, 'load', 'loads')} from ${visitsText(site.visits, siteEst)}${window}`
      : '';
    return {
      ...base,
      level: 'few',
      tone: null,
      lines: [`Too few page loads to judge yet${counted}.`, `We give a result once a measure has ${MIN_LOADS} page loads.`],
    };
  }
  const fewLine = few.length
    ? `${cap1(andJoin(few.map((k) => `the ${VITAL_NOUNS[k]}`)))} ${few.length === 1 ? 'rests' : 'rest'} on too few loads to judge.`
    : null;
  let level = 'good';
  let tone = 'win';
  let first;
  if (poor.length) {
    level = 'poor';
    tone = 'broken';
    first = `Too slow for the typical visitor: ${andJoin(poor.map((k, i) => phrase(data, k, i, 'poor')))}.`;
  } else if (mid.length) {
    level = 'mid';
    tone = 'warn';
    first = `Slower than Google’s good range for the typical visitor: ${andJoin(mid.map((k, i) => phrase(data, k, i, 'good')))}.`;
  } else {
    first = few.length
      ? 'Fast for the typical visitor on the measures we can judge.'
      : 'Fast for the typical visitor. All five measures are in Google’s good range.';
  }
  return { ...base, level, tone, lines: [first, based, fewLine].filter(Boolean) };
}

// --------------------------------------------------------------- items ---

/**
 * [removed when published: a note that named a real site or a private business detail]
 * (sketches) are estimates — the answer names them in `estimated`. Such a number is said "about N … (estimated)",
 * never as a count; every other figure on the page stays exact.
 */
export const estimatedIn = (data, field) => Array.isArray(data?.estimated) && data.estimated.includes(field);
export const visitsText = (n, est) => `${est ? 'about ' : ''}${fullCount(n)} ${plural(n, 'visit', 'visits')}${est ? ' (estimated)' : ''}`;

const pathPhrase = (path) => (path === '/' ? 'your home page (/)' : path);

function pageItem(data, verdict) {
  const i = startPageIndex(data);
  if (i < 0) return null;
  const p = data.slowPages[i];
  const flagged = (Number(p.poor) / Number(p.n)) * 100 >= SLOW_TAIL_SHARE;
  const { keys, over } = mostOften(p.overLine);
  let most = '';
  if (keys.length === 1) {
    const k = keys[0];
    most = ` Most often ${MOST[k](limitText(k, 'poor'))} (${fullCount(over[k])} of the ${fullCount(p.poor)}). ${ITEM[k][1]}`;
  } else if (keys.length > 1) {
    most = ` Most often ${andJoin(keys.map((k) => `the ${VITAL_NOUNS[k]}`))} crossed Google’s poor line (${fullCount(over[keys[0]])} each of the ${fullCount(p.poor)}).`;
  }
  const pagesEst = estimatedIn(data, 'slowPages.visits');
  const visits = p.visits != null ? `, in ${visitsText(p.visits, pagesEst)}` : '';
  const title = flagged ? `Start with ${pathPhrase(p.path)}.` : `If you want to go further, start with ${pathPhrase(p.path)}.`;
  const body = `${fullCount(p.poor)} of its ${fullCount(p.n)} measured loads were poor (${shareText(p.poor, p.n)})${visits}.${most}`;
  const id = `health:page:${p.path}`;
  return {
    id,
    stableKey: id,
    severity: flagged ? 'warn' : 'info',
    // The bridge from a green verdict to an amber item, so a fast site with a
    // page to fix does not read as a contradiction.
    ...(flagged && verdict.level === 'good' ? { lead: 'Some loads were still poor.' } : {}),
    title,
    body,
    text: `${title} ${body}`,
    page: p.path,
    metric: { name: 'Poor loads', value: Number(p.poor) },
    detail: [
      { name: 'Page', value: p.path },
      { name: 'Measured loads', value: Number(p.n) },
      { name: 'Poor loads', value: Number(p.poor) },
      ...(p.visits != null ? [{ name: pagesEst ? 'Visits (estimated)' : 'Visits', value: Number(p.visits) }] : []),
      ...(keys.length ? [{ name: 'Most often', value: keys.map((k) => cap1(VITAL_NOUNS[k])).join(', ') }] : []),
    ],
  };
}

function vitalItem(data, key, rate) {
  const which = rate === 'poor' ? 'poor' : 'good';
  const value = Number(data.vitals[key]);
  const n = nOf(data, key);
  const text = `${ITEM[key][0]}: ${vitalText(key, value)} on ${fullCount(n)} page loads (${which} is ${which === 'good' ? 'under' : 'over'} ${limitText(key, which)}). ${ITEM[key][1]}`;
  return {
    id: `health:vital:${key}`,
    stableKey: `health:vital:${VITAL_LIMITS[key].label}`,
    severity: RATE_SEVERITY[rate],
    title: null,
    body: text,
    text,
    metric: { name: `${VITAL_NAMES[key]} (typical visitor)`, value },
    detail: [
      { name: 'Typical visitor', value: vitalText(key, value) },
      { name: 'Good under', value: limitText(key, 'good') },
      { name: 'Poor over', value: limitText(key, 'poor') },
      { name: 'Page loads', value: n },
    ],
  };
}

/**
 * @typedef {{ id: string, stableKey: string, severity: string, lead?: string, title: string | null,
 *   body: string, text: string, page?: string, metric: { name: string, value: number },
 *   detail: Array<{ name: string, value: any }> }} HealthItem
 */

/**
 * What to fix first, in order: the page to start with, then poor measures, then measures that need work.
 * @param {any} data
 * @returns {HealthItem[]}
 */
export function healthItems(data) {
  if (!data) return [];
  const verdict = healthVerdict(data);
  if (verdict.level === 'none' || verdict.level === 'few') return [];
  const page = pageItem(data, verdict);
  return [
    ...(page ? [page] : []),
    ...verdict.poor.map((k) => vitalItem(data, k, 'poor')),
    ...verdict.mid.map((k) => vitalItem(data, k, 'mid')),
  ];
}
