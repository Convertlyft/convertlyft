import { describe, expect, it } from 'vitest';
import { NOT_IN_AUDIT_WHY, auditSplit, compactIssues } from '../lib/tools/page-issues';
import { trueIssues } from '../../web/seo-audit-noise.mjs';

/* [removed when published: a note that named a real site or a private business detail] */
describe('compactIssues reads the crawler’s per-finding detail', () => {
  it('uses the detail the crawler sent', () => {
    const { issues } = compactIssues(
      [{ id: 'broken-links', severity: 'critical', title: 'Broken links', fix: 'Fix them', detail: '/links/missing.html (404)' } as never],
      {},
    );
    expect(issues[0]!.detail).toBe('/links/missing.html (404)');
  });

  it('falls back to the stored checks for a crawl made before the crawler sent detail', () => {
    const { issues } = compactIssues(
      [{ id: 'title-too-long', severity: 'info', title: 'Title too long' } as never],
      { titleLength: 72, title: 'x'.repeat(72) },
    );
    expect(issues[0]!.detail).toBe('the title is 72 characters');
  });

  it('a null or empty detail from the crawler is null, never prose we composed', () => {
    const { issues } = compactIssues(
      [{ id: 'broken-links', severity: 'critical', title: 'Broken links', detail: null } as never, { id: 'broken-links', severity: 'critical', title: 'Broken links', detail: '' } as never],
      {},
    );
    expect(issues.map((i) => i.detail)).toEqual([null, null]);
  });
});

/**
 * CVL-463 #15 (CVL-446 friction log): cvl_page_content listed issues cvl_seo_audit's summary never counts
 * (render-blocking-resources on most pages, h2-too-long, missing-social-meta), so the two disagreed. A page's issues are
 * now split by the SAME predicates the summary uses (apps/web/seo-audit-noise.mjs): what Site audit counts, and what
 * it leaves out with the reason. Never dropped silently.
 */
describe('auditSplit: one page’s issues, counted as Site audit counts them', () => {
  const row = (id: string, detail: string | null = null) => ({ id, severity: 'info', title: id, detail });
  const SITE = 'https://shop.example';

  it('a noise check is left out with its reason; a counted one stays', () => {
    const { issues, notInAudit } = auditSplit([row('render-blocking-resources'), row('title-too-long'), row('h2-too-long'), row('missing-social-meta')], SITE);
    expect(issues.map((i) => i.id)).toEqual(['title-too-long']);
    expect(notInAudit.map((i) => i.id)).toEqual(['render-blocking-resources', 'h2-too-long', 'missing-social-meta']);
    expect(notInAudit.every((i) => i.why === NOT_IN_AUDIT_WHY.noise)).toBe(true);
  });

  it('a broken link only a bot wall answered on another site is left out; one on this site, or a 404, is counted', () => {
    const walled = row('broken-links', 'https://www.linkedin.com/company/x (999), https://other.example/a (503)');
    const own = row('broken-links', 'https://shop.example/gone (403)');
    const dead = row('broken-links', 'https://other.example/gone (404), https://www.linkedin.com/company/x (999)');
    const { issues, notInAudit } = auditSplit([walled, own, dead], SITE);
    expect(notInAudit).toEqual([{ ...walled, why: NOT_IN_AUDIT_WHY.bot_wall }]);
    expect(issues).toEqual([own, dead]);
  });

  it('an owner decision (review of #2427) leaves a finding out with its own why, before noise or bot walls', () => {
    const decided = new Map([['title-too-long', 'marked'], ['render-blocking-resources', 'also marked']]);
    const { issues, notInAudit } = auditSplit([row('title-too-long'), row('render-blocking-resources'), row('missing-description')], SITE, decided);
    expect(issues.map((i) => i.id)).toEqual(['missing-description']);
    expect(notInAudit.map((i) => [i.id, i.why])).toEqual([['title-too-long', 'marked'], ['render-blocking-resources', 'also marked']]);
  });

  it('with no site address, no link is judged a bot wall (as the summary)', () => {
    expect(auditSplit([row('broken-links', 'https://other.example/a (503)')], null).issues).toHaveLength(1);
  });

  it('the split counts exactly what the summary counts, for every kind of check (parity with trueIssues)', () => {
    const ids = ['render-blocking-resources', 'csp-allows-unsafe-inline', 'missing-hsts', 'missing-social-meta', 'duplicate-ids',
      'readability-difficult', 'a11y-color-contrast', 'webmcp-missing', 'og-image-small', 'h2-too-long', 'missing-h2',
      'title-too-long', 'missing-description', 'thin-content', 'broken-links', 'links-to-unreachable-host', 'canonicalised'];
    const details: Record<string, string> = { 'broken-links': 'https://other.example/a (429)', 'links-to-unreachable-host': 'https://shop.example/x (404)' };
    const page = '/p';
    const summary = trueIssues(ids.map((id) => ({ issueId: id, severity: 'info', evidence: details[id] ? { [page]: details[id] } : undefined })), SITE)
      .map((i: { issueId: string }) => i.issueId);
    const { issues } = auditSplit(ids.map((id) => row(id, details[id] ?? null)), SITE);
    expect(issues.map((i) => i.id)).toEqual(summary);
  });
});
