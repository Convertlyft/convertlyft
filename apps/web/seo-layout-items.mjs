// CVL-461 S12 — ONE FIX PER LAYOUT. The crawler rolls its findings up per template (summary.templates, the
// TEMPLATE_SHARE rollup): a finding on nearly every page built from one layout lives in that layout, and is one fix
// there. 43% of stored rows are such findings (A2), yet "one fix in a layout covers N pages" was said only on the
// shared report. This reads, per finding, the layout it is template-wide in — the largest one when several — so Site
// audit and the MCP can say "Fix once in your <layout> layout: affects <N> pages". Plain ESM: the SEO server, the
// MCP and the room read it alike. Behind seo_layout_items (default OFF).
export const LAYOUT_ITEMS_FLAG = 'seo_layout_items';

/** `/products/{slug}` → `/products/…`, as the room labels a layout (page-templates.js patternLabel). */
export const layoutLabel = (pattern) => String(pattern ?? '').replace(/\{(slug|n)\}/g, '…');

/**
 * issueId → { pattern, label, pages, layoutPages, example } for every finding the crawl judged template-wide; a
 * template the crawler declined to judge (`templateIssues: null`, too few pages) says nothing. `pages` is how many of
 * that layout's pages carry it, `layoutPages` how many pages the layout has.
 */
export function layoutsByIssue(templates) {
  const out = new Map();
  for (const t of Array.isArray(templates?.list) ? templates.list : []) {
    if (!Array.isArray(t?.templateIssues)) continue;
    for (const i of t.templateIssues) {
      const id = String(i?.issueId ?? '');
      const pages = Number(i?.pages ?? 0);
      if (!id || pages <= 0) continue;
      const had = out.get(id);
      if (had && had.pages >= pages) continue;
      const pattern = String(t?.urlPattern ?? '');
      out.set(id, { id: String(t?.id ?? pattern), pattern, label: layoutLabel(pattern), pages, layoutPages: Number(t?.pages ?? 0),
        example: Array.isArray(t?.examples) && t.examples.length ? String(t.examples[0]) : null });
    }
  }
  return out;
}

/**
 * The owner's line for a finding's layout. `shown` is the finding's own count as the screen shows it (after set-aside,
 * a re-check, a page-type filter): the layout's crawl-time count never claims more pages than that.
 */
export const layoutLine = (l, shown = null) => {
  const pages = Number.isFinite(Number(shown)) && shown !== null ? Math.min(l.pages, Number(shown)) : l.pages;
  return `Fix once in your ${l.label || 'shared'} layout: affects ${pages} ${pages === 1 ? 'page' : 'pages'}`;
};
