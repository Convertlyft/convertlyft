/**
 * P9 — GOOGLE'S LIGHTHOUSE ON ONE PAGE, IN THE ROOM'S WORDS.
 *
 * The door (seo-audit-lighthouse.mjs) hands back Google's four category scores
 * and five lab metrics for one page, run when the owner pressed. This file is
 * the words and the bands, pure, so the drawer only lays them out.
 *
 * THE BANDS ARE GOOGLE'S OWN, not ours: a Lighthouse score of 90–100 is good,
 * 50–89 needs improvement, 0–49 is poor. Green, amber and red follow the voice
 * law (win, leak, broken), and the word travels beside the colour every time.
 *
 * A LAB LOAD, SAID AS ONE. Lighthouse loads the page once, on Google's machine,
 * on a simulated phone or computer. It is not what visitors experienced, and
 * the caption says so in the same breath as the date.
 */
import { siteCaption } from './labels.js';

/** The door, relative to the app, as every /seo/* read. */
export const LIGHTHOUSE_DOOR = '/seo/audit/lighthouse';

/** Phone first: Google ranks the phone version of a page. */
export const STRATEGIES = Object.freeze([
  { key: 'mobile', label: 'Phone', device: 'a simulated phone' },
  { key: 'desktop', label: 'Computer', device: 'a simulated computer' },
]);

/** Google's four categories, in Google's order and Google's names. */
export const SCORE_ROWS = Object.freeze([
  { key: 'performance', label: 'Performance' },
  { key: 'accessibility', label: 'Accessibility' },
  { key: 'bestPractices', label: 'Best practices' },
  { key: 'seo', label: 'SEO' },
]);

/** The lab metrics, plain name first and Google's name after it. */
export const LAB_ROWS = Object.freeze([
  { key: 'lcpMs', label: 'Main content shows', name: 'Largest contentful paint' },
  { key: 'fcpMs', label: 'First content shows', name: 'First contentful paint' },
  { key: 'tbtMs', label: 'Page is blocked from responding', name: 'Total blocking time' },
  { key: 'cls', label: 'Layout moves while loading', name: 'Cumulative layout shift' },
  { key: 'ttfbMs', label: 'Server answers', name: 'Server response time' },
]);

/** Each band's word and the severity it is drawn in (internals/severity.js). */
export const BANDS = Object.freeze({
  good: { word: 'Good', tone: 'win' },
  'needs-work': { word: 'Needs work', tone: 'warn' },
  poor: { word: 'Poor', tone: 'broken' },
});

/** Google's band for a 0–100 score; null for a score Google did not give. */
export function scoreBand(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (value >= 90) return 'good';
  if (value >= 50) return 'needs-work';
  return 'poor';
}

/** One lab metric as text: seconds from a second up, a two-place shift, or "not measured". */
export function labValue(key, value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 'not measured';
  if (key === 'cls') return value.toFixed(2);
  if (value >= 1000) return `${(value / 1000).toFixed(1)} s`;
  return `${Math.round(value).toLocaleString('en-US')} ms`;
}

/** The query for one page's test. */
export function lighthouseQuery({ ws, run, url, strategy = 'mobile' }) {
  return new URLSearchParams({ ws, run, url, strategy }).toString();
}

/** When, by what, on which device, and what it is not. */
export function lighthouseCaption(answer) {
  const device = STRATEGIES.find((s) => s.key === answer?.strategy)?.device ?? STRATEGIES[0].device;
  const when = answer?.fetchedAt ? `Measured ${siteCaption(answer.fetchedAt)}` : 'Measured just now';
  return `${when} by Google’s Lighthouse: one load on ${device}, in Google’s lab — not your visitors’ own timings.`;
}

/** A refusal, as the door's own sentence when it gave one. */
export function lighthouseRefusal(status, body) {
  if (typeof body?.reason === 'string' && body.reason) return body.reason;
  if (status === 404) return 'This crawl is not one of this site’s, so the page was not tested.';
  return 'The speed test did not run just now, so there is no result. Nothing about the page was concluded from that.';
}
