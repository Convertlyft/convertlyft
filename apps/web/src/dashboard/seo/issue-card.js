import { VALUE_READERS, offendingValue } from './issue-values';
import { templateRollup } from './page-templates';

/**
 * ONE ISSUE CARD, FOR EVERY FINDING THE ROOM MAY SHOW (crawler S22).
 *
 * A finding used to reach an owner as a title, a paragraph, a fix and three
 * example addresses — enough to believe it, not enough to act on it. The card
 * carries the six things the epic's story 22 names, and every one of them comes
 * from something the crawl already stored; this file decides nothing about
 * the site:
 *
 *   WHAT, WHY, HOW TO FIX   the copy table's row, the one set of words for a
 *                           finding (copy-table.js), reached through
 *                           nativeFindings() after BOTH gates — the copy table
 *                           and the build verdict — so a card exists only for a
 *                           type the room may show at all;
 *   THE VALUE ON EACH URL   every address the crawler sent as an example, with
 *                           the value behind the finding on that page as the
 *                           crawler kept it (the issue's `evidence`; on a crawl
 *                           from before it kept one, issue-values.js reads the
 *                           stored row), and the rest COUNTED;
 *   TEMPLATE SCOPE          the crawler's own layout rollup (S18), read through
 *                           templateRollup() so a layout is labelled exactly as
 *                           the "Pages that share a layout" section labels it;
 *   VERIFIED OR INDICATIVE  the build verdict the crawl carries (crawler S22):
 *                           every card is verified, and an indicative one is a
 *                           verified check whose detector infers.
 *
 * Untyped, like the rest of this folder: a crawl blob is whatever the crawler
 * stored.
 */

/** The addresses as the crawler sent them: a string each, or `{ url }` on an
 *  older shape. Anything else is not an address and is not printed. */
function sampleUrls(samples) {
  return (Array.isArray(samples) ? samples : [])
    .map((s) => (typeof s === 'string' ? s : typeof s?.url === 'string' ? s.url : null))
    .filter((u) => typeof u === 'string' && u !== '');
}

/**
 * What every card on one crawl reads, built once: the stored rows by address,
 * the layout rollup, the build verdict and the score.
 */
export function cardContext(summary, rows) {
  const byUrl = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (row && typeof row.url === 'string') byUrl.set(row.url, row);
  }
  const crawler = summary?.crawler ?? null;
  // Templates are read through the same gates as every finding, and through
  // the one reader the "Pages that share a layout" section uses; null for a
  // crawl that carries none (a crawler from before S18).
  const layouts = templateRollup(summary?.templates, crawler);
  return {
    rows: byUrl,
    layouts,
    // The judged layouts by the crawler's id, for the pages a card lists.
    judgedIds: new Set((layouts?.judged ?? []).map((l) => l.id)),
    // Where the crawl started: a finding about the crawl raised for exactly
    // this address is about the crawl itself, and has one subject.
    startUrl: typeof summary?.run?.startUrl === 'string' ? summary.run.startUrl : null,
    crawler,
    score: summary?.score ?? null,
  };
}

/** The Site audit drawer's severity pill: 'expected', or the severity, with " · not yet proven" on a finding the
 *  crawler marks so (CVL-444 S22). */
export function severityPillLabel(issue, allExpected) {
  if (allExpected) return 'expected';
  return `${issue?.severity ?? 'info'}${issue?.proof === 'not-yet-proven' ? ' · not yet proven' : ''}`;
}

/**
 * VERIFIED, INDICATIVE, OR UNSAID.
 *
 * The crawl's own build verdict names its indicative types (crawler S22), and
 * when it speaks it decides — it is the build that ran the check. A crawl
 * stored before it did falls back to the score's line for the type, which
 * carries the same flag — but only on a PRICED line, and an info finding is
 * never priced. With neither, the answer is 'unsaid': every card is a proven
 * check, but "Verified" opposite "Indicative" would tell the owner a grammar
 * model's guess is not an estimate, which this crawl never said.
 */
export function proofOf(id, crawler, score, finding = null) {
  // CVL-444 S22 (D21): the crawler marks a type that failed its real-site trial; that outranks "verified".
  if (finding?.proof === 'not-yet-proven') return 'not-yet-proven';
  const listed = crawler?.indicativeTypes;
  if (Array.isArray(listed)) return listed.includes(id) ? 'indicative' : 'verified';
  const line = (Array.isArray(score?.fixFirst) ? score.fixFirst : []).find((l) => l?.issueId === id);
  if (typeof line?.indicative === 'boolean') return line.indicative ? 'indicative' : 'verified';
  return 'unsaid';
}

/**
 * WHICH LAYOUTS IT SITS IN.
 *
 *   'run'           a finding about the crawl, which has no pages to group;
 *   'not-recorded'  the crawl did not group its pages by layout, so whether one
 *                   fix covers it is not known — never "it is per page";
 *   'layout'        the crawler's rollup lists it on nearly every page of one or
 *                   more layouts: one fix in each layout should cover those;
 *   'not-judged'    none of the pages listed sits on a layout the crawler
 *                   judged (too few pages, or no layout at all, like a 404), so
 *                   the layout question was never asked of them;
 *   'outside'       a type the rollup never counts (the crawler's verdict lists
 *                   it in `outsideLayoutRollup`: a sitemap or robots.txt
 *                   finding, or a page check written after the rollup), so its
 *                   silence about this one is no answer at all;
 *   'uncounted'     the same silence on a crawl from before the verdict said
 *                   which types the rollup counts: not known either way;
 *   'pages'         some listed pages sit on judged layouts, the rollup counts
 *                   this type, and no judged layout lists it. Said as exactly
 *                   that — never "each page needs its own fix".
 *
 * A LISTED PAGE WHOSE ROW THIS APP DID NOT STORE (a crawl past the stored-row
 * cap) has no layout to read, and an absent row is not an answer: it is
 * counted apart (`unstored`), never as "not on a judged layout". Wherever a
 * layout answer is given, the stored pages NOT on a judged layout are counted
 * beside it (`unjudged`); when no listed page's row is stored, the state is
 * 'not-stored' and the card says the layout is not known.
 */
function templateScope(id, scope, ctx, urls) {
  const none = { layouts: [], unjudged: 0, unstored: 0, sharePercent: null };
  if (scope === 'run') return { state: 'run', ...none };
  if (!ctx.layouts) return { state: 'not-recorded', ...none };
  const mine = [];
  for (const layout of ctx.layouts.judged) {
    const hit = layout.issues.find((i) => i.id === id);
    if (hit) mine.push({ label: layout.label, pages: layout.pages, onPages: hit.pages });
  }
  const stored = urls.filter((u) => ctx.rows.has(u.url));
  const unstored = urls.length - stored.length;
  const unjudged = stored.filter((u) => !ctx.judgedIds.has(String(ctx.rows.get(u.url)?.templateId ?? ''))).length;
  const base = { layouts: [], unjudged, unstored, sharePercent: ctx.layouts.sharePercent };
  if (mine.length > 0) return { ...base, state: 'layout', layouts: mine };
  if (urls.length > 0 && stored.length === 0) return { ...base, state: 'not-stored' };
  if (unjudged === stored.length) return { ...base, state: 'not-judged' };
  const outside = ctx.crawler?.outsideLayoutRollup;
  if (!Array.isArray(outside)) return { ...base, state: 'uncounted' };
  if (outside.includes(id)) return { ...base, state: 'outside' };
  return { ...base, state: 'pages' };
}

/**
 * Where the overview's "How to fix" goes for one Fix-list item: the Audit tab,
 * on that finding's own card (`focus`), which marks itself and scrolls into
 * view. Nothing extra for an item with no id — the top of the tab, as before.
 */
export function auditFocus(item) {
  return item?.id ? { focus: String(item.id) } : undefined;
}

/**
 * The card for one shown finding (an item of nativeFindings().findings).
 *
 * `urls` is every example address the crawler sent, in its order, each with
 * the value on that page or null, and whether its row was stored at all: a
 * crawl larger than this app stores can name a page it holds no row for, and
 * "not stored" is a different sentence from "not recorded".
 */
export function issueCard(finding, ctx) {
  // THE CRAWLER'S VALUE FIRST (crawler S22 part 2): it kept, where it decided
  // the finding, the thing the finding is about on each page — and, for a
  // finding about the crawl, on its subject. A crawl from before it did falls
  // back to the readers (issue-values.js), which quote a field of the stored row.
  // Already strings only (audit-native.js evidenceOf).
  const kept = finding.evidence ?? {};
  const keptFor = (key) => (typeof key === 'string' && Object.hasOwn(kept, key) ? kept[key] : null);
  const urls = sampleUrls(finding.samples).map((url) => {
    const row = ctx.rows.get(url);
    return { url, stored: row !== undefined, value: keptFor(url) ?? offendingValue(finding.id, row) };
  });
  // ONE VALUE ON EVERY PAGE LISTED — a description shared by four pages, or
  // the same absence on ten — is said once rather than ten times. Only when
  // every listed page has it, so a value is never stretched over a page that
  // does not carry it.
  const first = urls[0]?.value ?? null;
  const shared = urls.length > 1 && first !== null && urls.every((u) => u.value === first) ? first : null;
  return {
    id: finding.id,
    title: finding.title,
    trust: finding.trust ?? null, // CVL-461 S25: how sure, as every surface says it
    why: finding.explanation,
    howToFix: finding.howToFix,
    severity: finding.severity,
    scope: finding.scope,
    subject: finding.subject ?? null,
    // A crawl finding raised for the crawl's own start address has that one
    // subject. Raised for anything else (a host the site links to that would
    // not answer, a path family), the crawler names one of possibly several.
    aboutCrawlRoot: finding.subject != null && finding.subject === ctx.startUrl,
    // What the crawler found, for a finding about the crawl: the robots.txt
    // line, the sitemap entry, the file and what was wrong with it.
    subjectValue: finding.scope === 'run' ? keptFor(finding.subject ?? null) : null,
    pageCount: finding.pageCount,
    urls,
    shared,
    // THE REST, COUNTED. The crawler sends its best examples, not the whole
    // list; the difference is said, never dropped.
    moreUrls: Math.max(0, Number(finding.pageCount ?? 0) - urls.length),
    // Whether this crawl can carry a value for this type at all — the crawler
    // kept some, or a reader can quote the row: the card says once that it
    // cannot, rather than "not recorded" beside every address.
    valueKept: Object.keys(kept).length > 0 || Object.hasOwn(VALUE_READERS, finding.id),
    template: templateScope(finding.id, finding.scope, ctx, urls),
    proof: proofOf(finding.id, ctx.crawler, ctx.score, finding),
  };
}
