// CVL-461 S43 — the pace the crawler read the site at, said on the scan line only when it was the verified owner's
// faster one (the crawler's own health, stored as summary.pace by seo-audit-poll.mjs). Nothing said otherwise.

/** "Verified site: faster pace", or null. */
export function paceWords(summary) {
  const p = summary?.pace;
  return p?.mode === 'adaptive' && p.verifiedOwner === true ? 'Verified site: faster pace' : null;
}
