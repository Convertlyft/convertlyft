/**
 * Stage 1's SEARCH lane — the crawl and the rank readings, against the tracker.
 *
 * Split out of `signals.ts` on the same seam `rules-seo.ts` cut: the search
 * lane's substrate is a different shape from every other signal (it arrives
 * pre-digested by the caller, because the join needs the issue dictionary that
 * lives with the dashboard) and it is the half a reader looking at friction or
 * funnels never needs to scroll past.
 */

import type { SubjectKind } from './types';
import type { CrawlProblem } from './crawl-problems';

/** How this module hands a measurement back. Passing the callback rather than
 *  importing `signals.ts`'s private `push` is what keeps the two modules
 *  acyclic: stage 1's core imports the search lane, and the search lane imports
 *  nothing but the vocabulary. */
export type Push = (
  key: string,
  subjectKind: SubjectKind,
  subject: string,
  n: number,
  denominator: number | null,
  meta?: Record<string, unknown>,
) => void;

/**
 * What the SEO half of a window looks like once the caller has joined the
 * crawl to the tracker. Digested outside this module on purpose: the join
 * needs the issue dictionary, which lives with the dashboard, and the engine
 * must not grow a dependency on it.
 */
export interface SeoWindow {
  /** When the crawl these pages came from ran — very often OLDER than the
   *  window, because crawls are occasional and owner-triggered. */
  crawledAt: string | null;
  crawledPages: number;
  /** #3: `unread` when the newest crawl's rows or findings could not be read
   *  this week — not a crawl that found nothing, so nothing it found is
   *  resolved. Absent on a digest built before #3. */
  crawlState?: 'ok' | 'unread';
  /** CVL-550: the task id of the crawl these findings came from, so a guard reads that crawl and no other. */
  crawlTaskId?: string | null;
  /** CVL-549: the paths of that crawl's pages a bot wall or a rate limit answered; null when its rows do not name them all. */
  crawlWalled?: string[] | null;
  /** CVL-554: one of that crawl's rows has a body the crawler read (`bodyAudited`) and no wall answered. */
  crawlReadPage?: boolean;
  /** #3: every problem type the newest crawl found that may reach an owner
   *  (the copy table and the build verdict both say so), ALL of them — not
   *  only those on a page that converted. */
  crawlProblems?: CrawlProblem[];
  /** #3: the crawl stopped at its page cap, so a problem it did not see may
   *  be on a page it never reached: nothing it listed is resolved. */
  crawlTruncated?: boolean;
  /** #3/#6: crawled pages set aside because they look deliberate (cart,
   *  checkout, account, thank-you, search), as paths. */
  crawlSetAside?: string[];
  /** #3: problem ids already listed and still open, so the top-8 cap never
   *  resolves one by rank. */
  openDefects?: string[];
  /** The same problems grouped by DEFECT rather than by page, each carrying
   *  the tracker's totals across the pages it sits on. Since #3 built from
   *  `crawlProblems` (the listable ones), and read only by the weekly SEO
   *  cycle's drafting step (`cycleItemsFromGroups`); no rule fires on it. */
  issueGroups: Array<{
    id: string;
    title: string;
    fix: string | null;
    severity: string;
    /** S19 — the copy table's own three: which class of harm this is, what
     *  kind of check found it, and whether a draft can fix it. Optional
     *  because a digest built before they were carried has none. */
    impactClass?: string | null;
    checkKind?: string | null;
    writable?: boolean;
    pages: number;
    /** PATHNAMES, for display. Shortened because a rule's sentence names a
     *  page and a full URL in a sentence is unreadable. */
    examplePages: string[];
    /**
     * The same pages as the ABSOLUTE URLs the crawl recorded (S20).
     *
     * Carried separately rather than un-shortening `examplePages`, because the
     * two have different jobs and the shortening is lossy: a pathname cannot
     * be fetched, cannot be told apart across two hosts, and is a second fix
     * identity namespace beside the absolute one every other producer uses.
     * The weekly cycle drafts against these; the sentences print the other.
     *
     * Optional because a digest row written before S20 has none, and absent
     * must not be read as "no pages".
     */
    examplePageUrls?: string[];
    conversions: number;
    sessions: number;
    unmeasuredPages: number;
  }>;
  /** Crawled pages the crawler found no structured data on. */
  pagesWithoutStructuredData: number;
  /** Keywords found early in the window and not found later in it. Each
   *  carries the depth we paid to look through, because "not found in the top
   *  100" is a different statement from "not ranking". */
  lostKeywords: Array<{ keyword: string; wasPosition: number; depth: number }>;
  /** CVL-463 #4: a tracked search for the site's own brand whose newest page did not show the site in the top 10 and
   *  whose "People also ask" questions name it nowhere; only once the first crawl is 28+ days old. */
  brandUnrecognised?: { brand: string; date: string; question: string } | null;
  /** Keywords with any reading in the window — the denominator for the above. */
  keywordsRead: number;
}

/**
 * The SEO signals — the crawl and the rank readings, against the tracker.
 *
 * ABSENT IS NOT ZERO, twice over. No `raw.seo` means this workspace has no SEO
 * data and nothing is emitted; a page the tracker never saw carries a null
 * count into the meta and is not summed into anything. The whole point of the
 * page-level join is that a defect on a page that earns is a different finding
 * from the same defect on a page nobody reaches, and that distinction dies the
 * moment "we have no reading" is written down as 0.
 */
export function seoSignals(seo: SeoWindow | null | undefined, push: Push): void {
  // NO SUBSTRATE IS ITSELF A SIGNAL. Before the SEO rules existed, this
  // surface was uncovered and the insights card said "the weekly review does
  // not cover this page". Now that it IS covered, silence here would render as
  // "nothing on this page needs your attention" in win-green over a site we
  // have never crawled or measured — which is the same unearned all-clear,
  // just arrived at from the opposite direction. The absence gets said out
  // loud instead.
  if (!seo) {
    push('seo.absent', 'site', '', 1, null);
    return;
  }

  // #3: the crawl, its state and age, then one signal per PROBLEM TYPE —
  // every one of them, whatever its pages took — and one per page set aside.
  // The rules pick the eight, the roll-up and the stale line from these.
  push('seo.crawl', 'site', '', seo.crawledPages, null, {
    crawledAt: seo.crawledAt,
    state: seo.crawlState ?? 'ok',
    open: seo.openDefects ?? [],
    truncated: seo.crawlTruncated === true,
  });
  if (seo.crawlState !== 'unread') {
    for (const p of seo.crawlProblems ?? []) {
      push('seo.crawl_problem', 'site', p.id, p.pageCount, seo.crawledPages || null, { problem: p });
    }
    for (const path of seo.crawlSetAside ?? []) push('seo.crawl_set_aside', 'page', path, 1, null);
  }

  if (seo.crawledPages > 0) {
    push('seo.no_structured_data',
      'site',
      '',
      seo.pagesWithoutStructuredData,
      seo.crawledPages,
      { crawledAt: seo.crawledAt },
    );
  }

  if (seo.brandUnrecognised) push('seo.brand_unrecognised', 'site', '', 1, null, { ...seo.brandUnrecognised });

  if (seo.keywordsRead > 0 && seo.lostKeywords.length > 0) {
    push('seo.rank_lost', 'site', '', seo.lostKeywords.length, seo.keywordsRead, {
      keywords: seo.lostKeywords,
    });
  }
}
