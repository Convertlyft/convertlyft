// CVL-461 S45 — "312 pages unchanged since the last scan": the pages the crawler did not download again because the
// site said they had not changed (and that a full read of some of them confirmed). Stored as summary.unchanged by
// seo-audit-poll.mjs from the crawler's own counts; nothing said when it did not record any.

/** The scan line's unchanged words, or null. */
export function unchangedWords(summary) {
  const u = summary?.unchanged;
  if (!u || !Number.isInteger(u.pages)) return null;
  const n = u.pages.toLocaleString('en-US');
  // Nothing to say about 0 pages, unless the site was caught out (#1612 review).
  if (u.pages === 0) return u.distrusted ? 'Pages read in full: your site said a changed page was unchanged' : null;
  const line = `${n} ${u.pages === 1 ? 'page' : 'pages'} unchanged since the last scan`;
  return u.distrusted ? `${line} (your site said a changed page was unchanged, so the rest were read in full)` : line;
}
