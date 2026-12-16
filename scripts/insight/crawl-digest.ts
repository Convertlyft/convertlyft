/**
 * #3/#6 (touch-ups 2026-10-11): THE CRAWL'S OWN FINDINGS, as the weekly digest
 * hands them to the SEO rules.
 *
 * The digest used to rebuild the crawl's problems from each row's `checks`
 * through the room's check→issue dictionary (`CHECK_TO_ISSUE`), which was
 * written for the old provider and knows 4 of the 35 problem types the crawler
 * [removed when published: a note that named a real site or a private business detail]
 * on how many pages, with a sample of them: `summary.issues[]`. This reads
 * that, gated exactly as the SEO room gates it (`rendersInRoom`: the copy
 * table's reviewed words AND this crawler build's verdict), with the severity
 * read through the room's override (`effectiveSeverity`, touch-ups #24).
 *
 * PAGES THAT LOOK DELIBERATE ARE SET ASIDE (#6, owner Q4): the cart, a
 * checkout, an account page, a thank-you page and the site's search results
 * (any language), by path; the crawler's own rule-based `page_type_search`;
 * and its model's answers (`judged_*`) only where this build verified them
 * and they are not null. Set aside is counted and said, never silent.
 *
 * WHICH PAGES. The crawler stores up to ten sample pages per finding. For the
 * problems that will be listed on their own, `withIssuePages` reads the full
 * list (one page of up to 500 rows per problem) from the crawler; anything
 * else says it is a sample.
 */

import { deliberateKind, pathLocale } from '../../packages/db/src/insight/page-intent';
import { judgementMayAct, pageLanguage } from '../../packages/db/src/insight/judgement-languages';
import type { PageTypeLookup } from '../../packages/db/src/insight/type-gate';
import { pagePathKey } from '../../packages/db/src/page-types/path-key';
import {
  CRAWL_STALE_DAYS, chipOf, crawlAgeDays, selectCrawlProblems, type CrawlProblem,
} from '../../packages/db/src/insight/crawl-problems';
import { blocksOnlyPlatformFiles, effectiveSeverity } from '../../apps/web/src/dashboard/seo/issue-severity.js';
// @ts-expect-error — plain ESM JavaScript, no types.
import { copyFor, isWritable, rendersInRoom } from '../../apps/web/src/dashboard/seo/copy-table.js';
// @ts-expect-error — same.
import { indexPixelPaths, pixelPathOf } from '../../apps/web/src/dashboard/seo/page-impact.js';
// @ts-expect-error — same.
import { spiderRowsPage } from '../../apps/web/seo-spider-client.mjs';
import { auditTruth } from '../../apps/web/seo-full-crawl.mjs';
// @ts-expect-error — same.
import { setAsideByAddress, withSetAside } from '../../apps/web/src/dashboard/seo/set-aside.js';
import { readerMayAct } from '../../apps/web/src/dashboard/seo/reader-gate.js';
import { roomClass } from '../../packages/db/src/fix-first-order';

/** Rows one problem's page list is read as, at most (one crawler page). */
const ISSUE_PAGE_LIMIT = 500;
/** Problems whose page list one weekly run reads from the crawler, at most. */
const ISSUE_READS_MAX = 16;

/** noindex problems, where the model's "this noindex looks deliberate" counts. */
const NOINDEX_IDS = new Set(['blocked-by-directive', 'meta-robots-none', 'noindex-page']);

/**
 * The languages the crawler's judgement harness has a field for
 * [removed when published: a note that named a real site or a private business detail]
 * The crawl payload lists only the VERIFIED fields, so a language missing from
 * it may be one that failed; this list is how the two are told apart.
 */
const JUDGED_LANGUAGES = new Set(['ar', 'en', 'es']);

/**
 * The verdict field a page's model answers are judged under: its own
 * language's (`judgements.ar` for a page under `/ar/`) whenever the crawler
 * judges that language — verified or not, with no fallback — and English
 * only when the crawler has no field for that language at all.
 */
export function judgementField(url: string): string {
  const lang = pathLocale(url);
  return lang && JUDGED_LANGUAGES.has(lang) ? `judgements.${lang}` : 'judgements.en';
}

/** PT13: the trusted page types whose crawl problems are there on purpose, as `deliberateKind` says them. */
const DELIBERATE_TYPES: Partial<Record<string, string>> = { cart: 'cart', checkout: 'checkout', thank_you: 'thank-you' };

/** Why a crawled page looks deliberate, or null. When its address says nothing, a TRUSTED page type
 *  (Confirmed, or a platform convention) of cart, checkout or thank-you sets it aside too; an
 *  estimated or Needs-you type never does. */
export function deliberateWhy(url: string, row: any, issueId: string, crawler: any, pageTypes?: PageTypeLookup): string | null {
  const kind = deliberateKind(url);
  if (kind) return kind;
  const trusted = pageTypes?.get(pagePathKey(url))?.trusted;
  const typed = trusted ? DELIBERATE_TYPES[trusted] : undefined;
  if (typed) return typed;
  const checks = row?.checks ?? {};
  if (checks.page_type_search === true) return 'search';
  const fields: unknown[] = Array.isArray(crawler?.verifiedFields) ? crawler.verifiedFields : [];
  if (fields.includes('pageType') && checks.judged_page_type_search === true) return 'search';
  // CVL-444 S3 (D26): only a language with a measured bar may set a finding aside; the crawler's own verified field
  // is not that bar (judgements.ar was verified on 2 replies), so an Arabic noindex problem is never dropped here.
  if (NOINDEX_IDS.has(issueId) && fields.includes(judgementField(url)) && checks.judged_noindex_accidental === false
    && judgementMayAct(pageLanguage(row?.pageFacts?.lang, pathLocale(url)))) {
    return 'deliberate noindex';
  }
  return null;
}

const urlOf = (r: any): string | null => (typeof r === 'string' ? r : typeof r?.url === 'string' ? r.url : null);

/**
 * CVL-461 S29: a listed page the owner marked Not a problem for this finding ('mark': not counted at all), or, with
 * seo_noindex_premark on, a noindex page the crawler's page reader judged deliberate ('reader': set aside, as a
 * deliberate page is) — the same pages Site audit, the dashboard and the MCP leave out (seo-audit-issue-types.mjs).
 */
export function markedOrPremarked(raw: Record<string, any> | null, issueId: string, row: any, url: string, crawler: any): 'mark' | 'reader' | null {
  if ((raw?.notAProblem?.[issueId] ?? []).includes(url)) return 'mark';
  if (raw?.premark !== true || !NOINDEX_IDS.has(issueId)) return null;
  // The crawler's stored answer (judged_noindex_deliberate_v2, true only at the D5 floor) on the row the digest read
  // from /rows, or `judged` on an issue-pages row; through the one gate every door uses (reader-gate.js).
  const judged = row?.checks?.judged_noindex_deliberate_v2 === true || row?.judged === 'deliberate';
  return judged && readerMayAct(url, row?.pageFacts?.lang ?? row?.lang, crawler) ? 'reader' : null;
}

/** The problems of the newest crawl, and the pages set aside, as paths. */
export function crawlProblemsOf(
  raw: Record<string, any> | null,
  pageTypes?: PageTypeLookup,
): { problems: CrawlProblem[]; setAside: string[] } {
  if (raw?.truth === true) return truthProblemsOf(raw);
  const crawl = raw?.crawl;
  const summary = crawl?.summary;
  const crawler = summary?.crawler ?? null;
  const rows: any[] = Array.isArray(crawl?.pages) ? crawl.pages : [];
  const byUrl = new Map(rows.map((r) => [urlOf(r), r] as const));
  const fetched: Record<string, any[]> = crawl?.issuePages ?? {};
  const pixel = indexPixelPaths(raw?.paths ?? []);
  const setAside = new Set<string>();
  const problems: CrawlProblem[] = [];
  const purposeful = onPurposeOf(raw);
  for (const issue of Array.isArray(summary?.issues) ? summary.issues : []) {
    const id = String(issue?.issueId ?? issue?.id ?? '');
    if (!id || !rendersInRoom(id, crawler) || purposeful.has(id)) continue;
    const reported = Math.max(0, Number(issue?.pageCount) || 0);
    const read = fetched[id];
    const listed: any[] = read ?? (Array.isArray(issue?.samples) ? issue.samples : []);
    const complete = read ? read.length >= reported : listed.length >= reported;
    const kept: string[] = [];
    let aside = 0;
    let marked = 0;
    for (const r of listed) {
      const url = urlOf(r);
      if (!url) continue;
      const held = markedOrPremarked(raw, id, typeof r === 'string' ? byUrl.get(url) : r, url, crawler);
      if (held === 'mark') { marked += 1; continue; }
      if (held === 'reader' || deliberateWhy(url, typeof r === 'string' ? byUrl.get(url) : r, id, crawler, pageTypes)) {
        aside += 1;
        setAside.add(pixelPathOf(url) ?? url);
      } else kept.push(url);
    }
    const pageCount = complete ? kept.length : Math.max(0, reported - aside - marked);
    // Every page it is on looks deliberate: not a problem to raise.
    if (reported > 0 && pageCount === 0) continue;
    let sessions = 0;
    let conversions = 0;
    let unmeasured = 0;
    for (const url of kept) {
      const hit = pixel.get(pixelPathOf(url) ?? '');
      if (!hit) {
        unmeasured += 1;
        continue;
      }
      sessions += Number(hit.sessions) || 0;
      conversions += Number(hit.conversions) || 0;
    }
    const copy = copyFor(id);
    const sev = String(effectiveSeverity(issue) ?? 'info');
    problems.push({
      id,
      title: copy?.title ?? String(issue?.title ?? id),
      why: copy?.why ?? null,
      fix: copy?.howToFix ?? (typeof issue?.fix === 'string' ? issue.fix : null),
      severity: sev === 'critical' || sev === 'warning' ? sev : 'info',
      // CVL-461 S13 (D3): under seo_shared_order, the crawler's class when it sent one (SPIDER_FIXFIRST_V2); else the copy table's.
      impactClass: raw?.sharedOrder === true && typeof issue?.impactClass === 'string' ? roomClass(issue.impactClass) : copy?.impactClass ?? null,
      checkKind: copy?.kind ?? null,
      writable: isWritable(id) === true,
      pageCount,
      pages: kept,
      pagesComplete: complete,
      setAside: aside,
      sessions,
      conversions,
      unmeasuredPages: unmeasured,
      platformOnly: blocksOnlyPlatformFiles(issue),
    });
  }
  return { problems, setAside: [...setAside] };
}

/**
 * CVL-463 item 27: the findings the owner marked on purpose (0333, seoBlob's `onPurpose`), which Site audit lists apart
 * and never counts: not raised as a problem on either path. The owner's own decision, so nothing is said about it here.
 */
function onPurposeOf(raw: Record<string, any> | null): Set<string> {
  return new Set(Array.isArray(raw?.onPurpose) ? raw.onPurpose.map(String) : []);
}

/**
 * CVL-444 S2 (seo_digest_audit_truth; raw.truth, set by windows.ts): the problems exactly as Site audit lists
 * them (run-shown.js): the crawl's issues through `auditTruth` (noise off, bot walls not broken, cleared by
 * a later list re-check) less the pages set aside by address (set-aside.js). Each problem keeps that card's
 * page count, so "Show me" lands on a card with the same number. The page list is the full one when the
 * crawler gave it (withIssuePages), less the same set-aside and cleared pages.
 */
function truthProblemsOf(raw: Record<string, any>): { problems: CrawlProblem[]; setAside: string[] } {
  const crawl = raw.crawl;
  const summary = crawl?.summary;
  const crawler = summary?.crawler ?? null;
  const fetched: Record<string, any[]> = crawl?.issuePages ?? {};
  // CVL-461 S29: a sample URL's own row (its checks), as the sample path reads it.
  const byUrl = new Map((Array.isArray(crawl?.pages) ? crawl.pages : []).map((r: any) => [urlOf(r), r] as const));
  const pixel = indexPixelPaths(raw.paths ?? []);
  const truth = auditTruth(summary ? { summary } : null, raw.recheck ?? null);
  const shown = withSetAside(truth);
  const cleared = new Map<string, Set<string>>();
  for (const c of shown?.summary?.cleared ?? []) cleared.set(String(c.issueId), new Set(c.pages ?? []));
  const setAside = new Set<string>();
  const problems: CrawlProblem[] = [];
  const purposeful = onPurposeOf(raw);
  for (const issue of Array.isArray(shown?.summary?.issues) ? shown.summary.issues : []) {
    const id = String(issue?.issueId ?? issue?.id ?? '');
    if (!id || !rendersInRoom(id, crawler) || purposeful.has(id)) continue;
    let pageCount = Math.max(0, Number(issue?.pageCount) || 0);
    const gone = cleared.get(id);
    const kept: string[] = [];
    for (const r of fetched[id] ?? (Array.isArray(issue?.samples) ? issue.samples : [])) {
      const url = urlOf(r);
      if (!url || gone?.has(url)) continue;
      const held = markedOrPremarked(raw, id, typeof r === 'string' ? byUrl.get(url) : r, url, crawler);
      // Site audit's card count already leaves out the address set-aside; an owner mark or the page reader's
      // pre-mark on any other page is taken off it here, as Site audit's issue types take it off (#1620 reviews).
      const byAddress = setAsideByAddress(url);
      if (held && !byAddress) pageCount = Math.max(0, pageCount - 1);
      if (byAddress || held === 'reader') setAside.add(pixelPathOf(url) ?? url);
      else if (held !== 'mark') kept.push(url);
    }
    // Every page it was on is marked or pre-marked: not a problem to raise.
    if (pageCount === 0 && Number(issue?.pageCount) > 0) continue;
    let sessions = 0;
    let conversions = 0;
    let unmeasured = 0;
    for (const url of kept) {
      const hit = pixel.get(pixelPathOf(url) ?? '');
      if (!hit) {
        unmeasured += 1;
        continue;
      }
      sessions += Number(hit.sessions) || 0;
      conversions += Number(hit.conversions) || 0;
    }
    const copy = copyFor(id);
    const sev = String(effectiveSeverity(issue) ?? 'info');
    problems.push({
      id,
      title: copy?.title ?? String(issue?.title ?? id),
      why: copy?.why ?? null,
      fix: copy?.howToFix ?? (typeof issue?.fix === 'string' ? issue.fix : null),
      severity: sev === 'critical' || sev === 'warning' ? sev : 'info',
      // CVL-461 S13 (D3): under seo_shared_order, the crawler's class when it sent one (SPIDER_FIXFIRST_V2); else the copy table's.
      impactClass: raw?.sharedOrder === true && typeof issue?.impactClass === 'string' ? roomClass(issue.impactClass) : copy?.impactClass ?? null,
      checkKind: copy?.kind ?? null,
      writable: isWritable(id) === true,
      pageCount,
      pages: kept,
      pagesComplete: kept.length >= pageCount,
      setAside: Number(issue?.setAside) || 0,
      sessions,
      conversions,
      unmeasuredPages: unmeasured,
      platformOnly: blocksOnlyPlatformFiles(issue),
    });
  }
  // Set-aside pages among the listed issues' samples too (an issue on set-aside pages only is gone from `shown`).
  for (const issue of Array.isArray(truth?.summary?.issues) ? truth.summary.issues : []) {
    if (!rendersInRoom(String(issue?.issueId ?? issue?.id ?? ''), crawler)) continue;
    for (const r of Array.isArray(issue?.samples) ? issue.samples : []) {
      const url = urlOf(r);
      if (url && setAsideByAddress(url)) setAside.add(pixelPathOf(url) ?? url);
    }
  }
  return { problems, setAside: [...setAside] };
}

/** The weekly SEO cycle's draft list, from the same problems (listable only). */
export function issueGroupsOf(problems: CrawlProblem[]) {
  return problems
    .filter((p) => chipOf(p) !== 'info' && !p.platformOnly)
    .map((p) => ({
      id: p.id,
      title: p.title,
      fix: p.fix,
      severity: p.severity,
      impactClass: p.impactClass,
      checkKind: p.checkKind,
      writable: p.writable,
      pages: p.pageCount,
      examplePages: p.pages.slice(0, 3).map((u) => pixelPathOf(u) ?? u),
      examplePageUrls: p.pages.slice(0, 3),
      conversions: p.conversions,
      sessions: p.sessions,
      unmeasuredPages: p.unmeasuredPages,
    }));
}

/**
 * For the problems that will be listed on their own and carry only a sample,
 * read their full page list from the crawler (`issue=<id>`, one page of up to
 * 500 rows each). Only for a crawl whose rows live on the crawler; a stored
 * blob cannot answer which rows a finding is on. A read that fails leaves that
 * problem's sample in place, and the finding says it is a sample.
 */
export async function withIssuePages(
  ws: string,
  raw: Record<string, any> | null,
  env: Record<string, string | undefined> = process.env,
  /** The window's last day. A crawl over 90 days old by then lists nothing,
   *  so none of its page lists is read. */
  asOf: string | null = null,
  /** PT13: the same page types the digest reads, so it reads pages for the problems it will list. */
  pageTypes?: PageTypeLookup,
): Promise<Record<string, any> | null> {
  const crawl = raw?.crawl;
  if (!crawl?.onCrawler || !crawl.taskId) return raw;
  const age = asOf ? crawlAgeDays(crawl.startedAt, asOf) : null;
  if (age != null && age > CRAWL_STALE_DAYS) return raw;
  const issuePages: Record<string, any[]> = { ...(crawl.issuePages ?? {}) };
  const failed = new Set<string>();
  let reads = 0;
  for (;;) {
    const current = { ...raw, crawl: { ...crawl, issuePages } };
    const { own } = selectCrawlProblems(crawlProblemsOf(current, pageTypes).problems, raw?.openDefects ?? []);
    const need = own.filter((p) => !p.pagesComplete && !issuePages[p.id] && !failed.has(p.id));
    if (need.length === 0 || reads >= ISSUE_READS_MAX) return current;
    for (const p of need.slice(0, ISSUE_READS_MAX - reads)) {
      reads += 1;
      try {
        const page = await spiderRowsPage(env, {
          ws,
          runId: crawl.taskId,
          query: new URLSearchParams({ issue: p.id, limit: String(ISSUE_PAGE_LIMIT) }),
        });
        issuePages[p.id] = Array.isArray(page?.rows) ? page.rows : [];
      } catch (err) {
        failed.add(p.id);
        console.error(`[insights] ${ws}: the pages of crawl problem ${p.id} could not be read from the crawler `
          + `(${(err as Error)?.message ?? 'no answer'}); it is listed from its sample`);
      }
    }
  }
}

/** CVL-461 S32: the findings a duplicate group stands behind. */
const DUPLICATE_FINDINGS = new Set(['duplicate-content', 'near-duplicate-content', 'title-duplicate']);
const pathOfUrl = (u: string): string => { try { const x = new URL(u); return x.pathname + x.search; } catch { return u; } };
const originOfUrl = (u: string): string | null => { try { return new URL(u).origin; } catch { return null; } };

/**
 * CVL-461 S32 — a duplicate finding's Do line names the address its copies should point at, from the crawl's
 * duplicate fixes (summary.duplicates, apps/web/seo-run-facts.mjs): the first group on the finding's own pages, and how
 * many more Site audit lists. The address only when the crawler named it; otherwise the owner is asked to choose.
 * Any other finding, a finding on pages in no group, or a crawl without fixes: unchanged.
 */
export function withDuplicateFixes(problems: CrawlProblem[], duplicates: { fixes?: { members?: string[]; more?: number; main?: string | null }[] } | null | undefined): CrawlProblem[] {
  const fixes = Array.isArray(duplicates?.fixes) ? duplicates!.fixes : [];
  if (fixes.length === 0) return problems;
  return problems.map((p) => {
    if (!DUPLICATE_FINDINGS.has(p.id)) return p;
    const mine = fixes.filter((f) => (f.members ?? []).some((m) => p.pages.includes(m)));
    const first = mine[0];
    if (!first) return p;
    const n = (first.members?.length ?? 0) + (first.more ?? 0);
    // The path when every address shares the main one's scheme and host; else the address in full (a www/https twin).
    const at = first.main && (first.members ?? []).every((m) => originOfUrl(m) === originOfUrl(first.main!)) ? pathOfUrl(first.main) : first.main;
    const point = at ? `point them at ${at} with a canonical link` : 'choose the main address, point the others at it with a canonical link';
    const more = mine.length > 1 ? ` ${mine.length - 1} more ${mine.length === 2 ? 'group' : 'groups'} like it ${mine.length === 2 ? 'is' : 'are'} listed in SEO › Site audit.` : '';
    return { ...p, fix: `These ${n} addresses are one page: ${point}, then run the crawl again.${more}` };
  });
}
