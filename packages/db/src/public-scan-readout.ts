import { AGENT_ROWS, SCAN_CAP, SCAN_SCORE, SCAN_SCORE_MCP, TODO_WORDS } from './owner-words';
import { FREE_STEP } from './pricing-v2';
import type { AgentReadinessView, OpenFrame, ScanSummary } from './public-scan';
import { fixFirstSort, type FixFirstItem } from './fix-first-order';
import { impactClassOf } from './impact-classes';
// CVL-601 (epic CVL-599 S1): the SAME generated file the free result page reads (scripts/sync-scan-fixes.mjs, from the
// SEO room's catalogue; owner Q11: one source). An id with no entry has no fix (null), never invented text.
import SCAN_FIXES from '../../../Home Page/site/data/scan-fixes.json';

const fixOf = (id: string): string | null => (SCAN_FIXES as Record<string, { fix?: unknown }>)[id]?.fix as string ?? null;

/**
 * WHAT A FREE SCAN SAYS BACK (D7), printed only from the crawler's summary.
 *
 * Two halves of one answer: a JSON object with a declared shape, and a short
 * text readout for the model to repeat. Every number in the text is a number
 * the crawler sent — the score as it displayed it, its counts, its pages — and
 * the list is bulleted, not numbered, so even the list markers are not numbers
 * we made up (`public-scan.test.ts` checks every numeral). Where the crawler
 * withheld something (no score, no summary), the field is null and the text
 * says nothing about it rather than filling it in.
 */

export interface TopIssue {
  id: string;
  title: string;
  severity: string | null;
  pages_affected: number | null;
  /** Pages the score measured this issue on; null for an issue the score does not price. */
  pages_measured: number | null;
  /** What fixing it is worth in the score's own printed numbers; null when unpriced. */
  worth: string | null;
  site_wide: boolean;
  examples: string[];
  /** CVL-601: how to fix it, word for word from the SEO room's catalogue; null when the catalogue has none. */
  fix: string | null;
}

export interface ScanPayload {
  status: 'done';
  scan_id: string;
  target: string;
  pages_scanned: number | null;
  max_pages: number | null;
  /** `measured` (CVL-793 Q2): the checks the crawl ran, of every check the score's formula knows; null when the crawler
   *  sent no count, the score is Not assessed, or it counts no check. */
  score: { overall: number | null; display: string; measured: { ran: number; total: number } | null; parts: Array<{ name: string; score: number | null; display: string }> } | null;
  issue_counts: { critical: number; warning: number; info: number } | null;
  top_issues: TopIssue[];
  first_fix: { id: string; title: string; worth: string } | null;
  not_measured: string[];
  shell_pages: number | null;
  /** CVL-461 S53: noindex login, cart and account pages the crawler read from their address; their noindex is not raised. */
  not_a_problem_pages: { pages: number; examples: string[] } | null;
  agents: Record<string, unknown> | null;
  /** True when this answer reused a scan of the same site from the last 24 hours; null when not known from this call. */
  cached: boolean | null;
  scanned_at: string | null;
  report_url: string;
  /** CVL-560: only when the scan stopped at its cap and the site has more — the two ways on (owner-words SCAN_CAP). */
  next?: string;
  evidence: 'measured';
}

/** CVL-509: the crawler's reasons for a scan that read nothing of the site because its start page was a wall.
 *  CVL-541: 'rate-limited' (SEO-55), the site answered 429 at the start or at its robots.txt. */
const WALL_CODES = new Set(['location-blocked', 'crawler-refused', 'bot-wall', 'rate-limited']);

/** What an MCP answer says for a scan that ended without a result. A wall at the start page is not a scan to retry:
 *  it says the crawler could not read the site and that nothing was scored, in the crawler's own words. A site that
 *  asked the crawler to slow down may answer later; the crawler sends no time for that, so none is given. */
export function stoppedText(w: { status: string; reason: string | null; code?: string | null }): string {
  if (w.code && WALL_CODES.has(w.code) && w.reason) {
    const later = w.code === 'rate-limited' ? ' You can try cvl_public_seo_scan again later; the crawler gave no time to come back.' : '';
    return `The crawler could not read the site: ${w.reason}. Nothing was scored, so there is no result to show.${later}`;
  }
  return `The scan stopped before it finished (${w.status})${w.reason ? `: ${w.reason}` : ''}. Nothing was invented in its place; you can try cvl_public_seo_scan again.`;
}

export const reportUrl = (site: string, scanId: string, page: '/seo-audit' | '/agent-readiness' = '/seo-audit') =>
  `${site}${page}?scan=${encodeURIComponent(scanId)}`;

const TOP = 3;
const EXAMPLES = 3;

type Score = NonNullable<ScanSummary['score']>;

/** CVL-793 Q2: the crawler's count as the free page reads it (seo-audit-score.js): whole numbers, ran of a total above 0,
 *  and nothing beside a Not assessed score. */
function measuredOf(o: Score['overall']): { ran: number; total: number } | null {
  const m = o.measured;
  return m && Number.isInteger(m.ran) && Number.isInteger(m.total) && m.total > 0 && m.ran >= 0 && m.ran <= m.total
    && o.state !== 'not-assessed' ? { ran: m.ran, total: m.total } : null;
}

function worth(line: Score['fixFirst'][number], floored: boolean): string {
  if (floored) return `costs ${line.deductionDisplay} points in ${line.pillarLabel}`;
  if (line.inOverall) return `+${line.pointsDisplay} points`;
  return `+${line.pillarPointsDisplay} in ${line.pillarLabel}`;
}

/** The top 3, worst first (CVL-446); within a severity the score's fix-first order, then the findings it does not price. */
function topIssues(s: ScanSummary, sharedOrder = false): TopIssue[] {
  const top = s.topIssues ?? [];
  const samples = (id: string) => (top.find((t) => t.id === id)?.samples ?? []).slice(0, EXAMPLES);
  const out: TopIssue[] = [];
  const floored = new Set((s.score?.pillars ?? []).filter((p) => p.floored).map((p) => p.id));
  // CVL-461 S13: the keys the one fix-first order reads, by id: the crawler's class when it sends one
  // (SPIDER_FIXFIRST_V2), else the copy table's, as the room reads it (impact-classes.ts).
  const keys = new Map<string, Pick<FixFirstItem, 'impactClass' | 'unconfirmed'>>();
  for (const l of s.score?.fixFirst ?? []) {
    keys.set(l.issueId, { impactClass: impactClassOf(l.issueId, l.impactClass), unconfirmed: l.unconfirmed });
    out.push({
      id: l.issueId, title: l.title, severity: l.severity, pages_affected: l.pagesAffected, pages_measured: l.pagesMeasured,
      worth: worth(l, floored.has(l.pillar)), site_wide: l.siteLevel, examples: samples(l.issueId), fix: fixOf(l.issueId),
    });
  }
  for (const t of top) {
    if (!keys.has(t.id)) keys.set(t.id, { impactClass: impactClassOf(t.id, t.impactClass) });
    if (out.some((o) => o.id === t.id)) continue;
    const siteWide = t.scope === 'run';
    out.push({
      id: t.id, title: t.title ?? t.id, severity: t.severity ?? null, pages_affected: siteWide ? null : t.pageCount ?? null, pages_measured: null,
      worth: null, site_wide: siteWide, examples: (t.samples ?? []).slice(0, EXAMPLES), fix: fixOf(t.id),
    });
  }
  // CVL-446 (scan 69434b3f counted a warning it never named): worst first, so a critical or warning is never left out
  // for a note; within a severity, the order above (the score's fix-first, then the crawler's).
  // CVL-510: with the crawler's business order, that order alone; the readout ranks nothing itself.
  const order = s.order;
  if (order) return out.map((o, i) => ({ o, i })).sort((a, b) => at(order, a.o.id) - at(order, b.o.id) || a.i - b.i)
    .map(({ o }) => o).slice(0, TOP);
  // CVL-461 S13 (seo_shared_order): without one, the room's one fix-first order.
  if (sharedOrder) {
    return fixFirstSort(out, (o) => ({ id: o.id, severity: o.severity ?? '', pageCount: o.pages_affected ?? 0, pages: o.examples, ...keys.get(o.id) }))
      .slice(0, TOP);
  }
  return out.map((o, i) => ({ o, i })).sort((a, b) => (RANK[a.o.severity ?? ''] ?? 3) - (RANK[b.o.severity ?? ''] ?? 3) || a.i - b.i)
    .slice(0, TOP).map(({ o }) => o);
}
/** Where `id` stands in the crawler's order; one it does not list goes after every listed one. */
const at = (order: readonly string[], id: string) => { const i = order.indexOf(id); return i === -1 ? order.length : i; };
const RANK: Record<string, number> = { critical: 0, warning: 1, info: 2 };

function host(target: string): string {
  return target.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

/** CVL-560: the scan read as many pages as it may and the site has more (its sitemap lists more, or pages were still
 *  queued): the free account and SEO reports, in the page's words. A sitemap count that is a lower bound is never
 *  printed as the total, and credits are named only for a sitemap over Free's pages. */
function capNext(s: ScanSummary | null, max: number | null, queued: number, target: string, scanId: string, site: string): string | undefined {
  const opened = s?.pagesOpened;
  if (typeof opened !== 'number' || !max || opened < max) return undefined;
  const listed = typeof s?.sitemapDeclared === 'number' ? s.sitemapDeclared : 0;
  if (listed <= opened && queued <= 0) return undefined;
  const head = listed > opened && s?.sitemapDeclaredIsLowerBound !== true
    ? SCAN_CAP.headSitemap.replace('{opened}', String(opened)).replace('{listed}', listed.toLocaleString('en-US'))
    : SCAN_CAP.headNoSitemap.replace('{opened}', String(opened));
  return [
    head,
    `${SCAN_CAP.join}: ${site}/start?scan=${encodeURIComponent(scanId)}.`,
    SCAN_CAP.joinLine,
    ...(listed > FREE_STEP.pagesPerMonth ? [SCAN_CAP.credits] : []),
    `${SCAN_CAP.continue}: ${site}/app/#/seo-reports?url=${encodeURIComponent(target)}`,
  ].join(' ');
}

export function scanResult(
  scanId: string,
  watch: { summary: ScanSummary | null; open: OpenFrame | null; queued?: number },
  meta: { target: string | null; cached: boolean | null; scannedAt: string | null },
  site: string,
  { sharedOrder = false }: { sharedOrder?: boolean } = {},
): { payload: ScanPayload; text: string } {
  const s = watch.summary;
  const target = meta.target ?? watch.open?.startUrl ?? '';
  const startedAt = typeof watch.open?.startedAt === 'number' ? new Date(watch.open.startedAt).toISOString() : null;
  const score = s?.score && s.score.overall ? s.score : null;
  const issues = s ? topIssues(s, sharedOrder) : [];
  // CVL-510: the first fix is the priced line that comes first in the crawler's order, when it sends one.
  // CVL-461 S13: without one, under the shared order, the priced finding that order puts first, not the most points.
  const first = s?.order && score ? [...score.fixFirst].sort((a, b) => at(s.order!, a.issueId) - at(s.order!, b.issueId))[0]
    : sharedOrder && score
    ? fixFirstSort(score.fixFirst, (l) => ({ id: l.issueId, severity: l.severity, pageCount: l.pagesAffected ?? 0, impactClass: impactClassOf(l.issueId, l.impactClass),
      unconfirmed: l.unconfirmed, pages: (s?.topIssues ?? []).find((t) => t.id === l.issueId)?.samples ?? [] }))[0]
    : score?.fixFirst[0];
  const sev = s?.severity;
  const payload: ScanPayload = {
    status: 'done',
    scan_id: scanId,
    target,
    pages_scanned: typeof s?.pagesOpened === 'number' ? s.pagesOpened : null,
    max_pages: typeof watch.open?.maxPages === 'number' ? watch.open.maxPages : null,
    score: score
      ? { overall: score.overall.value, display: score.overall.display, measured: measuredOf(score.overall), parts: score.pillars.map((p) => ({ name: p.label, score: p.value, display: p.display })) }
      : null,
    issue_counts: sev ? { critical: sev.critical ?? 0, warning: sev.warning ?? 0, info: sev.info ?? 0 } : null,
    top_issues: issues,
    first_fix: first ? { id: first.issueId, title: first.title, worth: worth(first, (s?.score?.pillars ?? []).some((p) => p.floored && p.id === first.pillar)) } : null,
    not_measured: s?.notMeasured ?? [],
    shell_pages: typeof s?.shellPages === 'number' ? s.shellPages : null,
    not_a_problem_pages: s?.onPurpose && s.onPurpose.count > 0
      ? { pages: s.onPurpose.count, examples: (s.onPurpose.samples ?? []).slice(0, EXAMPLES) } : null,
    agents: s?.agents ?? null,
    cached: meta.cached,
    scanned_at: meta.cached && meta.scannedAt ? meta.scannedAt : startedAt,
    report_url: reportUrl(site, scanId),
    evidence: 'measured',
  };
  const next = capNext(s, payload.max_pages, watch.queued ?? 0, target, scanId, site);
  if (next) payload.next = next;
  return { payload, text: scanText(payload, meta, site) };
}

function scanText(p: ScanPayload, meta: { cached: boolean | null; scannedAt: string | null }, site: string): string {
  const lines: string[] = [];
  const reused = meta.cached && meta.scannedAt ? ` This reuses a scan of the same site that finished ${meta.scannedAt}.` : meta.cached ? ' This reuses a recent scan of the same site.' : '';
  if (p.pages_scanned === null) {
    lines.push(`Free SEO scan of ${host(p.target)} finished, but the crawler did not send its summary.${reused} The full result is at the link below.`);
    lines.push(`Full report: ${p.report_url}`);
    return lines.join('\n');
  }
  if (p.pages_scanned === 0) {
    lines.push(`Free SEO scan of ${host(p.target)}: the crawl ran but the server returned no page we could read. That usually means it blocked us, or the address is not serving a website.`);
    lines.push(`Full report: ${p.report_url}`);
    return lines.join('\n');
  }
  lines.push(`Free SEO scan of ${host(p.target)}: ${p.pages_scanned === 1 ? 'the one page' : `${p.pages_scanned} pages`} opened and audited.${reused}`);
  if (p.score) {
    lines.push(`Score: ${p.score.display}. Parts: ${p.score.parts.map((x) => `${x.name} ${x.display}`).join(' · ')}.`);
    const m = p.score.measured;
    // CVL-793 Q2: the free page's count; the full crawl (an account's crawl of the whole site) only when a check did not
    // run, in the owner's words for this result (7 Nov).
    if (m) lines.push(`${SCAN_SCORE.measured.replace('{ran}', String(m.ran)).replace('{total}', String(m.total))}.${m.ran < m.total ? ` ${SCAN_SCORE_MCP.fullCrawl}: ${site}/start` : ''}`);
  }
  if (p.issue_counts) {
    const c = p.issue_counts;
    lines.push(`Found: ${c.critical} critical, ${c.warning} ${c.warning === 1 ? 'warning' : 'warnings'}, ${c.info} ${c.info === 1 ? 'note' : 'notes'}.`);
  }
  if (p.top_issues.length) {
    lines.push('Top issues:');
    for (const i of p.top_issues) {
      const where = i.site_wide ? 'site-wide'
        : i.pages_affected === null ? null
        : i.pages_measured !== null ? `on ${i.pages_affected} of ${i.pages_measured} pages`
        : `on ${i.pages_affected === 1 ? '1 page' : `${i.pages_affected} pages`}`;
      const bits = [i.severity, where, i.worth ? `worth ${i.worth}` : null].filter(Boolean).join(', ');
      lines.push(`- ${i.title}${bits ? ` — ${bits}` : ''}.${i.examples.length ? ` Examples: ${i.examples.join(', ')}` : ''}${i.fix ? ` How to fix: ${i.fix}` : ''}`);
    }
  }
  if (p.first_fix) lines.push(`First fix: ${p.first_fix.title} (${p.first_fix.worth}).`);
  if (p.not_measured.length) lines.push(`Not checked on this scan: ${p.not_measured.join(', ')}.`);
  if (p.shell_pages && p.shell_pages > 0) {
    lines.push(`${p.shell_pages === 1 ? 'One page builds' : `${p.shell_pages} pages build`} its content in the browser, so its text and headings were not judged — we read the HTML the server sent.`);
  }
  if (p.not_a_problem_pages) {
    const k = p.not_a_problem_pages;
    lines.push(`${TODO_WORDS.notAProblem}: ${k.pages === 1 ? 'one login, cart or account page is' : `${k.pages} login, cart or account pages are`} kept out of search, which is normal.${k.examples.length ? ` Examples: ${k.examples.join(', ')}` : ''}`);
  }
  const a = p.agents as { listed?: number; notProbed?: number; reachable?: number; refused?: number; undetermined?: number } | null;
  if (a && typeof a.listed === 'number' && typeof a.notProbed === 'number' && a.listed - a.notProbed > 0) {
    lines.push(`AI agents: of the ${a.listed} AI crawlers and assistants on our list, ${a.reachable ?? 0} got the pages when we asked in their name and ${a.refused ?? 0} were refused${a.undetermined ? `; for ${a.undetermined} we could not tell` : ''}${a.notProbed ? `; ${a.notProbed} not asked` : ''}. cvl_public_agent_readiness has the detail.`);
  }
  lines.push(`Full report: ${p.report_url}`);
  return lines.join('\n');
}

export function runningResult(scanId: string, target: string | null, crawled: number, site: string, nextTool = 'cvl_public_seo_scan_result') {
  const report = reportUrl(site, scanId);
  const payload = {
    status: 'running' as const,
    scan_id: scanId,
    target,
    pages_opened_so_far: crawled,
    report_url: report,
    next: `Call ${nextTool} with this scan_id.`,
    evidence: 'measured' as const,
  };
  const text = `The scan${target ? ` of ${host(target)}` : ''} is still running (${crawled === 1 ? '1 page' : `${crawled} pages`} opened so far). Call ${nextTool} with scan_id ${scanId} in a little while, or watch it live at ${report}`;
  return { payload, text };
}

export function readinessResult(scanId: string, view: AgentReadinessView, site: string) {
  const a = view.assessment;
  const ai = view.aiAccess;
  const payload = {
    status: 'done' as const,
    scan_id: scanId,
    target: view.target,
    level: a ? { code: a.level.code, name: a.level.name, held_at: a.level.heldAt?.because ?? null, next: a.level.heldAt?.next ?? null, not_measured: a.level.notMeasured } : null,
    no_level_reason: a ? null : view.reason,
    parts: a ? a.pillars.map((p) => ({ name: p.name, adopted: p.adopted, score: p.score, display: p.display })) : [],
    ai_agents: ai
      ? { robots_txt: ai.robotsTxt, llms_txt: ai.llmsTxt, agents: ai.agents.map((g) => ({ agent: g.agent, vendor: g.vendor, purpose: g.purpose, robots_allows: g.robots_allows, live_verdict: g.live_verdict })) }
      : null,
    pages_considered: view.pagesConsidered,
    // CVL-461 S17: when the site's probes were sent, present only when the crawler recorded it.
    ...(typeof view.checkedAt === 'string' ? { checked_at: view.checkedAt } : {}),
    report_url: reportUrl(site, scanId, '/agent-readiness'),
    evidence: 'measured' as const,
  };
  const lines: string[] = [];
  if (a) {
    lines.push(`Agent readiness of ${host(view.target)}: ${a.level.code ? `${a.level.code} ` : ''}${a.level.name}.${a.level.heldAt ? ` Held here because ${a.level.heldAt.because}` : ''}`);
    if (a.pillars.length) lines.push(`Parts: ${a.pillars.map((p) => `${p.name} ${p.display}`).join(' · ')}.`);
  } else {
    lines.push(`Agent readiness of ${host(view.target)}: the crawler did not assess a level for this scan.`);
  }
  if (typeof view.checkedAt === 'string') lines.push(`Checked on ${view.checkedAt.slice(0, 10)} (UTC); a scan within 7 days of that, against the same robots.txt, reuses that check.`);
  if (ai) {
    const yesNo = (v: boolean | null) => (v === null ? 'could not be read' : v ? 'found' : 'not found');
    lines.push(`robots.txt ${yesNo(ai.robotsTxt)}; llms.txt ${yesNo(ai.llmsTxt)}.`);
    for (const g of ai.agents) {
      // CVL-798: as the free tool's table says it (agent-readiness-agents.js robotsCell): a rule is quoted only when the
      // site served the file, and a null (robots.txt could not be read) is never "keeps it out".
      const robots = ai.robotsTxt === true
        ? AGENT_ROWS.robots[g.robots_allows === true ? 'allowed' : g.robots_allows === false ? 'blocked' : 'unknown']
        : ai.robotsTxt === false ? AGENT_ROWS.robots.none : AGENT_ROWS.robots.unknown;
      const asked = (AGENT_ROWS.live as Record<string, string>)[g.live_verdict];
      lines.push(`- ${g.agent} (${g.vendor}): ${robots}; ${asked ? asked[0]!.toLowerCase() + asked.slice(1) : `our request in its name: ${g.live_verdict}`}.`);
    }
  }
  lines.push(`Full view: ${payload.report_url}`);
  return { payload, text: lines.join('\n') };
}
