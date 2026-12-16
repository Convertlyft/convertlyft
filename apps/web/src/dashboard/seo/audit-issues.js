/**
 * Site-audit issue dictionary: what each issue IS, how bad it is, and what to
 * do about it.
 *
 * Ported from open-seo (github.com/every-app/open-seo, MIT, (c) 2026 Ben
 * Senescu), src/shared/audit-issues.ts. Their wording is the product of a
 * shipped SEO tool and is kept verbatim; the DataForSEO check names we receive
 * are mapped onto these ids in audit-map.js.
 *
 * A measurement without a next step is not advice. Every issue rendered to an
 * owner carries a severity, a plain-English explanation, and a fix.
 */


/**
 * CVL-695 (owner Q51, 2026-11-01): our crawler's name is filled in only where our own app sets it
 * (crawler-name-ours.js, imported by the app's entry and the free scan's sync). A white-label report never sets it,
 * so its bundle never holds the name (seo-white-label-build.test.ts) and its fix reads BLOCKED_FIX_UNNAMED.
 * docs/GLOSSARY.md CRAWLER_FIX.
 */
let crawlerName = null;
/** @param {string} name */
export function setCrawlerName(name) {
  crawlerName = name;
}
const BLOCKED_FIX =
  'If you own this site, allowlist the "{crawler}" user agent in your WAF/bot-protection settings (on Cloudflare: a WAF custom rule that skips bot protection when the user agent contains "{crawler}"; on some free tiers you may need to relax bot protection). Then re-run the audit.';
const BLOCKED_FIX_UNNAMED =
  "If you own this site, ask whoever sent you this report for the audit crawler's user agent, and allowlist it in your WAF/bot-protection settings (on Cloudflare: a WAF custom rule that skips bot protection when the user agent contains it; on some free tiers you may need to relax bot protection). Then re-run the audit.";

export const AUDIT_ISSUE_TYPES = {
  "blocked-page": {
    severity: "critical",
    title: "Crawler was blocked",
    explanation:
      "The site returned a bot challenge or access denial (e.g. a Cloudflare challenge, 403, or 429) instead of the page. We report this honestly rather than pretending the page is broken — but it means this page could not be audited, and other crawlers like search engines may face similar friction.",
    // CVL-601 review: our crawler's user agent is ConvertlyftBot/1.0 (+https://convertlyft.example/bot). The free scan and
    // the MCP end this differently (scripts/sync-scan-fixes.mjs FREE_SCAN_ENDINGS): a free re-scan within 24 h is stored.
    // CVL-695 (Q51): read when shown, so it names our crawler only where our app set the name (setCrawlerName below).
    get howToFix() {
      return crawlerName ? BLOCKED_FIX.replaceAll('{crawler}', crawlerName) : BLOCKED_FIX_UNNAMED;
    },
  },
  "server-error": {
    severity: "critical",
    title: "Server error (5xx)",
    explanation:
      "The page returned a 5xx server error. Search engines that repeatedly see server errors will crawl the site less and may drop the page from the index.",
    howToFix:
      "Check the server logs for this URL and fix the underlying error. If the page is gone, return a 404/410 or redirect it to a relevant page instead of erroring.",
  },
  "broken-internal-link": {
    severity: "critical",
    title: "Broken internal link",
    explanation:
      "This page links to an internal URL that returns an error status (4xx/5xx). Broken links waste crawl budget, leak link equity, and send people to a dead end — they are among the most common and most damaging technical SEO issues.",
    howToFix:
      "Update the link to point at the correct live URL, or remove it. If the target was moved, prefer linking directly to the new URL rather than relying on a redirect.",
  },
  "missing-title": {
    severity: "critical",
    title: "Missing page title",
    explanation:
      "The page has no <title>. The title is the strongest on-page relevance signal and the headline shown in search results; without it search engines generate one themselves, usually badly.",
    howToFix:
      "Add a unique, descriptive <title> of roughly 50–60 characters that includes the page's primary topic.",
  },
  "broken-page": {
    severity: "warning",
    title: "Page returns an error (4xx)",
    explanation:
      "This crawled URL returned a client error (e.g. 404). If it is referenced from your sitemap or other pages, crawlers keep wasting requests on it.",
    howToFix:
      "If the page should exist, restore it. If it is intentionally gone, remove it from the sitemap and internal links, and consider a 301 redirect to the closest live page.",
  },
  "duplicate-title": {
    severity: "warning",
    title: "Several pages share one page title",
    explanation:
      "Multiple pages share the same title tag. Search engines use titles to differentiate pages; duplicates make pages compete with each other and depress click-through rates.",
    howToFix:
      "Write a unique title for each page describing its specific content. For templated pages, include the distinguishing attribute (name, category, location) in the template.",
  },
  "duplicate-meta-description": {
    severity: "warning",
    title: "Several pages share one search result description (meta description)",
    explanation:
      "Multiple pages share the same meta description, so search results show identical snippets and people cannot tell the pages apart.",
    howToFix:
      "Write a unique meta description per page, or remove the duplicated one entirely — search engines will generate a snippet from page content, which beats a wrong duplicate.",
  },
  "duplicate-content": {
    severity: "warning",
    title: "Duplicate page content",
    explanation:
      "Two or more URLs serve byte-identical visible text. Search engines pick one version to index and ignore the rest, and ranking signals get split across the duplicates.",
    howToFix:
      "Consolidate duplicates: pick the canonical URL, add rel=canonical from the others, and 301-redirect duplicate URLs where possible (common causes: trailing-slash variants, URL parameters, http/https or www variants).",
  },
  "missing-meta-description": {
    severity: "warning",
    title: "Page has no search result description (meta description)",
    explanation:
      "The page has no short summary for search results (meta description). Search engines then build the text under your link from words on the page, which is often a weaker reason to click, so fewer people click.",
    howToFix:
      "Write a summary of about 70 to 160 characters that says what the page offers and gives a reason to click, and set it as the page's search result description (meta description).",
  },
  "missing-h1": {
    severity: "warning",
    title: "Page has no main heading (H1)",
    explanation:
      "The page has no main heading (H1). The main heading tells people and search engines what the page is about; without one, the page says its topic less clearly.",
    howToFix:
      "Add one main heading (H1) that states what the page is about, in line with the page title.",
  },
  "multiple-h1": {
    severity: "warning",
    title: "Multiple H1 headings",
    explanation:
      "The page has more than one H1, which dilutes the main-topic signal and usually indicates a templating mistake (e.g. a logo and a headline both marked up as H1).",
    howToFix:
      "Keep one H1 for the page's main heading and demote the others to H2/H3 (or unstyled elements for non-headings like logos).",
  },
  "redirect-chain": {
    severity: "warning",
    title: "Redirect chain",
    explanation:
      "Reaching the final page requires two or more consecutive redirects. Each hop adds latency, leaks link equity, and burns crawl budget; long chains may not be followed at all.",
    howToFix:
      "Point the first URL (and any internal links) directly at the final destination so there is at most one redirect.",
  },
  "redirect-loop": {
    severity: "warning",
    title: "Redirect loop",
    explanation:
      "This redirect eventually points back to itself, so the URL never resolves. Browsers and crawlers give up with an error.",
    howToFix:
      "Trace the redirect rules for this URL and break the cycle so the chain terminates at a real 200 page.",
  },
  // pp1012: the upstream entry, overridden at runtime by index-issue-types.js (audit-map.js REGISTRY order);
  // its title says what its own explanation says (two declarations disagree), not the Index meaning.
  "canonical-conflict": {
    severity: "warning",
    title: 'The page and the server name different main addresses (canonical)',
    explanation:
      "The page declares different canonical URLs in its HTML <link rel=canonical> and its HTTP Link header. When signals conflict, search engines ignore both and choose their own canonical.",
    howToFix:
      "Pick one canonical URL and declare it in exactly one place (HTML head is the most common); remove or align the other declaration.",
  },
  "thin-content": {
    severity: "warning",
    title: "Page has very little text (thin content)",
    explanation:
      "The page has very little visible text. Thin pages rarely rank, can drag down sitewide quality assessments, and (if the site renders client-side) may indicate content invisible to plain-HTML crawlers.",
    howToFix:
      "Either expand the page with genuinely useful content, noindex it, or consolidate it into a stronger page. If the content exists but is rendered by JavaScript, ensure it is server-rendered or pre-rendered.",
  },
  "images-missing-alt": {
    severity: "warning",
    title: "Images have no text description (alt text)",
    explanation:
      "One or more images on the page have no text description (alt text). The description is what screen readers say aloud, which accessibility rules require, and it is the main way search engines understand an image.",
    howToFix:
      'Give each image that carries meaning a short text description (alt text). Leave the description empty only for images that are pure decoration (alt="").',
  },
  "orphan-page": {
    severity: "warning",
    title: "No other page on your site links here (orphan page)",
    explanation:
      "No crawled page links to this URL — it was only discoverable via the sitemap. Pages without internal links receive little crawl attention and no internal link equity, and people cannot find them by browsing.",
    howToFix:
      "Link to this page from relevant pages (navigation, related content, hub pages), or remove it from the sitemap if it shouldn't be indexed.",
  },
  "no-outgoing-links": {
    severity: "warning",
    title: "Page has no outgoing links",
    explanation:
      "The page contains no links at all — a dead end. Link equity that flows into it stops there, crawlers have nowhere to go next, and people have to reach for the back button.",
    howToFix:
      "Add links to related pages, the parent category, or the homepage. If the page's navigation is rendered by JavaScript, make sure it also exists in the server-rendered HTML.",
  },
  "title-too-long": {
    severity: "info",
    title: "Page title is too long to show in full in search results",
    explanation:
      "The title exceeds ~60 characters, so search results will truncate it and the ending may be cut off mid-phrase.",
    howToFix:
      "Shorten the title to roughly 50–60 characters, front-loading the most important words.",
  },
  "title-too-short": {
    severity: "info",
    title: "Page title is too short to say what the page is",
    explanation:
      "The title is under ~10 characters, which is usually too generic to describe the page or attract clicks.",
    howToFix:
      "Expand the title into a descriptive phrase (roughly 30–60 characters) that states what the page offers.",
  },
  "meta-description-too-long": {
    severity: "info",
    title: "Search result description is too long (meta description)",
    explanation:
      "The meta description exceeds ~160 characters, so search engines will truncate the snippet.",
    howToFix:
      "Trim the description to roughly 70–160 characters while keeping the core message and call to action.",
  },
  "meta-description-too-short": {
    severity: "info",
    title: "Search result description is too short (meta description)",
    explanation:
      "The meta description is under ~70 characters. Short descriptions waste the snippet space search results give you, and search engines often ignore them in favor of text pulled from the page.",
    howToFix:
      "Expand the description to roughly 70–160 characters that summarize the page and give a reason to click.",
  },
  "heading-order-skip": {
    severity: "info",
    title: "Heading levels skip",
    explanation:
      "The heading hierarchy skips levels (e.g. an H4 directly after an H2). This weakens document structure for accessibility tools and content parsing.",
    howToFix:
      "Adjust heading levels so they descend one step at a time (H1 → H2 → H3) without skipping.",
  },
  "slow-response": {
    severity: "info",
    title: "Slow server response",
    explanation:
      "The HTML response took over 1.5 seconds. Slow time-to-first-byte drags down every downstream performance metric and reduces crawl rate on large sites.",
    howToFix:
      "Investigate server/database time and caching for this route; serving cached or statically generated HTML usually fixes it.",
  },
  "noindex-page": {
    severity: "info",
    title: "Page is noindex",
    explanation:
      "The page asks search engines not to index it (via robots meta tag or X-Robots-Tag header). That's often intentional — this is a heads-up, not an error.",
    howToFix:
      "If this page should rank, remove the noindex directive. If it's intentional (admin, thank-you, filter pages), no action is needed.",
  },
  "canonicalized-page": {
    severity: "info",
    title: "Canonicalized to another URL",
    explanation:
      "The page declares a different URL as its canonical, telling search engines to index that URL instead. Fine when intentional (parameter pages, syndication) — a problem if this page was meant to rank.",
    howToFix:
      "If this page should rank on its own, set its canonical to itself. Otherwise no action is needed.",
  },
  "deep-page": {
    severity: "info",
    title: "Page is deep in the site structure",
    explanation:
      "The page is 5+ clicks from the homepage. Deep pages get crawled less often and receive less link equity.",
    howToFix:
      "Add links from higher-level pages (hubs, category pages, navigation) to flatten the path to this page.",
  },
};


export const ISSUE_SEVERITY_ORDER = {
  critical: 0,
  warning: 1,
  info: 2,
};



export function getIssueDescriptor(issueType) {
  return AUDIT_ISSUE_TYPES[issueType] ?? null;
}
