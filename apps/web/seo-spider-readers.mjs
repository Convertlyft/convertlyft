// The crawler's analysis, read BY NAME into what this app stores: the link
// graph (S37) and the templates (S18). Pure readers, no request: moved out of
// seo-spider-client.mjs whole and unchanged when S27 needed a line there and
// that file sat at the 500-line ceiling seo-money-boundary.test.ts holds every
// seo-*.mjs to (the client is a transport). seo-spider-client.mjs re-exports
// both, so every importer reads them where it always did.

/**
 * THE LINK GRAPH OUT OF THE CRAWLER'S ANALYSIS (S37).
 *
 * `/api/crawl/status` re-sends the whole analysis blob on every poll and the
 * room reads almost none of it, so what this app stores is a list somebody
 * chose — taken by NAME, never by spreading the blob. Both writers of the
 * `native-1` contract call this: the poll, and the free-scan claim. The first
 * one keeping only half the contract is exactly how a claimed scan opened the
 * same room with a block silently absent.
 *
 * Null for a crawl with no analysis yet, which is not a site with no links.
 *
 * `inlinks` and `pagerank` arrive as plain objects because the crawler's own
 * route converts its Maps on the way out; `JSON.stringify` turns a Map
 * into `{}`, and that is how these were empty for as long as anyone looked.
 */
export function linkGraphOf(analysis) {
  if (!analysis) return null;
  return {
    // CVL-872 S6 — HOW MANY pages link to each page, not which. Every reader takes only the count (the room's read,
    // the export's total, cvl_site_pages); the link graph was 12.7 of the 13.0 MB of the largest stored 500-page crawl (CVL-616).
    inlinks: Object.fromEntries(Object.entries(analysis.inlinks ?? {}).map(([url, from]) => [url, Array.isArray(from) ? from.length : Number(from) || 0])),
    pagerank: analysis.pagerank ?? {},
    orphans: Array.isArray(analysis.orphans) ? analysis.orphans : [],
    orphansUnverified: Array.isArray(analysis.orphansUnverified) ? analysis.orphansUnverified : [],
    /** Whether an orphan claim is supportable on this crawl at all. */
    orphanEvidence: analysis.orphanEvidence ?? null,
  };
}

/**
 * THE TEMPLATES OUT OF THE CRAWLER'S ANALYSIS (S18).
 *
 * The crawler groups pages that share a URL pattern AND a page structure into
 * templates, and rolls its findings up per template: a finding on nearly
 * every page of one layout is one fix in the layout. Taken by NAME, like the
 * link graph above, and called by both writers of `native-1` for the same
 * reason.
 *
 * `templateIssues: null` is the crawler DECLINING to judge a template with too
 * few pages; `[]` is a judgement that nothing reached the bar. The two are kept
 * apart all the way to the screen. `minPages` and `share` are the bar the
 * crawl was judged against, stored with it so the room never hardcodes a
 * threshold that could drift from the crawler's.
 *
 * Null for a crawl whose crawler predates templates, which is not a site with
 * no layouts.
 */
export function templatesOf(analysis) {
  const rollup = analysis?.templateRollup;
  if (!rollup || !Array.isArray(rollup.templates)) return null;
  return {
    minPages: typeof rollup.minPages === 'number' ? rollup.minPages : null,
    share: typeof rollup.share === 'number' ? rollup.share : null,
    list: rollup.templates.map((t) => ({
      id: String(t?.id ?? ''),
      urlPattern: String(t?.urlPattern ?? ''),
      pages: Number(t?.pages ?? 0),
      examples: Array.isArray(t?.examples) ? t.examples.slice(0, 3).map(String) : [],
      templateIssues: Array.isArray(t?.templateIssues)
        ? t.templateIssues.map((i) => ({
            issueId: String(i?.issueId ?? ''),
            severity: String(i?.severity ?? ''),
            pages: Number(i?.pages ?? 0),
          }))
        : null,
    })),
  };
}
