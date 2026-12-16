import { copyFor, rendersInRoom } from './copy-table';

/**
 * PAGES THAT SHARE A LAYOUT, AND THE FINDINGS THAT ARE THE LAYOUT'S (S18).
 *
 * The crawler groups pages that share an address pattern AND a page structure
 * into templates, and rolls its findings up per template: a finding on nearly
 * every page built from one layout almost certainly lives in the layout, and
 * is one fix there rather than one fix per page. This reads that rollup the
 * way the room reads everything else.
 *
 * THREE RULES, each one there because the obvious version is wrong:
 *
 *   A DECLINE IS NOT A CLEAN RESULT. The crawler does not judge a template
 *   with too few pages — "nine in ten of three pages" says nothing about a
 *   layout — and sends `templateIssues: null` for it. Those are COUNTED here
 *   and the screen says they were not judged; they never read as layouts with
 *   no problems.
 *
 *   THE SAME TWO GATES AS EVERY FINDING. A template's finding is shown only
 *   when its type clears the copy table and the crawler build's own verdict
 *   (`rendersInRoom`). Anything else is counted as not shown, exactly as the
 *   findings list counts it — never printed under its internal id.
 *
 *   THE BAR TRAVELS WITH THE CRAWL. `minPages` and `share` are what this crawl
 *   was judged against, stored beside it. Nothing here hardcodes a threshold
 *   that could drift from the crawler's; a crawl that did not say is rendered
 *   without the number rather than with a guess.
 *
 * Null for a crawl that carries no templates — a crawler from before S18, or a
 * crawl that read no page with a body — which is not a site with no layouts.
 */
export function templateRollup(templates, crawler) {
  const list = Array.isArray(templates?.list) ? templates.list : null;
  if (!list || list.length === 0) return null;
  const judged = [];
  let declined = 0;
  let declinedPages = 0;
  for (const t of list) {
    const pages = Number(t?.pages ?? 0);
    if (!Array.isArray(t?.templateIssues)) {
      declined += 1;
      declinedPages += pages;
      continue;
    }
    const issues = [];
    let withheld = 0;
    for (const issue of t.templateIssues) {
      const id = String(issue?.issueId ?? '');
      const copy = id ? copyFor(id) : undefined;
      if (!copy || !rendersInRoom(id, crawler)) {
        withheld += 1;
        continue;
      }
      issues.push({ id, title: copy.title, howToFix: copy.howToFix, pages: Number(issue?.pages ?? 0) });
    }
    judged.push({
      id: String(t?.id ?? ''),
      label: patternLabel(String(t?.urlPattern ?? '')),
      pages,
      example: Array.isArray(t?.examples) && t.examples.length > 0 ? String(t.examples[0]) : null,
      issues,
      withheld,
    });
  }
  // TWO LAYOUTS, ONE ADDRESS PATTERN — the crawler's whole reason for
  // clustering by structure, and the case where the pattern alone names both
  // the same ("/blog/…" for the posts and the category pages). The crawler's
  // own layout number goes on the label exactly then, so two headings never
  // read as one layout saying two things.
  const perLabel = new Map();
  for (const t of judged) perLabel.set(t.label, (perLabel.get(t.label) ?? 0) + 1);
  for (const t of judged) {
    const layout = /#(\d+)$/.exec(t.id)?.[1];
    if (perLabel.get(t.label) > 1 && layout) t.label = `${t.label} (layout ${layout})`;
  }
  // The layouts with something to fix first, then the biggest.
  judged.sort((a, b) => b.issues.length - a.issues.length || b.pages - a.pages || a.id.localeCompare(b.id));
  return {
    judged,
    declined,
    declinedPages,
    minPages: typeof templates?.minPages === 'number' ? templates.minPages : null,
    sharePercent: typeof templates?.share === 'number' ? Math.round(templates.share * 100) : null,
  };
}

/**
 * The crawler's pattern in words an owner reads: `/blog/{slug}` is "/blog/…",
 * `/product/{n}` is "/product/…". The placeholders are the crawler's notation
 * for "any page name" and "any number", and both mean "this part varies".
 */
export function patternLabel(pattern) {
  return pattern.replace(/\{(slug|n)\}/g, '…');
}
