// The sidebar's Errors badge: its text and how a screen reader hears it (Q9).
//
// Kept apart from errorsCopy.js and errorsList.js on purpose, as pageTypesBadge.js is: the sidebar is in
// the dashboard's entry chunk, and importing one function from each put both whole modules there (CVL-693,
// scripts/ci/bundle-budget.mjs). Both re-export what is theirs, so the room's words still read in one place.

/** A count in full, the owner's en-US format: 3,545. Anything that is not a number is left as it is. */
export const full = (n) => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-US') : n);

/** The sidebar badge, as a screen reader hears it (Q9): the full number, however the badge caps it. */
export const needsYouLabel = (n) => (n === 1 ? '1 needs you' : `${full(n)} need you`);

/** The sidebar badge: the number up to 99, then "99+" — its accessible label carries the full number. */
export const badgeText = (n) => (n > 99 ? '99+' : full(n));
