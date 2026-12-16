/**
 * DECISION 7'S CONDITION, MET (crawler S13).
 *
 * The copy table holds threshold and judgement rows back "until the fixture
 * harness scores them". These are the threshold rows it has: each proved on a
 * crawler corpus page where it fires and one where it stays silent, and read
 * back out of the crawler's database through both of its entry points. A list
 * rather than a rule, so opening one is a decision someone made here; and
 * `rendersInRoom` still shows one only on a crawl whose own build verdict
 * lists it, so a crawl with no verdict never shows any of them.
 *
 * Its own module, beside copy-table.js rather than inside it: each pillar's
 * verify-or-cut slice (crawler S13, S14, S48, S49) adds its proved thresholds
 * here, and copy-table.js sits at the folder's 500-line ceiling.
 *
 * Crawler S48 adds the Content pillar's, and its two JUDGEMENT rows too: the
 * language of a page's title and description, and of its main text, which the
 * harness scores on the same terms as a threshold. Four of the rows were proved
 * by earlier slices (thin-content, hard-to-read, readability-difficult and the
 * main-text language); S48's crawler test reads all of them back out of the
 * database through both entry points before this list opens them.
 */
export const HARNESS_SCORED = new Set([
  // Reach (crawler S13).
  'high-crawl-depth', 'near-orphan-page', 'robots-txt-too-large', 'sitemap-too-large', 'sitemap-too-many-urls',
  'sitemap-lastmod-not-credible', 'sitemap-lastmod-in-future', 'sitemap-lastmod-behind-page',
  // Index (crawler S14): two address lengths, a parameter count, two text
  // similarities and a sampled rate.
  'url-too-long', 'url-over-115-chars', 'url-many-params', 'near-duplicate-content',
  'variant-duplicate-trailing-slash', 'variant-duplicate-case', 'variant-duplicate-query',
  'sitemap-family-mostly-non-indexable',
  // Content (crawler S48): lengths, counts and scores, then the two judgements.
  'title-too-short', 'title-too-long', 'meta-description-too-short', 'meta-description-too-long', 'h1-too-long',
  'h2-too-long', 'missing-h2', 'h2-multiple', 'thin-content', 'huge-page', 'hard-to-read', 'readability-difficult',
  'semantically-similar', 'alt-text-over-100', 'og-title-too-long', 'og-description-too-long',
  'high-external-outlinks', 'high-internal-outlinks',
  'declared-language-mismatch', 'main-content-language-mismatch',
  // Experience (crawler S49): times, sizes, counts, a lifetime and two ratios.
  // Two were proved by crawler S7 (the 2 MB page and the 2 MB file); S49's
  // crawler tests read both back out of the database through both entry
  // points before this list opens them.
  'slow-page', 'slow-response', 'large-page', 'no-compression', 'html-over-2mb', 'resource-over-2mb',
  'hsts-max-age-too-short', 'charset-not-first', 'third-party-scripts-heavy', 'excessive-dom-size', 'image-oversized',
  'a11y-low-contrast', 'a11y-link-not-distinguishable', 'a11y-viewport-zoom-limited',
]);
