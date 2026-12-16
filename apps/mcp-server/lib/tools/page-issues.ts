/**
 * ONE PAGE'S FINDINGS, COMPACT (backlog 9, 10, 68).
 *
 * The spider's page detail sends every finding with its fix text, and the same
 * fix text came back on every page that carried the finding (~600 tokens a
 * page). Here a finding is `{ id, severity, title, detail }`; the fix text is
 * served once per id, in `fix_catalog`, only when the caller asks for it.
 *
 * `detail` is read off the page's own stored checks — never composed. Where
 * the checks do not say which part failed, `detail` is null rather than a guess.
 */

import { effectiveSeverity, isPartialFileList } from '../../../web/src/dashboard/seo/issue-severity.js';
import { botWalledOnly, isNoiseCheck } from '../../../web/seo-audit-noise.mjs';

export interface SpiderIssue { id: string; title: string; severity: string; fix?: string | null }
export interface CompactIssue { id: string; severity: string; title: string; detail: string | null }

/** The spider's `*_present` check keys behind `missing-social-meta`, and the tag each one is. */
const SOCIAL_TAGS: ReadonlyArray<readonly [string, string]> = [
  ['og_title_present', 'og:title'],
  ['og_description_present', 'og:description'],
  ['og_image_present', 'og:image'],
  ['og_url_present', 'og:url'],
  ['og_type_present', 'og:type'],
  ['twitter_card_present', 'twitter:card'],
  ['twitter_title_present', 'twitter:title'],
  ['twitter_desc_present', 'twitter:description'],
  ['twitter_image_present', 'twitter:image'],
];

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The stored fact behind one finding on this page, or null when the checks do not carry it. */
export function issueDetail(id: string, page: Record<string, unknown> | null | undefined): string | null {
  if (!page) return null;
  const checks = (page.checks && typeof page.checks === 'object' ? page.checks : {}) as Record<string, unknown>;
  if (id === 'missing-social-meta') {
    const missing = SOCIAL_TAGS.filter(([key]) => checks[key] === false).map(([, tag]) => tag);
    return missing.length > 0 ? `missing: ${missing.join(', ')}` : null;
  }
  if (id === 'title-too-long' || id === 'title-too-short') {
    const n = num(page.titleLength);
    return n === null ? null : `the title is ${n} characters`;
  }
  if (id === 'meta-description-too-long' || id === 'meta-description-too-short') {
    const n = num(page.descriptionLength);
    return n === null ? null : `the meta description is ${n} characters`;
  }
  return null;
}

/** The findings as compact rows, and the fix text once per id. */
export function compactIssues(
  issues: SpiderIssue[],
  page: Record<string, unknown> | null | undefined,
): { issues: CompactIssue[]; fixes: Record<string, string> } {
  const fixes: Record<string, string> = {};
  const rows = issues.map((i) => {
    if (typeof i.fix === 'string' && i.fix !== '') fixes[i.id] = i.fix;
    // Backlog 10: the crawler now sends each finding's own detail (null when it kept nothing);
    // older crawls carry no such field, and fall back to the page's stored checks.
    const sent = (i as { detail?: unknown }).detail;
    const detail = sent === undefined ? issueDetail(i.id, page) : typeof sent === 'string' && sent !== '' ? sent : null;
    // CVL-444 S1: the same severity Site audit shows. On one page the finding's detail names the files;
    // a list cut short ("and 2 more") hides some, so the crawler's severity stands.
    const files = detail && !isPartialFileList(detail) ? detail.split(',').map((s) => s.trim()) : [];
    const severity = effectiveSeverity({ id: i.id, severity: i.severity, resources: files });
    return { id: i.id, severity, title: i.title, detail };
  });
  return { issues: rows, fixes };
}

/** CVL-463 #15: why Site audit does not count a finding this page carries. */
export const NOT_IN_AUDIT_WHY = {
  noise: 'Site audit does not count this check: it is not a ranking factor, it fires on every page of a template, or it is a known false positive.',
  bot_wall: 'Site audit does not count this: every link it names is on another site and answered 403, 429, 5xx or 999, which is a bot wall far more often than a dead page, and a person following it usually gets through.',
} as const;

export interface NotInAuditIssue extends CompactIssue { why: string }

/**
 * CVL-463 #15 (CVL-446 friction log): ONE PAGE'S FINDINGS, COUNTED AS SITE AUDIT COUNTS THEM. cvl_page_content listed
 * checks cvl_seo_audit's summary never counts (render-blocking-resources on most pages, h2-too-long, missing-social-meta),
 * so the page and the summary disagreed. The split uses the summary's own predicates (seo-audit-noise.mjs: noise checks
 * off, an outside link only a bot wall answered not broken; page-decisions.ts: the owner's marks and expected noindex),
 * so the two cannot drift. What is left out is never dropped: it comes apart with the reason.
 */
export function auditSplit(
  rows: CompactIssue[],
  siteUrl: string | null,
  // Review of #2427: the owner's own decisions the summary applies too (page-decisions.ts), id → why. They come first:
  // a finding the owner decided about says so, whatever else is true of it.
  decided: ReadonlyMap<string, string> = new Map(),
): { issues: CompactIssue[]; notInAudit: NotInAuditIssue[] } {
  const issues: CompactIssue[] = [];
  const notInAudit: NotInAuditIssue[] = [];
  for (const row of rows) {
    const why = decided.get(row.id);
    if (why !== undefined) notInAudit.push({ ...row, why });
    else if (isNoiseCheck(row.id)) notInAudit.push({ ...row, why: NOT_IN_AUDIT_WHY.noise });
    else if (botWalledOnly(row.id, row.detail, siteUrl)) notInAudit.push({ ...row, why: NOT_IN_AUDIT_WHY.bot_wall });
    else issues.push(row);
  }
  return { issues, notInAudit };
}

/** Whether a browser drew the page the crawl audited: true, false, or null when the crawl did not record it. */
export function renderedOf(page: Record<string, unknown> | null | undefined): boolean | null {
  const d = page?.renderDecision;
  return d === 'rendered' ? true : d === 'raw' ? false : null;
}
