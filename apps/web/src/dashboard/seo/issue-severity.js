// Room-side severity override (touch-ups #24). The crawler stamps "robots.txt
// blocks files the page needs" critical. When EVERY file it names is a
// platform-internal path (a hosted checkout's preload script, the platform's
// own web-pixel and storefront bundles, Shopify's currency switcher
// /services/javascripts/currencies.js (CVL-831): that one file, the folder name
// is not Shopify's alone), the page does not render differently
// for it, so the finding is a warning. Generic prefixes, no per-site tuning.
// When the crawl did not name the files, we cannot say they are all platform
// files, so the crawler's severity stands.

const PLATFORM_PREFIXES = ['/checkouts/internal/', '/cdn/wpm/', '/cdn/shopifycloud/', '/services/javascripts/currencies.js'];

export const ROBOTS_BLOCKED_RESOURCES = 'render-resources-robots-blocked';

export const isPartialFileList = (text) => PARTIAL.test(String(text ?? '').trim());

export function isPlatformPath(url) {
  let path = String(url ?? '');
  try { path = new URL(path, 'https://x.invalid').pathname; } catch { /* keep as given */ }
  return PLATFORM_PREFIXES.some((p) => path.startsWith(p));
}

// [removed when published: a note that named a real site or a private business detail]
// listOf), or keeps none (evidence.ts OVER_BUDGET: "not kept: this page has too many findings to keep every
// value"). The hidden files are unknown, so such a finding is never called platform-only (CVL-444 S1 review).
const PARTIAL = /\band \d+ more\b|^not kept\b/;

function resourcesOf(issue) {
  const list = issue?.resources ?? issue?.blockedResources;
  if (Array.isArray(list)) {
    if (list.some((r) => typeof r === 'string' && PARTIAL.test(r.trim()))) return [];
    return list.filter((r) => typeof r === 'string' && r !== '');
  }
  // The stored finding (summary.issues[]) names the files per sample page in
  // `evidence`: { pageUrl: "/a.js, /b.js" }. Those are the files we can see.
  const evidence = issue?.evidence;
  if (evidence && typeof evidence === 'object' && !Array.isArray(evidence)) {
    if (Object.values(evidence).some((v) => typeof v === 'string' && PARTIAL.test(v.trim()))) return [];
    return Object.values(evidence)
      .flatMap((v) => (typeof v === 'string' ? v.split(',') : []))
      .map((r) => r.trim())
      .filter((r) => r !== '');
  }
  return [];
}

/** True when this is the robots-blocked finding and EVERY file it names is a platform file. */
export function blocksOnlyPlatformFiles(issue) {
  if ((issue?.issueId ?? issue?.id) !== ROBOTS_BLOCKED_RESOURCES) return false;
  const resources = resourcesOf(issue);
  return resources.length > 0 && resources.every(isPlatformPath);
}

/** The severity the room shows for one stored finding. */
export function effectiveSeverity(issue) {
  return blocksOnlyPlatformFiles(issue) ? 'warning' : issue?.severity;
}

// The crawler stores critical / warning / notice / info; older runs said error.
const SEVERITY_KEYS = ['critical', 'error', 'warning', 'info'];

/**
 * Issue counts by severity off a crawl's stored findings: critical counts as an error, and a finding
 * expected on every page it is on is not counted. One count for Site audit and the SEO dashboard (pp972).
 */
export function severityCounts(issues = []) {
  const out = { error: 0, warning: 0, info: 0 };
  for (const i of issues) {
    if (i.shown === 0 && i.expectedCount > 0) continue;
    const s = effectiveSeverity(i);
    const sev = SEVERITY_KEYS.includes(s) ? s : 'info';
    out[sev === 'critical' ? 'error' : sev] += 1;
  }
  return out;
}

/** Most severe first (critical and error alike), then the most pages. */
export function topIssueOf(issues = []) {
  const rank = (i) => ({ critical: 0, error: 0, warning: 1 })[effectiveSeverity(i)] ?? 2;
  return [...issues].sort((a, b) => rank(a) - rank(b) || (b.pageCount ?? 0) - (a.pageCount ?? 0))[0] ?? null;
}

/**
 * Each finding with `shown` (the pages still a finding), `expected` and `expectedCount` (pages
 * where it is expected) and `groups`. Without page types for a finding: as stored.
 */
export function issuesWithTypes(issues, byIssue) {
  return issues.map((issue) => {
    const t = byIssue?.[issue.issueId ?? issue.title];
    const pageCount = issue.pageCount ?? 0;
    if (!t) return { ...issue, shown: pageCount, expected: [], expectedCount: 0, groups: null };
    const expectedCount = t.expected.reduce((s, e) => s + e.count, 0);
    return { ...issue, shown: t.total - expectedCount, expected: t.expected, expectedCount, groups: t.groups };
  });
}
