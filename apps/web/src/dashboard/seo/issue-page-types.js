/**
 * PT21 — THE SITE AUDIT'S FINDINGS BY PAGE TYPE: the words and the arithmetic.
 *
 * `byIssue` is GET /seo/audit/issue-types, keyed by finding id: per finding, its pages counted
 * by the type they show (`groups`, Needs you and Not sorted yet included) and the pages where a
 * noindex is expected (`expected`, trusted cart/checkout/thank-you/search results pages only). Groups plus
 * expected pages are the finding's whole page count, so every view below reconciles with the
 * ungrouped list. Type names come from pageTypesCopy.js; no method is ever named.
 */
import { PAGE_TYPE_NAMES } from '../internals/pageTypesCopy';

/** The 17 types in their fixed order, then Needs you and Not sorted yet. */
export const GROUP_KEYS = Object.freeze([...Object.keys(PAGE_TYPE_NAMES), 'needs_you', 'not_sorted']);

const OTHER_GROUPS = { needs_you: 'Needs you', not_sorted: 'Not sorted yet', site: 'Whole site', expected: 'Expected' };

/** A group's heading. */
export function groupName(key) {
  return PAGE_TYPE_NAMES[key] ?? OTHER_GROUPS[key] ?? key;
}

/** "12 Product pages", "1 Cart page", "4 pages need you". */
export function countLine(key, n) {
  const one = n === 1;
  if (key === 'needs_you') return `${n} ${one ? 'page needs' : 'pages need'} you`;
  if (key === 'not_sorted') return `${n} ${one ? 'page' : 'pages'} not sorted yet`;
  const name = PAGE_TYPE_NAMES[key];
  if (!name) return `${n} ${one ? 'page' : 'pages'}`;
  // "Product pages", "Blog posts": the name is already a plural noun.
  if (/ (pages|posts)$/.test(name)) return `${n} ${one ? name.replace(/s$/, '') : name}`;
  return `${n} ${name} ${one ? 'page' : 'pages'}`;
}

export { EXPECTABLE_ISSUES } from './expectable-issues';

/** The pages where a noindex is expected, in the owner's words. */
const EXPECTED_WORDS = { cart: 'cart', checkout: 'checkout', thank_you: 'thank-you', search: 'search results', account: 'account' };

/** "Expected on checkout pages", "Expected on cart, checkout and thank-you pages". */
export function expectedNote(types) {
  // CVL-398 (0459): pages the owner marked not a problem are said as that, never "expected".
  const marked = types.includes('not_a_problem');
  // CVL-461 S29: pages our page reader judged meant to stay out of search start as Not a problem.
  const reader = types.includes('page_reader');
  const words = types.filter((t) => t !== 'not_a_problem' && t !== 'page_reader').map((t) => EXPECTED_WORDS[t] ?? groupName(t));
  const readerWords = 'Not a problem, checked by our page reader';
  if (!words.length && !marked && reader) return `${readerWords} (meant to stay out of search)`;
  if (!words.length && marked) return reader ? `Marked Not a problem, or ${readerWords}` : 'Marked Not a problem';
  const list = words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] ?? '';
  return `Expected on ${list} pages${marked ? ', or marked Not a problem' : ''}${reader ? `, or ${readerWords}` : ''}`;
}

// pp972: in issue-severity.js (no imports, vendored), so the SEO dashboard counts the same way.
export { issuesWithTypes } from './issue-severity.js';

/** Critical, error, warning, then the rest (notice, info). */
const SEVERITY_RANK = { critical: 0, error: 1, warning: 2 };
export const severityRank = (issue) => SEVERITY_RANK[issue?.severity] ?? 3;

/**
 * Findings grouped by page type: a group per type (fixed order), then Whole site (findings about
 * the site, not a page), then Expected. Rows by severity (critical first), then biggest first. A
 * page finding the read could not be asked about (no id) counts as Not sorted yet, so every view
 * still adds up.
 */
export function groupIssuesByType(issues) {
  const groups = new Map();
  const add = (key, issue, count) => {
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ issue, count });
  };
  for (const issue of issues) {
    if (issue.scope && issue.scope !== 'page') add('site', issue, issue.shown);
    // A page finding the page type read could not be asked about (no id): its pages are not sorted yet.
    else if (!issue.groups && issue.shown > 0) add('not_sorted', issue, issue.shown);
    for (const g of issue.groups ?? []) add(g.key, issue, g.count);
    if (issue.expectedCount > 0) add('expected', issue, issue.expectedCount);
  }
  return [...GROUP_KEYS, 'site', 'expected']
    .filter((key) => groups.has(key))
    .map((key) => ({ key, name: groupName(key), rows: groups.get(key).sort((a, b) => severityRank(a.issue) - severityRank(b.issue) || b.count - a.count) }));
}

/** Only the findings on pages of one group, each counted for that group alone. */
export function filterByType(issues, key) {
  return issues.flatMap((issue) => {
    const shown = issue.groups?.find((g) => g.key === key)?.count ?? 0;
    const expected = (issue.expected ?? []).filter((e) => e.type === key);
    const expectedCount = expected.reduce((s, e) => s + e.count, 0);
    return shown + expectedCount > 0 ? [{ ...issue, shown, expected, expectedCount }] : [];
  });
}

/** The groups any finding has pages in, in order: the page type filter's choices. */
export function groupsPresent(issues) {
  const seen = new Set(issues.flatMap((i) => [...(i.groups ?? []).map((g) => g.key), ...(i.expected ?? []).map((e) => e.type)]));
  return GROUP_KEYS.filter((k) => seen.has(k));
}
