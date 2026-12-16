// CVL-388 S3 (seo4.md 1f): what the site audit leaves out, for every reader (the room's findings,
// the dashboard's health, cvl_seo_audit).
//
// NOISE: checks that are not ranking factors, fire on every page of a template, or are known false
// positives (Google: page experience other than Core Web Vitals does not raise rankings). Off.
// BOT WALLS: an outside link answered 403, 429, 5xx or LinkedIn's 999 is a bot wall far more often
// than a dead page, and a person following it usually gets through. The crawler could not tell, so
// it is not a broken link. A link on this site, and any 404 or 410, still is.

import { effectiveSeverity } from './src/dashboard/seo/issue-severity.js';

const NOISE = new Set([
  'render-blocking-resources', 'csp-allows-unsafe-inline', 'missing-referrer-policy', 'missing-hsts', 'hsts-max-age-too-short',
  'protocol-relative-links', 'unsafe-cross-origin-links', 'duplicate-ids', 'excessive-dom-size', 'readability-difficult',
  'hard-to-read', 'missing-social-meta', 'duplicate-social-meta', 'missing-h2', 'url-over-115-chars', 'url-has-parameters',
  'url-many-params', 'semantically-similar', 'alt-text-over-100', 'images-missing-size-attributes', 'js-dependent-links',
  'third-party-scripts-heavy', 'has-background-images', 'empty-buttons',
]);
const NOISE_PREFIX = ['a11y-', 'webmcp-', 'og-', 'h2-'];

export function isNoiseCheck(id) {
  const s = String(id ?? '');
  return NOISE.has(s) || NOISE_PREFIX.some((p) => s.startsWith(p));
}

const LINK_CHECKS = new Set(['broken-links', 'links-to-unreachable-host']);
const BOT_WALL = (code) => code === 403 || code === 429 || code === 999 || (code >= 500 && code <= 599);
const hostOf = (url) => { try { return new URL(url).host.replace(/^www\./, '').toLowerCase(); } catch { return null; } };

/** One page's evidence ("https://x/y (504)", one or more) says only bot walls on other sites. */
function onlyBotWalls(text, site) {
  const links = [...String(text ?? '').matchAll(/(https?:\/\/\S+?)\s*\((\d{3})\)/g)];
  return links.length > 0 && links.every(([, url, code]) => hostOf(url) !== site && BOT_WALL(Number(code)));
}

/** CVL-461 S11: one page of a finding that trueIssues leaves out — a link check whose page says only bot walls. */
export function botWalledOnly(issueId, text, siteUrl) {
  const site = hostOf(siteUrl);
  return Boolean(site) && LINK_CHECKS.has(String(issueId ?? '')) && onlyBotWalls(text, site);
}

/**
 * CVL-444 S1: the severity every reader shows (issue-severity.js effectiveSeverity) is set here, once, so
 * Site audit's list and tiles, the Expert grid, /report, the XLSX export, cvl_seo_audit and the dashboard
 * can never disagree.
 */
function withShownSeverity(issue) {
  const shown = effectiveSeverity(issue);
  return shown === issue?.severity ? issue : { ...issue, severity: shown };
}

/** The crawler's issues without the noise, and link checks without what a bot wall answered. */
export function trueIssues(issues, siteUrl) {
  const site = hostOf(siteUrl);
  const out = [];
  for (let issue of issues ?? []) {
    const id = String(issue?.issueId ?? issue?.id ?? '');
    if (isNoiseCheck(id)) continue;
    issue = withShownSeverity(issue);
    const evidence = issue?.evidence;
    if (!LINK_CHECKS.has(id) || !evidence || typeof evidence !== 'object' || !site) { out.push(issue); continue; }
    const pages = Object.keys(evidence).filter((page) => !onlyBotWalls(evidence[page], site));
    if (pages.length === Object.keys(evidence).length) { out.push(issue); continue; }
    if (pages.length === 0) continue;
    const dropped = Object.keys(evidence).length - pages.length;
    out.push({
      ...issue,
      evidence: Object.fromEntries(pages.map((p) => [p, evidence[p]])),
      samples: (issue.samples ?? []).filter((s) => pages.includes(s)),
      pageCount: Math.max(pages.length, Number(issue.pageCount ?? 0) - dropped),
    });
  }
  return out;
}

// CVL-388 S3 (Appendix B, seo4.md 1f): WHO ACTS. You fix it: words and links an owner edits in the
// site's editor. Not a problem: what the crawl records about itself or about pages that are meant to
// be that way. Your developer: everything else (templates, headers, markup, speed, redirects).
const YOU_FIX = new Set([
  'missing-title', 'title-too-long', 'title-too-short', 'title-duplicate', 'title-same-as-h1', 'missing-meta-description',
  'meta-description-too-long', 'meta-description-too-short', 'duplicate-description', 'irrelevant-meta-keywords', 'missing-h1',
  'h1-duplicate', 'h1-too-long', 'h1-has-alt-text', 'heading-hierarchy-broken', 'missing-alt-attribute', 'thin-content',
  'low-content-rate', 'low-relevance-content', 'duplicate-content', 'near-duplicate-content', 'orphan-page', 'near-orphan-page', 'unreachable-from-start',
  'links-without-anchor-text', 'non-descriptive-anchor-text', 'broken-links', 'links-to-redirects', 'outbound-http-links',
  'external-without-nofollow', 'double-escaped-entities', 'links-to-unreachable-host',
]);
const NOT_A_PROBLEM = new Set([
  'canonicalised', 'redirected-page', 'crawl-truncated', 'sitemap-coverage-is-a-sample', 'crawl-suite-disabled', 'crawl-rate-limited',
  'crawl-documents-missing', 'crawl-missed-declared-families',
]);

/** 'you_fix' | 'developer' | 'not_a_problem' for a crawler issue id. */
export function laneOf(id) {
  const s = String(id ?? '');
  return YOU_FIX.has(s) ? 'you_fix' : NOT_A_PROBLEM.has(s) ? 'not_a_problem' : 'developer';
}

/**
 * CVL-388 S3, pre-pass pp972: THE ONE TRUTH of a crawl's issues, for every surface that lists or
 * counts them (Site audit's list and tile, the dashboard's health, the XLSX, MCP, the share page):
 * noise checks off, bot-walled outside links not broken. `run` keeps its shape; only its issues change.
 */
export function trueRun(run) {
  if (!run?.summary || !Array.isArray(run.summary.issues)) return run;
  return { ...run, summary: { ...run.summary, issues: trueIssues(run.summary.issues, run.summary.run?.startUrl) } };
}
