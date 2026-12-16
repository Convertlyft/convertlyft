/**
 * DataForSEO's crawl output → the issue dictionary an owner can act on.
 *
 * The provider hands back ~60 per-page booleans in `checks` and a site-wide
 * block in `domain_info`. Two problems make them unusable raw:
 *
 *   1. THE POLARITY IS MIXED. `is_https: true` is good, `no_image_title: true`
 *      is a defect, and nothing in the payload says which is which. Only the
 *      keys listed below are read, so a check we have not classified is never
 *      rendered as a problem — under-reporting is the safe direction, calling a
 *      healthy page broken is not.
 *   2. THE NAMES ARE NOT ADVICE. "low_content_rate" tells an owner nothing.
 *      Each key resolves to an open-seo descriptor carrying severity, an
 *      explanation and a fix (see audit-issues.js).
 *
 * Issue ids beyond open-seo's 25 are declared here rather than in the ported
 * dictionary, so their file stays a faithful copy of upstream.
 */

import { AUDIT_ISSUE_TYPES, ISSUE_SEVERITY_ORDER } from './audit-issues';
import { CRAWLER_ISSUE_TYPES } from './crawler-issue-types';
import { AGENT_ISSUE_TYPES } from './agent-issue-types';
import { AMP_ISSUE_TYPES } from './amp-issue-types';
import { RENDER_ISSUE_TYPES } from './render-issue-types';
import { REACH_ISSUE_TYPES } from './reach-issue-types';
import { CRAWL_NOTE_ISSUE_TYPES } from './crawl-note-issue-types';
import { STRUCTURED_DATA_ISSUE_TYPES } from './structured-data-issue-types';
import { CONTENT_ISSUE_TYPES, UPSTREAM_CORRECTIONS } from './content-issue-types';
import { EXPERIENCE_DESCRIPTORS, EXPERIENCE_UPSTREAM_CORRECTIONS } from './experience-issue-types';
import { INDEX_ISSUE_TYPES } from './index-issue-types';
import { INDEX_ADDRESS_ISSUE_TYPES } from './index-address-issue-types';

/**
 * Defects DataForSEO reports that open-seo's engine does not model. Same shape,
 * same rule: severity, what it is, what to do.
 */
export const EXTRA_ISSUE_TYPES = {
  'no-structured-data': {
    severity: 'info',
    title: 'Page has no details for search results, such as opening hours or FAQs (structured data)',
    explanation:
      'The crawler found no Schema.org markup on this page. Structured data is how a page tells Google what it IS — a local business with an address and opening hours, an FAQ, an article — and it is what rich results are built from. Its absence is not a defect on every page, but on a page describing a business, a service or a set of questions it is a missed opportunity Google cannot infer its way around.',
    howToFix:
      'Add JSON-LD for what the page actually is. Check the result in Google’s Rich Results Test — the crawler here reports only whether markup is present, never whether the right type was used or whether Google accepted it.',
  },
  'invalid-structured-data': {
    severity: 'warning',
    title: 'Search result details on the page have errors (structured data)',
    explanation:
      'The page carries Schema.org markup and the crawler found errors in it. Invalid markup is worse than none: the rich result the page was meant to earn is lost, and the fault is silent unless something checks.',
    howToFix:
      'Run the page through Google’s Rich Results Test and fix the properties it names.',
  },
  'render-blocking-resources': {
    severity: 'warning',
    title: 'Files hold up the page before it can show (render-blocking)',
    explanation:
      'The page waits on scripts or stylesheets before it can show anything. Every visitor pays that delay before the first pixel, and it is one of the most common causes of a poor Largest Contentful Paint.',
    howToFix:
      'Defer or async non-critical scripts, and inline the small amount of CSS needed for the top of the page while loading the rest asynchronously.',
  },
  'insecure-page': {
    severity: 'critical',
    title: 'Page is not secure (HTTP)',
    explanation:
      'The page is not served over HTTPS. Browsers mark it as not secure, and search engines treat HTTPS as a ranking signal.',
    howToFix: 'Serve the page over HTTPS and 301-redirect the HTTP URL to it.',
  },
  'mixed-content-links': {
    severity: 'warning',
    title: 'HTTPS page links to HTTP',
    explanation:
      'A secure page links out to insecure HTTP URLs. Those links can be intercepted, and browsers may warn or block them.',
    howToFix: 'Update the links to their HTTPS equivalents.',
  },
  'links-to-redirects': {
    severity: 'info',
    title: 'Links point at redirects',
    explanation:
      'Internal links target URLs that redirect rather than the final destination. Each hop costs latency and a little link equity.',
    howToFix: 'Point the links directly at the final URL.',
  },
  'missing-image-title': {
    severity: 'info',
    title: 'Images have no hover text (title attribute)',
    explanation:
      'Images on the page have no title attribute. This is a minor signal — alt text matters far more — and is safe to ignore if alt text is present.',
    howToFix:
      'Add title attributes where they add genuine context, or leave them off; do not duplicate the alt text into them.',
  },
  'missing-favicon': {
    severity: 'info',
    title: 'No favicon',
    explanation:
      'The page declares no favicon. Google shows one beside your result on mobile; without it a generic globe appears.',
    howToFix: 'Add a favicon and reference it from the page head.',
  },
  'missing-doctype': {
    severity: 'warning',
    title: 'Page is missing the line that tells browsers its type (doctype)',
    explanation:
      'The page has no doctype, so browsers fall back to quirks mode and may lay it out differently from what you designed.',
    howToFix: 'Add <!doctype html> as the first line of the document.',
  },
  'uses-frames': {
    severity: 'warning',
    title: 'Page uses frames',
    explanation:
      'The page uses a frame or iframe for its main content. Search engines index the frame document, not the framed content, so the visible text may never be attributed to this URL.',
    howToFix: 'Move the content into the page itself rather than a frame.',
  },
  'deprecated-html': {
    severity: 'info',
    title: 'Page uses retired HTML code',
    explanation:
      'The page uses tags removed from the HTML standard. They still render today, but behaviour is not guaranteed and it usually signals a very old template.',
    howToFix: 'Replace the deprecated tags with their modern equivalents and move presentation into CSS.',
  },
  'large-page': {
    severity: 'warning',
    title: 'Page HTML over 1 MB',
    explanation:
      'The page’s HTML alone is over 1 MB, before any picture, script or stylesheet it loads, and a browser has to download and read all of it before the page is usable — a real wait on a phone.',
    howToFix:
      'Move inlined data, pictures and SVG out of the HTML into their own files, and show long lists a page at a time.',
  },
  'no-compression': {
    severity: 'warning',
    title: 'Text compression is off',
    explanation:
      'The server sent this page without gzip or brotli compression. Compression typically cuts the size of HTML by around two thirds, and it is a server setting rather than a code change.',
    howToFix: 'Enable gzip or brotli compression for text responses at the server or CDN.',
  },
  'slow-page': {
    severity: 'warning',
    title: 'Slow to load',
    explanation:
      'The page took more than three seconds to arrive in full when the crawler asked for it (fetched without a browser, it was that slow twice). Slow pages lose visitors before they see anything and are crawled less often.',
    howToFix:
      'Look at server response time first, then the size of the page and anything that holds the server up.',
  },
  'meta-refresh-redirect': {
    severity: 'warning',
    title: 'Page sends visitors on with a timed reload, not a proper redirect (meta refresh)',
    explanation:
      'The page sends visitors elsewhere with a <meta http-equiv="refresh"> tag instead of an HTTP redirect. Search engines treat it as a weak, slow redirect and may not pass ranking signals through it at all.',
    howToFix: 'Replace it with a server-side 301 redirect to the destination.',
  },
  'link-relation-conflict': {
    severity: 'info',
    title: 'Conflicting link relations',
    explanation:
      'The same target is linked from this page both with and without a nofollow-style relation. The conflicting instruction is resolved by the search engine however it chooses, so the page is not saying what its author thinks it says.',
    howToFix: 'Pick one relation for each target and use it consistently across the page.',
  },
  'hard-to-read': {
    severity: 'info',
    title: 'Hard to read',
    explanation:
      'The main text scores under 30 on the Flesch reading-ease scale (English only): long sentences built from long words. That is about sentence and word length, not about whether the content is correct — a technical or legal page can read "hard" and still be exactly right for its audience.',
    howToFix:
      'Only act if the audience is general: shorter sentences and plainer words. Ignore it where the subject demands precision.',
  },
  'no-charset-declared': {
    severity: 'warning',
    title: 'No character encoding declared',
    explanation:
      'The page declares no character set, so the browser guesses. A wrong guess renders accented and non-Latin characters as mojibake, and it is guessed per-browser, so it can look correct to you and broken to a visitor.',
    howToFix: 'Add <meta charset="utf-8"> as the first element in the head.',
  },
  'irrelevant-keywords': {
    severity: 'info',
    title: 'Meta keywords do not match the page',
    explanation:
      'The meta keywords tag lists terms the page text does not support. Google has ignored this tag for years, so this costs nothing in ranking — it is a sign the template is stale.',
    howToFix: 'Remove the meta keywords tag, or make it describe the page. Removing it is usually right.',
  },
  'charset-mismatch': {
    severity: 'warning',
    title: 'Two different encodings declared',
    explanation:
      'The server’s Content-Type header and the page’s own meta tag name two different character encodings. Browsers follow the header, so if the file is written in the other one, accented and non-Latin characters render as garbled text — which can look correct in one place and broken in another.',
    howToFix:
      'Declare one encoding in both places: serve the page as UTF-8 with charset=utf-8 in the header and <meta charset="utf-8"> in the head.',
  },
  'unfriendly-url': {
    severity: 'info',
    title: 'Address is not search-friendly',
    explanation:
      'The provider checks four things about a URL: that the path is under 120 characters, carries no special characters, carries no dynamic query parameters, and is relevant to the page content. This URL fails at least one. It is a small signal on its own — a good page at an ugly URL still ranks — but it is free to get right on new pages.',
    howToFix:
      'Where it is cheap, use a short lowercase path made of words from the page. Do not rename an established URL for this alone: the redirect and lost history cost more than the signal is worth.',
  },
  'huge-page': {
    severity: 'warning',
    title: 'Extremely large page',
    explanation:
      'The page has more than 5,000 words on one address. Length is not a fault in itself, but few visitors reach the end of a page that long, and one that covers several subjects is harder to match to any one search.',
    howToFix:
      'Split it into several pages, or paginate the long list or thread that is making up the bulk of it.',
  },
  'markup-heavy': {
    severity: 'info',
    title: 'Mostly code, little text',
    explanation:
      'The provider measured this page as a low ratio of plain text to HTML. That is normal for a site built with a JavaScript framework and is NOT the same as having too little content — check the word count on the page before acting on it. It matters only where the text is also short, which is reported separately as thin content.',
    howToFix:
      'Usually nothing. If the word count is also low, treat it as thin content instead. If the markup is genuinely bloated, the render-blocking and page-weight issues are the ones worth acting on.',
  },
  'canonical-chain': {
    severity: 'warning',
    title: 'This page’s chosen main address names yet another main address (canonical chain)',
    explanation:
      'This page names a canonical URL which itself names a different canonical. Search engines do not follow canonical chains and may ignore both.',
    howToFix: 'Point the canonical directly at the final URL.',
  },
};

/** The full registry: upstream's 27, the DataForSEO-specific ones above, and
 *  the crawler's ids from one module per slice (`crawler-`, `agent-` (S36,
 *  S37), `amp-`, `reach-`, `structured-data-`, `render-`, `content-`,
 *  `experience-` and the two `index-*-issue-types.js`). Each UPSTREAM_CORRECTIONS
 *  table follows the one it corrects (S48, S49); the Index tables come last, so
 *  their `canonical-conflict` words win (S14); the rest are disjoint. */
const REGISTRY = {
  ...AUDIT_ISSUE_TYPES, ...UPSTREAM_CORRECTIONS, ...EXPERIENCE_UPSTREAM_CORRECTIONS, ...EXTRA_ISSUE_TYPES,
  ...CRAWLER_ISSUE_TYPES, ...AGENT_ISSUE_TYPES, ...AMP_ISSUE_TYPES, ...REACH_ISSUE_TYPES, ...STRUCTURED_DATA_ISSUE_TYPES,
  ...RENDER_ISSUE_TYPES, ...CONTENT_ISSUE_TYPES, ...EXPERIENCE_DESCRIPTORS, ...INDEX_ISSUE_TYPES, ...INDEX_ADDRESS_ISSUE_TYPES,
  ...CRAWL_NOTE_ISSUE_TYPES, // CVL-890: the crawl's notes about itself
};

/** CVL-601: the whole registry, for scripts/sync-scan-fixes.mjs (the free scan's fix text, generated from it). */
export const ISSUE_REGISTRY = REGISTRY;

export function describeIssue(issueId) {
  return REGISTRY[issueId] ?? null;
}

/**
 * Per-page `checks` key → issue id. TRUE means the defect is present; keys
 * absent from this map are never surfaced as problems.
 */
export const CHECK_TO_ISSUE = {
  is_5xx_code: 'server-error',
  is_4xx_code: 'broken-page',
  // NOT `is_broken` (crawler S13). It is true for any status of 400 or more
  // and for no status at all, so mapped here it called every 5xx "Page returns
  // an error (4xx)" beside server-error. Each status has its own key above;
  // `pageBucket` still reads `is_broken` for the broken/ok split.
  no_title: 'missing-title',
  duplicate_title_tag: 'duplicate-title',
  duplicate_title: 'duplicate-title', // the crawler's own key (touch-ups #3)
  duplicate_meta_tags: 'duplicate-meta-description',
  no_description: 'missing-meta-description',
  no_h1_tag: 'missing-h1',
  redirect_chain: 'redirect-chain',
  redirect_loop: 'redirect-loop',
  canonical_to_broken: 'canonical-conflict',
  recursive_canonical: 'canonical-chain', // S14: a loop is a chain; canonical-conflict is an error target
  canonical_to_redirect: 'canonical-chain',
  canonical_chain: 'canonical-chain',
  low_character_count: 'thin-content',
  // low_content_rate and small_page_size are NOT thin content. Both measure
  // markup weight: low_content_rate is plain text as a fraction of HTML, and a
  // 1,394-word article on a React site scores 0.09 on it. Mapping them to
  // "the page has very little visible text" told an owner to expand pages that
  // already had plenty — a false claim, and the page dialog contradicted it two
  // clicks away. The ratio gets its own issue that says what it measures.
  low_content_rate: 'markup-heavy',
  small_page_size: 'markup-heavy',
  no_image_alt: 'images-missing-alt',
  is_orphan_page: 'orphan-page',
  title_too_long: 'title-too-long',
  title_too_short: 'title-too-short',
  high_loading_time: 'slow-page',
  high_waiting_time: 'slow-response',
  has_render_blocking_resources: 'render-blocking-resources',
  is_http: 'insecure-page',
  https_to_http_links: 'mixed-content-links',
  has_links_to_redirects: 'links-to-redirects',
  no_image_title: 'missing-image-title',
  no_favicon: 'missing-favicon',
  no_doctype: 'missing-doctype',
  frame: 'uses-frames',
  flash: 'uses-flash',
  deprecated_html_tags: 'deprecated-html',
  large_page_size: 'large-page',
  size_greater_than_3mb: 'large-page',
  no_content_encoding: 'no-compression',
  // Its own finding since crawler S48 (it was thin-content, whose words now
  // quote the crawler's 300-word rule, which a lorem-ipsum page need not meet).
  lorem_ipsum: 'lorem-ipsum',
  has_meta_refresh_redirect: 'meta-refresh-redirect',
  is_link_relation_conflict: 'link-relation-conflict',
  low_readability_rate: 'hard-to-read',
  no_encoding_meta_tag: 'no-charset-declared',
  irrelevant_meta_keywords: 'irrelevant-keywords',
  // meta_charset_consistency is NOT here. It reads TRUE when the declared and
  // actual encodings AGREE, so it belongs in FALSE_MEANS_ISSUE below. See the
  // [removed when published: a note that named a real site or a private business detail]
  // TRUE means the structured data that IS present does not validate. That is
  // a different defect from having none at all (no-structured-data, below):
  // broken markup can lose a rich result the page already earned.
  has_micromarkup_errors: 'invalid-structured-data',
  high_character_count: 'huge-page',
  // NOT mapped, on purpose:
  //   high_character_count / high_content_rate — the positive twins of the
  //     thin-content checks. A long page is not a defect.
  //   has_html_doctype — TRUE means the doctype IS present. The defect is
  //     no_doctype, which is mapped above.
  //   has_meta_title — TRUE means the page carries a <meta name="title"> tag.
  //     That tag is deprecated and ignored by Google; its absence is not a
  //     defect. It is NOT the <title>, which is covered by no_title: on this
  //     site every page has a <title> (no_title false) and none has the meta
  //     tag (has_meta_title false), which is the correct, healthy state.
  //   high_content_rate — TRUE means plain text is more than 90% of the page
  //     by size. Unusual, not wrong.
  //   irrelevant_title / irrelevant_description — the provider's judgement
  //     that a title or description does not match the page. They rode the
  //     length ids, whose words now quote the crawler's character and pixel
  //     limits (crawler S48), and a length nobody measured is not a finding.
};

/**
 * Checks where FALSE is the defect, because the name asserts a good state.
 * Kept apart from CHECK_TO_ISSUE rather than folded in with a flag: reading
 * "true means broken" and "false means broken" out of one table is how the
 * polarity gets mixed up in the first place.
 */
export const FALSE_MEANS_ISSUE = {
  seo_friendly_url: 'unfriendly-url',
  // FALSE means the crawler found no structured data on the page at all.
  // Reported as a Note, not a defect: plenty of pages legitimately carry none,
  // and the crawler reports presence, not whether the RIGHT type is used.
  has_micromarkup: 'no-structured-data',
  // THE POLARITY INVERSION THAT MADE THE #1 TO-DO A LIE.
  //
  // The crawler writes TRUE when the declared encoding and the response AGREE
  // (`src/audit/checks.ts:2006` — "TRUE means they agree - this is a
  // fireWhenFalse check"). It was classified on the TRUE side here, on
  // DataForSEO's reading of the same name, so every healthy page on
  // [removed when published: a note that named a real site or a private business detail]
  // ranked first in the to-do list.
  //
  // KNOWN COST, STATED. The 4 DataForSEO runs in `seo_audit_runs`
  // [removed when published: a note that named a real site or a private business detail]
  // reads inverted on those 4 historical rows. Every run since 2026-09-01 is
  // the crawler's, and S7 unmaps the DataForSEO rows entirely — they stay
  // readable as history, in the vendor's own vocabulary.
  meta_charset_consistency: 'charset-mismatch',
};

// The URL criteria live in url-criteria.js (split for the 500-line ceiling).
export { urlCriteriaFailed } from './url-criteria';

/** Length rules the provider measures but does not judge. */
function lengthIssues(item) {
  const out = [];
  const titleLength = item?.meta?.title_length;
  const descriptionLength = item?.meta?.description_length;
  if (titleLength > 60) out.push('title-too-long');
  if (descriptionLength > 160) out.push('meta-description-too-long');
  if (descriptionLength > 0 && descriptionLength < 70) out.push('meta-description-too-short');
  // 5+ clicks from the homepage is open-seo's own threshold for a deep page.
  if (item?.click_depth >= 5) out.push('deep-page');
  if (item?.meta?.internal_links_count === 0) out.push('no-outgoing-links');
  return out;
}

/** The issue ids present on one crawled page, deduped. */
export function pageIssueIds(item) {
  const ids = new Set();
  for (const [key, value] of Object.entries(item?.checks ?? {})) {
    if (value === true && CHECK_TO_ISSUE[key]) ids.add(CHECK_TO_ISSUE[key]);
    if (value === false && FALSE_MEANS_ISSUE[key]) ids.add(FALSE_MEANS_ISSUE[key]);
  }
  for (const id of lengthIssues(item)) ids.add(id);
  return [...ids];
}

/**
 * Every issue across the crawl, grouped by type: worst first, then whichever
 * affects the most pages. This is the view an owner works down — a per-page
 * list of the same defect repeated twenty times is a list, not a priority.
 */
export function issueRollup(items) {
  const groups = new Map();
  for (const item of items) {
    for (const id of pageIssueIds(item)) {
      let group = groups.get(id);
      if (!group) {
        const descriptor = describeIssue(id);
        if (!descriptor) continue;
        group = { id, ...descriptor, pages: [] };
        groups.set(id, group);
      }
      group.pages.push(item.url);
    }
  }
  return [...groups.values()].sort(
    (a, b) =>
      ISSUE_SEVERITY_ORDER[a.severity] - ISSUE_SEVERITY_ORDER[b.severity] ||
      b.pages.length - a.pages.length,
  );
}

/**
 * The site-wide checks in `domain_info`, said as pass/fail with the reason.
 * These are the answers to "is the site technically sound" and none of them is
 * per-page — they are true of the whole domain or not at all.
 */
export const SITE_CHECKS = [
  ['ssl', 'Served over HTTPS', 'The site presents a valid certificate.'],
  ['http2', 'HTTP/2 enabled', 'Requests share one connection instead of queueing.'],
  ['sitemap', 'XML sitemap found', 'Search engines are told which URLs exist.'],
  ['robots_txt', 'robots.txt found', 'Crawlers are told what they may fetch.'],
  ['test_https_redirect', 'HTTP redirects to HTTPS', 'The insecure URL does not serve content of its own.'],
  ['test_page_not_found', 'Missing pages return 404', 'A wrong URL is refused rather than answered with a page.'],
  ['test_canonicalization', 'One canonical hostname', 'www and non-www resolve to a single address.'],
  ['test_directory_browsing', 'Directory listing is off', 'Folder contents are not exposed to visitors.'],
  ['test_hidden_server_signature', 'Server version hidden', 'The server does not advertise its exact version.'],
];

/**
 * The one sentence above the site-check grid.
 *
 * "ALL OF THEM PASSED" WAS BEING SAID OVER ROWS NOBODY MEASURED. The sentence
 * counted the FAILURES and, finding none, claimed a clean bill of health — on a
 * crawl where every one of the nine checks came back `unmeasured` because the
 * crawler sent no domain block at all. That is the most expensive sentence in
 * the room: it reads as "your site is sound" and it is said out of silence.
 *
 * So the unmeasured rows are counted too, and they are said first. A pass is
 * claimed only when every check was measured and every one passed.
 */
export function siteCheckSentence(domainInfo) {
  const rows = siteCheckRows(domainInfo);
  const failed = rows.filter((r) => r.state === 'fail').length;
  const unmeasured = rows.filter((r) => r.state === 'unmeasured').length;
  const parts = [];
  if (failed > 0) parts.push(`${failed} did not pass`);
  if (unmeasured > 0) {
    parts.push(
      unmeasured === rows.length
        ? 'none of them were measured on this crawl'
        : `${unmeasured} ${unmeasured === 1 ? 'was' : 'were'} not measured`,
    );
  }
  if (parts.length === 0) return 'All of them passed.';
  // The sentence follows a full stop in the room, so it starts with a capital
  // — the house rule the boundary-copy test already holds owner-facing lines
  // to. Only the first part is capitalised; the rest are joined mid-sentence.
  const sentence = parts.join(', and ');
  return `${sentence[0].toUpperCase()}${sentence.slice(1)}.`;
}

/**
 * How many distinct pages carry a finding worth acting on.
 *
 * SUMMING `group.pages.length` COUNTED A PAGE ONCE PER FINDING. A 55-page
 * [removed when published: a note that named a real site or a private business detail]
 * more pages than the crawl read — the first number an owner can check, and the
 * first one that stopped them believing the rest.
 */
export function pagesWorthActingOn(groups) {
  const pages = new Set();
  for (const group of groups) {
    if (group.severity === 'info') continue;
    for (const url of group.pages) pages.add(url);
  }
  return pages.size;
}

/**
 * Pass / fail / not measured for each site check. A null from the provider is
 * "we could not measure this", never a pass — the distinction is the whole
 * point of showing it.
 */
export function siteCheckRows(domainInfo) {
  const checks = domainInfo?.checks ?? {};
  return SITE_CHECKS.map(([key, label, why]) => ({
    key,
    label,
    why,
    state: checks[key] == null ? 'unmeasured' : checks[key] ? 'pass' : 'fail',
  }));
}
