/**
 * The SEO digest the weekly insight job hands the engine: the newest crawl
 * joined to the tracker, and the week's rank readings reduced to what a rule
 * can act on. Split out of `scripts/insight-cron.ts` (2026-10-12) with no
 * change in behaviour.
 */

import type { SeoWindow } from '../../packages/db/src/insight/signals';
// The crawl's own findings are read in crawl-digest.ts, against the copy table
// and the room's severity override that live with the dashboard, so the engine
// reads a digest and never grows a dependency on the issue descriptors.
import { crawlProblemsOf, withDuplicateFixes, issueGroupsOf } from './crawl-digest';
import { brandUnrecognisedOf } from './brand-unrecognised';
import type { PageTypeLookup } from '../../packages/db/src/insight/type-gate';
// @ts-expect-error — plain ESM JavaScript, no types.
import { crawlRows, rowsOnCrawler } from '../../apps/web/seo-audit-rows.mjs';

export { withIssuePages } from './crawl-digest';

/**
 * S50 — A CRAWL STORED FROM S50 ON KEEPS ITS ROWS ON THE CRAWLER (`pages` is
 * NULL), so the digest reads them there, a page at a time and bounded exactly
 * as a stored blob was (apps/web/seo-audit-rows.mjs). A crawl stored with its
 * rows is passed through untouched.
 *
 * A read that does not come back leaves the crawl OUT of this week's digest,
 * and says so in the log: a crawl whose rows were not read is not a crawl that
 * found nothing, and the digest has no way to say "not measured" per row.
 */
export async function withCrawlRows(
  ws: string,
  raw: Record<string, any> | null,
  env: Record<string, string | undefined> = process.env,
): Promise<Record<string, any> | null> {
  const crawl = raw?.crawl;
  if (!crawl || !rowsOnCrawler({ provider: crawl.provider, task_id: crawl.taskId, pages: crawl.pages })) return raw;
  try {
    const read = await crawlRows(env, ws, { provider: crawl.provider, task_id: crawl.taskId, pages: null });
    // `onCrawler`: the crawler can also say which pages a finding is on (#3).
    return { ...raw, crawl: { ...crawl, pages: read.rows, onCrawler: true } };
  } catch (err) {
    console.error(`[insights] ${ws}: the newest crawl's rows could not be read from the crawler `
      + `(${(err as Error)?.message ?? 'no answer'}); its findings are left out of this week's digest`);
    // #3: UNREAD, not absent. Its open findings stay open, "not rechecked".
    return { ...raw, crawl: null, crawlUnread: true };
  }
}

/**
 * The SEO digest: the crawl joined to the tracker, and the week's rank
 * readings reduced to what a rule can act on.
 *
 * Returns null when the workspace has never run a crawl AND has no readings —
 * an absent surface, which produces no signals at all. That is deliberately
 * different from a crawl that found nothing, which produces zeroes that mean
 * something.
 */
/** Exported for the test that pins both crawl contracts (S7). The digest's
 *  own reader is the only thing that can prove a native crawl does not read as
 *  no crawl, and an empty list is a valid answer everywhere else. */
export function digestSeoForTests(raw: Record<string, any> | null): SeoWindow | null {
  return digestSeo(raw);
}

/**
 * #3: whether the crawl stopped at its page cap with pages still queued
 * [removed when published: a note that named a real site or a private business detail]
 * problem it did not see may be on a page it never reached. `truncated` is a
 * different fact (the stored rows hit MAX_STORED_ROWS) and counts as well.
 */
export function crawlCapped(summary: Record<string, any> | null | undefined): boolean {
  if (summary?.truncated === true) return true;
  const run = summary?.run ?? {};
  const max = Number(run.maxPages ?? run.config?.maxPages);
  const crawled = Number(run.pagesCrawled);
  const queued = Number(run.pagesInQueue);
  return Number.isFinite(max) && max > 0 && Number.isFinite(crawled) && crawled >= max && Number.isFinite(queued) && queued > 0;
}

export function digestSeo(raw: Record<string, any> | null, pageTypes?: PageTypeLookup): SeoWindow | null {
  if (!raw) return null;
  // TWO CONTRACTS ON DISK (S7). A native crawl stores the crawler's own rows,
  // one per page; the runs before it store the provider's RESULTS envelope
  // with the rows under `items`. Unwrapping unconditionally gave a native
  // crawl an empty list, so the digest reported a crawl that found nothing —
  // silently, which is worse than failing.
  const storedRows: any[] = Array.isArray(raw.crawl?.pages) ? raw.crawl.pages : [];
  const items: any[] = raw.crawl?.summary?.contract === 'native-1'
    ? storedRows
    : storedRows.flatMap((r: any) => r?.items ?? []);
  const readings: any[] = raw.readings ?? [];
  const unread = raw.crawlUnread === true;
  const hasIssues = Array.isArray(raw.crawl?.summary?.issues) && raw.crawl.summary.issues.length > 0;
  if (items.length === 0 && readings.length === 0 && !unread && !hasIssues) return null;

  // #3: every problem type the crawl found, from its own findings — not the
  // [removed when published: a note that named a real site or a private business detail]
  // none of 35), and not rebuilt through the old provider's dictionary.
  const { problems: found, setAside } = unread ? { problems: [], setAside: [] } : crawlProblemsOf(raw, pageTypes);
  // CVL-461 S32: a duplicate finding's Do line names the address its copies should point at, when the crawl says it.
  const problems = withDuplicateFixes(found, raw.crawl?.summary?.duplicates);

  // A page with no structured data is one the crawler said has_micromarkup
  // false on. `undefined` is "the crawler did not report the check" and is
  // NOT counted as absence.
  const pagesWithoutStructuredData = items.filter(
    (p) => p?.checks?.has_micromarkup === false,
  ).length;

  // Found earlier in the window, not found in a LATER check of the same depth.
  const byKeyword = new Map<string, any[]>();
  for (const r of readings) {
    const list = byKeyword.get(r.keyword) ?? [];
    list.push(r);
    byKeyword.set(r.keyword, list);
  }
  const lostKeywords: SeoWindow['lostKeywords'] = [];
  for (const [keyword, list] of byKeyword) {
    const ordered = [...list].sort((a, b) => String(a.runDate).localeCompare(String(b.runDate)));
    const last = ordered[ordered.length - 1];
    if (last?.status !== 'not_seen') continue;
    // The most recent reading that DID place it, at the same depth — a drop
    // measured across two different depths is not a drop.
    const wasRanked = [...ordered]
      .reverse()
      .find((r) => r.status === 'ranked' && r.depth === last.depth);
    if (!wasRanked) continue;
    lostKeywords.push({ keyword, wasPosition: wasRanked.position, depth: last.depth });
  }

  const documents = Number(raw.crawl?.summary?.documents);
  // CVL-549: the pages a wall answered, by path (as a finding lists them); null when the rows name fewer than the count.
  const na = raw.crawl?.summary?.notAssessed ?? {};
  const walled = (p: any) => p?.checks?.blocked_by_bot_protection === true || p?.checks?.rate_limited === true;
  const walledRows = items.filter(walled);
  const walledPaths = walledRows.map((p) => { try { return new URL(p.url).pathname; } catch { return String(p?.url); } });
  const crawlWalled = walledRows.length >= (Number(na.botProtection) || 0) + (Number(na.rateLimit) || 0) ? walledPaths : null;
  return {
    // CVL-444 S2: under seo_digest_audit_truth the date Site audit names ("Crawled <finish>").
    crawledAt: (raw.truth === true ? raw.crawl?.finishedAt : null) ?? raw.crawl?.startedAt ?? null,
    crawledPages: items.length || (Number.isFinite(documents) ? documents : 0),
    crawlState: unread ? 'unread' : 'ok',
    crawlTaskId: raw.crawl?.taskId ?? null,
    crawlWalled,
    crawlReadPage: items.some((p) => p?.bodyAudited === true && !walled(p)),
    crawlTruncated: crawlCapped(raw.crawl?.summary),
    crawlProblems: problems,
    crawlSetAside: setAside,
    openDefects: Array.isArray(raw.openDefects) ? raw.openDefects : [],
    // The weekly cycle drafts from the same list the rules say.
    issueGroups: issueGroupsOf(problems),
    pagesWithoutStructuredData,
    lostKeywords,
    keywordsRead: byKeyword.size,
    brandUnrecognised: brandUnrecognisedOf(raw),
  };
}
