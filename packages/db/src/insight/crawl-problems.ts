/**
 * #3 CRAWL PROBLEMS IN WHAT TO DO (touch-ups 2026-10-11, owner Q1–Q3).
 *
 * The shape the weekly digest hands the SEO rules, and the one ordering both
 * sides use — the digest to decide whose pages to read from the crawler, the
 * rules to decide what to list — so the two cannot pick different eight.
 *
 *   - One finding per problem type, never one per page.
 *   - The top 8 by damage class → severity → page count (stable: the id breaks
 *     a tie), then ranked inside by the visits the tracker counted on their
 *     pages, conversions breaking a tie.
 *   - Everything else in one roll-up that links out to SEO → Pages → Findings.
 *     A Note is only ever in the roll-up.
 *   - A problem already open keeps its own row while the crawl still finds it,
 *     so the cap never resolves anything by rank.
 *
 * Pure. The crawler's own severity arrives already read through the room's
 * override (`issue-severity.js`, touch-ups #24) so a platform's own blocked
 * scripts are not a red finding here either.
 */

import type { Severity } from './types';
import { crawlPlace } from '../todo-groups';
import { compareFixFirst } from '../fix-first-order';

export interface CrawlProblem {
  /** The crawler's issue id. */
  id: string;
  /** The copy table's reviewed words. */
  title: string;
  why: string | null;
  fix: string | null;
  /** The crawler's severity, after the room's override. */
  severity: 'critical' | 'warning' | 'info';
  impactClass: string | null;
  checkKind: string | null;
  writable: boolean;
  /** Pages carrying it, after the pages set aside as deliberate. */
  pageCount: number;
  /** The absolute URLs we know it is on (after set-aside). */
  pages: string[];
  /** Whether `pages` is every page it is on, or the crawler's sample of them. */
  pagesComplete: boolean;
  /** Pages carrying it that were set aside as deliberate. */
  setAside: number;
  /** Tracker counts over `pages`, this week. */
  sessions: number;
  conversions: number;
  /** Pages in `pages` the tracker has no reading for. */
  unmeasuredPages: number;
  /** Every file the crawl names as blocked is the site platform's own: kept out
   *  of What to do (owner decision 2026-10-13), still in the SEO room's audit. */
  platformOnly?: boolean;
}

/** How many problem types get a finding of their own. */
export const CRAWL_TOP = 8;

/**
 * The chip: impact class × severity. Critical is Fix unless it is only
 * hygiene; a hygiene warning is a Note; anything the crawler calls info is a
 * Note. Notes are never listed on their own.
 */
export function chipOf(p: Pick<CrawlProblem, 'severity' | 'impactClass'>): Severity {
  if (p.severity === 'info') return 'info';
  if (p.impactClass === 'hygiene') return p.severity === 'critical' ? 'warn' : 'info';
  return p.severity === 'critical' ? 'broken' : 'warn';
}

/** Technical checks (AI-assistant, AMP, accessibility, HTML validation; todo-groups.ts) — after every other kind. */
const technical = (p: Pick<CrawlProblem, 'id' | 'pages'>): number => (crawlPlace(p.id, p.pages).technical ? 1 : 0);

/**
 * Technical last (CVL-388 What to do rework, owner 2026-10-19: weigh the kind of check, not just how many pages
 * carry it — an AI-assistant check on 367 pages was #3), then damage class → severity → page count, the id
 * breaking a tie.
 */
export function orderCrawlProblems<T extends CrawlProblem>(problems: readonly T[]): T[] {
  // CVL-461 S13: the one fix-first order every screen shares (fix-first-order.ts) — these keys, now named once.
  return [...problems].sort(compareFixFirst);
}

/**
 * Which problems get their own finding (`own`, in list order) and which go in
 * the roll-up (`rest`). `open` are the problem ids already listed and still
 * open: they keep their row while the crawl still finds them.
 */
export function selectCrawlProblems(
  problems: readonly CrawlProblem[],
  open: readonly string[] = [],
): { own: CrawlProblem[]; rest: CrawlProblem[] } {
  const ordered = orderCrawlProblems(problems.filter((p) => !p.platformOnly));
  const listable = ordered.filter((p) => chipOf(p) !== 'info');
  const sticky = new Set(open);
  const chosen = new Set(listable.slice(0, CRAWL_TOP).map((p) => p.id));
  for (const p of listable) if (sticky.has(p.id)) chosen.add(p.id);
  const at = new Map(ordered.map((p, i) => [p.id, i] as const));
  const own = ordered
    .filter((p) => chosen.has(p.id))
    .sort((a, b) => technical(a) - technical(b) || b.sessions - a.sessions || b.conversions - a.conversions || at.get(a.id)! - at.get(b.id)!);
  return { own, rest: ordered.filter((p) => !chosen.has(p.id)) };
}

/** Whole days from the crawl to the end of the window, or null when unknown. */
export function crawlAgeDays(crawledAt: string | null | undefined, windowTo: string): number | null {
  const at = Date.parse(String(crawledAt ?? ''));
  const end = Date.parse(`${windowTo}T00:00:00Z`);
  if (Number.isNaN(at) || Number.isNaN(end)) return null;
  return Math.max(0, Math.floor((end - at) / 86_400_000));
}

/** Q3: up to 30 days a crawl is current; 31–90 it is listed with its age and
 *  no chip above Watch; past 90 nothing is re-listed from it. */
export const CRAWL_FRESH_DAYS = 30;
export const CRAWL_STALE_DAYS = 90;
