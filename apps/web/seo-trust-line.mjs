// CVL-461 S25 — HOW SURE, ONE LINE ON EVERY SURFACE. The crawler's build verdict carries what its frozen real-page set
// measured for each finding type (spider build-verdict.ts realPages: labelled pages, their sites, the share right);
// the issue card, cvl_seo_audit, the XLSX and the shared report all say it with this one function, word for word.

// CVL-890 (owner, 13 Nov 2026): plain words. The line no longer names the set the figure comes from ("our labelled
// real-page test set"): "we tested" says whose figure it is. The share is of the pages the check FLAGGED (how often a
// flag was a real problem), out of all the labelled pages it was run on, so the sentence says "when this check flagged
// a problem" (owner, Q-890-precision-wording; review of #2534).
import { CRAWL_NOTE_ROWS } from './src/dashboard/seo/crawl-note-issue-types.js';

/** "When this check flagged a problem on the 53 real pages we tested (from 41 sites), it was right 98% of the time.",
 *  or "We have not tested this check …";
 *  null when the crawl carries no real-page measures at all (no build verdict, or stored while seo_trust_line was off). */
export function trustLine(issueId, crawler) {
  if (!crawler?.realPages || typeof crawler.realPages !== 'object') return null;
  // CVL-890: a note about the crawl itself (it stopped early, part of its checking was off) is not a check of the site.
  if (Object.hasOwn(CRAWL_NOTE_ROWS, String(issueId ?? ''))) return null;
  const m = crawler.realPages[String(issueId ?? '')];
  if (!m || !(Number(m.pages) > 0) || typeof m.right !== 'number') return 'We have not tested this check on real pages yet.';
  const n = (v) => Number(v).toLocaleString('en');
  return `When this check flagged a problem on the ${n(m.pages)} real ${m.pages === 1 ? 'page' : 'pages'} we tested (from ${n(m.sites)} ${m.sites === 1 ? 'site' : 'sites'}), it was right ${Math.round(m.right * 100)}% of the time.`;
}

/** cvl_seo_audit's one sentence for its whole list (seo-audit-view.ts not_measured): said once, not once per issue. */
export const NOT_MEASURED_LISTED = 'Where a listed issue has no how_sure, we have not tested that check on real pages yet.';

/** Whether the crawl's build measured this type on real pages (else its line is "We have not tested this check …"). */
export const trustMeasured = (issueId, crawler) => {
  const m = crawler?.realPages?.[String(issueId ?? '')];
  return Boolean(m) && Number(m.pages) > 0 && typeof m.right === 'number';
};
