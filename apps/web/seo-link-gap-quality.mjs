// SEO wave 4, unit A — THE QUALITY OF ONE SITE IN THE LINK GAP, read from the
// reply the link-gap check already buys (nothing more is bought for it).
//
// Each row of the data source's domain_intersection reply holds one entry per
// rival the site links to, and each entry carries the site's `rank` and
// `backlinks_spam_score` (documented fields of those items). We keep the
// HIGHEST spam score across a site's entries, the worst reading, so a site
// never looks cleaner than one of its own entries says, and the highest rank.
// No number means no score: null, never 0.
//
// Kept out of seo-client.mjs (over the 500-line limit already). The weekly
// batch's copy is linkGapQuality in lib/dataforseo-link-gap.ts; both are
// pinned by tests/seo-w4-link-gap-spam.test.ts.

const most = (entries, key) => {
  const nums = entries.map((e) => e?.[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
  return nums.length === 0 ? null : Math.max(...nums);
};

/** `{ spam, rank }` for one linking site, from its per-rival entries. */
export function linkGapQuality(entries) {
  const list = Array.isArray(entries) ? entries : [];
  return { spam: most(list, 'backlinks_spam_score'), rank: most(list, 'rank') };
}
