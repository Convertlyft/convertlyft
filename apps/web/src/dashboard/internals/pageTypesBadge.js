// The sidebar's Page types badge: its count and how a screen reader hears it (PT8).
//
// Kept apart from pageTypesCopy.js on purpose: the sidebar is in the dashboard's entry chunk, and
// importing the room's whole vocabulary there (the why line's facts with it) moved every word of the
// room into that chunk. pageTypesCopy.js re-exports badgeLabel, so the room's words still live in one
// place to read.

/** The sidebar badge, as a screen reader hears it: the full number and its window. */
export const badgeLabel = (x) => (x === 1
  ? '1 page with visits in the last 30 days needs you'
  : `${x.toLocaleString('en-US')} pages with visits in the last 30 days need you`);

/** The badge's count: the read's, less the pages it names that the room has answered since. */
export function badgeCountOf(badge, answers) {
  const n = Number.isInteger(badge?.needsYou) ? badge.needsYou : 0;
  const named = Array.isArray(badge?.paths) ? badge.paths : [];
  return Math.max(0, n - named.filter((p) => answers?.[p]).length);
}
