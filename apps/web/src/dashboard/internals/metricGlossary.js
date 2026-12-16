// WHAT A SPEED TERM MEANS, IN PLAIN WORDS (owner decision 2026-10-04: "Keep FCP,
// LCP, TTFB with a small tooltip to explain what it means").
//
// The weekly check names a speed measure by its short name: health.vital-poor
// (packages/db/src/insight/rules-health.ts) writes `${metric.toUpperCase()} is
// bad for N% of loads` for every metric ANALYTICS_SQL rates good / mid / poor
// (live-sql.mjs `vitalsRatings`): lcp, inp, cls, fcp, ttfb. Each gets one
// definition here, used wherever the dashboard shows the term.
//
// The "bad" sentence is built from VITAL_LIMITS, never typed: its `poor` value
// is the bound ANALYTICS_SQL counts a load as poor by, and
// tests/metric-tooltips.test.ts fails the day the two disagree. Pure: no JSX.

// Google's published limits — single owner (healthReport.js re-exports them). Here, not in
// healthReport.js, so Home's tooltips do not pull the Site health report into the dashboard's first
// load (CVL-693). `label` and `fmt` are the codes and formats the older readers (stable keys, metric
// names) were built on.
const secs = (v) => `${(v / 1000).toFixed(2)}s`;
const ms = (v) => `${Math.round(v)}ms`;
export const VITAL_LIMITS = {
  lcp: { good: 2500, poor: 4000, label: 'LCP', fmt: secs },
  inp: { good: 200, poor: 500, label: 'INP', fmt: ms },
  cls: { good: 0.1, poor: 0.25, label: 'CLS', fmt: (v) => Number(v).toFixed(2) },
  fcp: { good: 1800, poor: 3000, label: 'FCP', fmt: secs },
  ttfb: { good: 800, poor: 1800, label: 'TTFB', fmt: ms },
};

/** What each short name stands for and measures. `key` is the payload's metric key. */
const TERMS = {
  FCP: { key: 'fcp', name: 'First Contentful Paint', what: 'how long until the first text or image shows on the screen' },
  LCP: { key: 'lcp', name: 'Largest Contentful Paint', what: 'how long until the main part of the page shows, usually the biggest image or headline' },
  TTFB: { key: 'ttfb', name: 'Time to First Byte', what: 'how long the server takes to start answering after the browser asks for the page' },
  INP: { key: 'inp', name: 'Interaction to Next Paint', what: 'how long the page takes to react after someone taps, clicks or types' },
  CLS: { key: 'cls', name: 'Cumulative Layout Shift', what: 'how much the page jumps around while it loads' },
};

/** The bound a load is counted bad above, in the metric's own unit (CLS is a score, the rest milliseconds). */
function badLine(key) {
  const poor = VITAL_LIMITS[key].poor;
  return key === 'cls'
    ? `We count a load as bad when its shift score is above ${poor}.`
    : `We count a load as bad when this takes more than ${poor / 1000} seconds.`;
}

/** Short name → the sentence its tooltip shows. */
export const GLOSSARY = Object.fromEntries(
  Object.entries(TERMS).map(([abbr, t]) => [abbr, `${t.name}: ${t.what}. ${badLine(t.key)}`]),
);

const TERM_RE = new RegExp(`\\b(${Object.keys(GLOSSARY).join('|')})\\b`, 'g');
// A match touching one of these is part of a path, file name, address or
// identifier ("/FCP-guide", "LCP.png", "?m=CLS"), not a word an owner reads.
const JOINED_BEFORE = /[\w/.\-#?=&%@:]/;
const JOINED_AFTER = /^([\w/\-@]|\.\w)/;

/**
 * A sentence cut into its terms and the words between them, in order. Joining
 * the parts gives the input back unchanged; only an exact, upper-case,
 * stand-alone short name is a term.
 * @param {string | null | undefined} text
 * @returns {Array<{ text: string } | { term: string }>}
 */
export function splitTerms(text) {
  const s = text == null ? '' : String(text);
  const out = [];
  let last = 0;
  for (const m of s.matchAll(TERM_RE)) {
    const at = m.index;
    const end = at + m[0].length;
    if ((at > 0 && JOINED_BEFORE.test(s[at - 1])) || JOINED_AFTER.test(s.slice(end, end + 2))) continue;
    if (at > last) out.push({ text: s.slice(last, at) });
    out.push({ term: m[0] });
    last = end;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}
