/**
 * S27 — EVERY SENTENCE A CHANGE ALERT CAN SAY, IN ONE FILE, so the claims
 * boundary is one read and the banned-copy gate reads it (it scans this
 * package since S27; it did not, which was defect 17).
 *
 * CRAWL STATE AND NOTHING ELSE (the epic's Q18, DESIGN.md D10). A change alert
 * says what one crawl saw and the crawl before it did not, or the other way
 * round, and names both crawls by their dates:
 *
 *   "No longer detected on 3 pages on the 5 Oct crawl."
 *   "Detected again on 1 page on the 5 Oct crawl."
 *
 * Never a metric delta, never a "because" — the crawl cannot see why a page
 * changed, and an owner told that a finding went away as a result of his work
 * has been told a result nobody measured — and never a date something will be
 * checked again. "Fixed" and "regressed" are this file's names for the cases,
 * not words an owner reads: a finding the crawl stopped seeing may have been
 * fixed, moved, or hidden by a change elsewhere, and the sentence says only
 * which of those the crawl can vouch for, which is none.
 *
 * THE ROW HOLDS NO PROSE (migration 0214). Composition happens here, at read
 * time, from the change, the page count and the two crawls' own dates, so a
 * wording fix reaches last week's alerts too.
 */
import { dayLabel } from './alert-copy';

export type SeoChange = 'detected' | 'detected_again' | 'no_longer_detected';

/* [removed when published: a note that named a real site or a private business detail]
 *  src/data/finding-changes.ts RefusalCode), and this side's own two. */
export type NotComparedCode =
  | 'same-run' | 'order' | 'not-done' | 'different-site' | 'list-run' | 'free-scan' | 'credentialed'
  | 'mixed-stamps' | 'url-identity' | 'catalogue-unrecorded'
  | 'unproven' | 'gone';

const pages = (n: number): string => `${Number(n).toLocaleString('en-US')} ${n === 1 ? 'page' : 'pages'}`;

/** "5 Oct", from a timestamp or a date, by hand (alert-copy's dayLabel), so a
 *  stale read names the crawl's real day. */
export function crawlDay(at: string): string {
  return dayLabel(String(at).slice(0, 10));
}

/**
 * One kind of change on one finding type, in crawl-state words.
 *
 * `onDay` is the later crawl's day, `baseDay` the earlier one's. A first
 * detection names both crawls: the word alone would not say that the crawl
 * before looked and did not see it, which is the whole of what makes it a
 * change.
 */
export function changeSentence(change: SeoChange, n: number, onDay: string, baseDay: string): string {
  switch (change) {
    case 'no_longer_detected':
      return `No longer detected on ${pages(n)} on the ${onDay} crawl.`;
    case 'detected_again':
      return `Detected again on ${pages(n)} on the ${onDay} crawl.`;
    case 'detected':
      return `Detected on ${pages(n)} on the ${onDay} crawl, and not on the ${baseDay} crawl.`;
  }
}

/** The heading over a compared crawl's changes. */
export function comparedHeading(onDay: string, baseDay: string): string {
  return `The ${onDay} crawl, compared with the ${baseDay} crawl`;
}

/** Compared, and no finding moved. Said, rather than left blank: the
 *  comparison was made, which an empty card would not tell anyone. */
export function nothingChangedSentence(baseDay: string): string {
  return `No issue was detected, detected again or no longer detected on the pages both this crawl and the ${baseDay} crawl retrieved.`;
}

/** Why two crawls were not compared, as a statement about the crawls. */
export function notComparedSentence(code: string, baseDay: string): string {
  const head = `Not compared with the ${baseDay} crawl:`;
  switch (code as NotComparedCode) {
    case 'url-identity':
      return `${head} the two crawls recorded page addresses in different ways, so the same page could read as two.`;
    case 'mixed-stamps':
      return `${head} one of them was finished by a different version of the crawler than the one that started it.`;
    case 'catalogue-unrecorded':
      return `${head} one of them was checked against an older list of checks that it did not record.`;
    case 'unproven':
      return `${head} one of them did not record which checks its crawler had proven.`;
    case 'gone':
      return `${head} the crawler no longer holds one of the two.`;
    case 'different-site':
      return `${head} the two crawls started from different addresses.`;
    case 'not-done':
      return `${head} one of the two did not finish.`;
    default:
      return `${head} the two are not crawls of the site that can be set side by side.`;
  }
}

/** Finding types whose checks look for something else on one crawl than on
 *  the other: neither crawl's answer for them is a change. */
export function typesNotComparedSentence(n: number): string {
  return n === 1
    ? '1 kind of issue was not compared: what its check looks for is not the same on the two crawls.'
    : `${n.toLocaleString('en-US')} kinds of issue were not compared: what their checks look for is not the same on the two crawls.`;
}

/** More changes than were recorded. */
export function truncatedSentence(recorded: number): string {
  return `There were more changes than are listed here: the first ${recorded.toLocaleString('en-US')} were recorded.`;
}

/** Under the first addresses of a change: how many pages it is on beyond them. */
export function morePagesLabel(n: number): string {
  return `and ${n.toLocaleString('en-US')} more ${n === 1 ? 'page' : 'pages'}`;
}

/** Changes on finding types this room does not show yet (the copy table's
 *  and the build's gates, as for findings). Counted, never named. */
export function withheldSentence(n: number): string {
  return n === 1
    ? '1 more change is on a kind of issue not shown here yet.'
    : `${n.toLocaleString('en-US')} more changes are on kinds of issue not shown here yet.`;
}

/**
 * CVL-444 S20 — THE SPLIT HISTORY (seo_alerts_split). The crawler re-read the earlier crawl's stored page with the
 * later crawl's checks, so it can vouch for one thing more than crawl state: whether the PAGE changed. Only a change
 * it attributed to the page sits under "You fixed" or "New"; our own check updates are counted apart and never
 * credited. An alert stored before the crawler said (no cause) stays where it always was.
 */
export type SplitSection = 'gone' | 'new' | 'varies'; // CVL-461 S21: 'varies' — between crawls, neither fixed nor new
export function splitSectionHeading(section: SplitSection): string {
  return section === 'gone' ? 'You fixed' : section === 'varies' ? 'Varies between crawls' : 'New';
}
/** Findings that moved because WE updated a check: re-read on the old bytes, so neither fixed nor new. */
export function checkerUpdatedSentence(n: number, onDay: string): string {
  return `We updated a check: ${Number(n).toLocaleString('en-US')} ${n === 1 ? 'finding' : 'findings'} re-read on the ${onDay} crawl. They are not counted as fixed or new.`;
}
/** Changes on a check we updated that the stored page could not settle. */
export function checkerUnverifiedSentence(n: number): string {
  return `${Number(n).toLocaleString('en-US')} ${n === 1 ? 'change on a check we updated is' : 'changes on checks we updated are'} not verified: the stored page could not show whether the site changed.`;
}
