/**
 * CVL-461 S13 — ONE FIX-FIRST ORDER ON EVERY SCREEN. What to do, the weekly digest, Site audit, the findings list,
 * the MCP's audit and the free-scan readout all order crawl findings with this one comparator, so the same site reads
 * in the same order wherever it is opened. (The XLSX keeps the crawler's stored order, which is this order once the
 * crawler's SPIDER_FIXFIRST_V2 is on: the SEO server is plain Node and cannot load this file.)
 *   1. technical last (owner 10-19: AI-assistant, AMP, accessibility and HTML-validation checks; todo-groups.ts);
 *   2. impact class: blocks search, then hurts ranking or agent use, then tidy-up (hygiene);
 *   3. severity;
 *   4. confirmed on recheck before unconfirmed;
 *   5. pages affected; then the id, so ties never depend on input order.
 * [removed when published: a note that named a real site or a private business detail]
 * issue (D3), and a finding that carries it is ordered by it; one that does not (an older crawl, or the spider flag
 * off) by the copy table's class. Technical is always `crawlPlace`, never the crawler's flag: an unlabelled field on a
 * buy or contact page is not technical here (todo-groups.ts), and the crawler cannot see which page that is.
 *
 * Pure, and plain enough for the browser bundle: the room imports it as it imports owner-words.ts.
 * Behind seo_shared_order (default OFF) on every surface but What to do, whose order this already was.
 */
import { crawlPlace } from './todo-groups';

export const SHARED_ORDER_FLAG = 'seo_shared_order';

const CLASS_RANK: Record<string, number> = {
  'blocks-search-visibility': 0, 'blocks-search': 0,
  'hurts-ranking-ctr-or-agent-use': 1, 'hurts-ranking': 1,
  hygiene: 2, 'tidy-up': 2,
};
/** The room's name for a class the crawler sent (its names are shorter; the chips and copy read the room's). */
const ROOM_CLASS: Record<string, string> = {
  'blocks-search': 'blocks-search-visibility', 'hurts-ranking': 'hurts-ranking-ctr-or-agent-use', 'tidy-up': 'hygiene',
};
export const roomClass = (c: string): string => ROOM_CLASS[c] ?? c;

/** The addresses in a finding's samples (a string, or a row with a `url`). */
export const samplePages = (samples: readonly unknown[] = []): string[] =>
  samples.map((s) => (typeof s === 'string' ? s : typeof (s as { url?: unknown })?.url === 'string' ? (s as { url: string }).url : '')).filter(Boolean);

const SEVERITY_RANK: Record<string, number> = { critical: 0, error: 0, warning: 1, notice: 2, info: 2 };

export interface FixFirstItem {
  /** The crawler's issue id. */
  id: string;
  severity: string;
  /** The crawler's class when it sent one, else the copy table's; null when neither knows the type. */
  impactClass?: string | null;
  /** The pages it is on, for crawlPlace's one page-dependent case (an unlabelled field on a buy page). */
  pages?: readonly string[];
  /** CVL-461 S14 (seo_stake_rank): what the finding's pages earned in 28 days (apps/web/seo-stake.mjs). */
  stake?: Stake | null;
  /** A site-wide critical the sample re-check did not confirm. */
  unconfirmed?: boolean;
  pageCount: number;
}

export interface Stake { googleViews: number | null; googleClicks: number | null; visits: number; enquiries: number }

const NO_STAKE: Stake = { googleViews: 0, googleClicks: 0, visits: 0, enquiries: 0 };
/** Within a class, money pages first: results, then Google clicks, visits, Google views. A finding with no stake reads
 *  as one that earned nothing (Orchestrator review: "no key" for one side only made the order intransitive); with no
 *  stake anywhere (seo_stake_rank off) every finding ties here and the old order stands. */
function byStake(a?: Stake | null, b?: Stake | null): number {
  const x = a ?? NO_STAKE, y = b ?? NO_STAKE;
  return (y.enquiries - x.enquiries) || ((y.googleClicks ?? 0) - (x.googleClicks ?? 0))
    || (y.visits - x.visits) || ((y.googleViews ?? 0) - (x.googleViews ?? 0));
}

export const isTechnicalItem = (i: Pick<FixFirstItem, 'id' | 'pages'>): boolean => crawlPlace(i.id, i.pages ?? []).technical;

export function compareFixFirst(a: FixFirstItem, b: FixFirstItem): number {
  return Number(isTechnicalItem(a)) - Number(isTechnicalItem(b))
    || (CLASS_RANK[a.impactClass ?? ''] ?? 3) - (CLASS_RANK[b.impactClass ?? ''] ?? 3)
    // Stake ranks INSIDE a known class only (every reader now has the copy table's class, impact-classes.ts): a type no
    // table classes keeps its severity order.
    || (Object.hasOwn(CLASS_RANK, a.impactClass ?? '') && Object.hasOwn(CLASS_RANK, b.impactClass ?? '') ? byStake(a.stake, b.stake) : 0)
    || (SEVERITY_RANK[a.severity] ?? 3) - (SEVERITY_RANK[b.severity] ?? 3)
    || Number(Boolean(a.unconfirmed)) - Number(Boolean(b.unconfirmed))
    || b.pageCount - a.pageCount
    || a.id.localeCompare(b.id);
}

/** A copy sorted by the one order; `keys` reads an item of any shape into the comparator's terms. */
export function fixFirstSort<T>(items: readonly T[], keys: (item: T) => FixFirstItem): T[] {
  const read = new Map(items.map((i) => [i, keys(i)] as const));
  return [...items].sort((a, b) => compareFixFirst(read.get(a)!, read.get(b)!));
}
