/**
 * THE WEEKLY CYCLE (S20) — WHEN THE AGENT LOOKS, AND WHAT IT IS ALLOWED TO DRAFT.
 *
 * Four lanes buy data and none of them moves at the same speed. A crawl and a
 * rank check are weekly because that is roughly how often a site and a results
 * page change; backlinks and AI visibility are monthly because they do not.
 * Running a lane faster than its subject moves is a bill for the same answer.
 *
 * THE FIRST RUN FIRES AT SETUP, and that is the `null` branch rather than a
 * special case: a lane that has never run is due, so the cycle that runs after
 * an owner finishes the stepper does every lane once and then settles into the
 * cadence. No separate "kick off the first one" path to keep in step.
 *
 * NOTHING HERE TOUCHES A VENDOR. This module decides what is due and what may
 * be drafted; the callers spend. That split is what lets the whole cadence be
 * tested with three dates and no network.
 */

import { crawlFixIdentity, draftsFromCrawlFindings } from './proposal-producers';
import type { ProposalDriver } from './proposals';

export const SEO_LANES = ['crawl', 'rank', 'backlinks', 'ai_visibility'] as const;
export type SeoLane = (typeof SEO_LANES)[number];

export type Cadence = 'weekly' | 'monthly';

/** The cadence per lane, from the ticket. The only place it is written down. */
export const LANE_CADENCE: Record<SeoLane, Cadence> = {
  crawl: 'weekly',
  rank: 'weekly',
  backlinks: 'monthly',
  ai_visibility: 'monthly',
};

/**
 * When a lane is next allowed to run.
 *
 * WEEKLY IS SEVEN DAYS. MONTHLY IS A CALENDAR MONTH, not thirty days — thirty
 * days after 1 February is 3 March, and a lane that says "monthly" and fires on
 * the 3rd drifts a little further into the next month every time, which is how
 * a monthly job ends up running thirteen times a year.
 *
 * A DAY-OF-MONTH THAT DOES NOT EXIST IN THE NEXT MONTH CLAMPS BACK, not
 * forward: `Date.UTC(2026, 1, 31)` is 3 March, so a lane that last ran on 31
 * January would wait three days longer than one that ran on the 1st. The clamp
 * makes the answer the last day of the shorter month.
 */
function nextDue(lastRunAt: string, cadence: Cadence): number {
  const last = Date.parse(lastRunAt);
  if (Number.isNaN(last)) throw new Error(`seo-cycle: "${lastRunAt}" is not a timestamp`);
  if (cadence === 'weekly') return last + 7 * 86_400_000;

  const d = new Date(last);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const day = d.getUTCDate();
  const lastDayOfNextMonth = new Date(Date.UTC(year, month + 2, 0)).getUTCDate();
  return Date.UTC(
    year,
    month + 1,
    Math.min(day, lastDayOfNextMonth),
    d.getUTCHours(),
    d.getUTCMinutes(),
    d.getUTCSeconds(),
    d.getUTCMilliseconds(),
  );
}

/** Whether one lane is due. `null` — never run — is always due. */
export function laneDue(lane: SeoLane, lastRunAt: string | null, nowIso: string): boolean {
  if (lastRunAt === null) return true;
  return Date.parse(nowIso) >= nextDue(lastRunAt, LANE_CADENCE[lane]);
}

/** The lanes due now, in `SEO_LANES` order. A lane the caller said nothing
 *  about is treated as never run, which is the honest reading of silence. */
export function dueLanes(
  lastRunAt: Partial<Record<SeoLane, string | null>>,
  nowIso: string,
): SeoLane[] {
  return SEO_LANES.filter((lane) => laneDue(lane, lastRunAt[lane] ?? null, nowIso));
}

/** One Fix item as the engine (S19) ranks them. `writable` is the copy table's
 *  flag: whether the draft pipeline has a block that can write this fix. */
export interface CycleFixItem {
  readonly findingId: string;
  readonly title: string;
  readonly pageUrl: string;
  readonly writable: boolean;
  readonly howToFix?: string | null;
}

/** Why the cycle drafted fewer items than it was handed. `null` = no reason,
 *  it simply took what it was allowed. */
export type HoldReason = 'caps-not-set' | 'cap-is-zero';

/**
 * The items the cycle is ALLOWED to consider this run — every writable one, in
 * the caller's order, or none at all.
 *
 * IT DOES NOT APPLY THE CAP, and that is the whole correction. It used to
 * `slice(0, cap)` here, before `draftSeoFixes` removed the ones the owner had
 * already seen, which broke the cycle permanently from its second run: the top
 * `cap` items were drafted once, were settled ever after, and every later run
 * took the same `cap` items, found them all settled and drafted nothing. An
 * item at position `cap + 1` was never reached, and one dismissed fix held its
 * slot forever. The cap belongs AFTER the settled filter, where it bounds what
 * is written rather than what is looked at.
 *
 * THE ORDER IS THE CALLER'S. S19 ranks Fix items by Impact class and then by
 * measured sessions; re-sorting here would be a second opinion about priority
 * held by the module that is only supposed to count.
 *
 * AN UNSET CAP CONSIDERS NOTHING. "Up to the plan cap" is not a bound when the
 * cap is missing, and the tempting reading of a missing cap is no limit.
 * Scheduled drafting stays off until the owner writes the numbers into `PLANS`.
 */
export function draftableItems(
  items: readonly CycleFixItem[],
  cap: number | null,
): { take: CycleFixItem[]; reason: HoldReason | null } {
  if (cap == null) return { take: [], reason: 'caps-not-set' };
  if (cap <= 0) return { take: [], reason: 'cap-is-zero' };
  return { take: items.filter((item) => item.writable), reason: null };
}

/**
 * Which of these fix identities the owner has already been shown.
 *
 * EVERY STATUS BUT `superseded` COUNTS AS SETTLED, including `rejected`. A
 * dismissed fix that reappears next Monday is the product arguing with its
 * customer on a timer, and `reopenProposal` is how it comes back — a decision
 * somebody makes, which is the same rule the whole queue runs on.
 *
 * `superseded` is excluded because it is the tombstone of a row that was
 * REPLACED; treating it as settled would let one owner-pressed redraft silence
 * the cycle for that fix forever.
 */
export async function settledIdentities(
  db: ProposalDriver,
  workspaceId: string,
  identities: readonly string[],
): Promise<Set<string>> {
  if (identities.length === 0) return new Set();
  const rows = await db.query<{ fix_identity: string }>(
    `SELECT DISTINCT fix_identity FROM proposals
      WHERE workspace_id = $1 AND fix_identity = ANY($2::text[]) AND status <> 'superseded'`,
    [workspaceId, identities],
  );
  return new Set(rows.map((row) => row.fix_identity));
}

export interface CycleDraftResult {
  /** Proposal ids written this run. */
  readonly drafted: string[];
  /** Identities the owner has already seen, skipped rather than redrafted. */
  readonly skipped: string[];
  readonly reason: HoldReason | null;
}

/**
 * The cycle's drafting step: take what the cap allows, skip what the owner has
 * already seen, and write the rest through the existing producer.
 *
 * IT REUSES `draftsFromCrawlFindings` RATHER THAN WRITING ITS OWN INSERT, so
 * there is one fix identity scheme in this codebase and not two. Two would
 * collide silently: the owner presses Write the fix on a finding, the cycle
 * drafts the same finding under a different identity, and he is holding two
 * cards for one job with no way to tell they are the same.
 */
export async function draftSeoFixes(
  db: ProposalDriver,
  workspaceId: string,
  items: readonly CycleFixItem[],
  cap: number | null,
): Promise<CycleDraftResult> {
  const { take, reason } = draftableItems(items, cap);
  if (take.length === 0) return { drafted: [], skipped: [], reason };

  // SETTLED FIRST, CAP SECOND. Reversing these is how the cycle stops working
  // in week two: the cap would keep handing back the same already-drafted
  // items and nothing further down the list would ever be reached.
  const settled = await settledIdentities(
    db,
    workspaceId,
    take.map((item) => crawlFixIdentity(item.pageUrl, item.findingId)),
  );
  // In the caller's order, not the query's: a Set built from a SELECT carries
  // whatever order the planner chose, and a skipped list that reshuffles
  // between runs is unreadable in a log.
  const skipped = take
    .map((item) => crawlFixIdentity(item.pageUrl, item.findingId))
    .filter((identity) => settled.has(identity));
  const fresh = take
    .filter((item) => !settled.has(crawlFixIdentity(item.pageUrl, item.findingId)))
    // The cap bounds what is WRITTEN this run. `cap` is non-null here —
    // `draftableItems` returned an empty list otherwise.
    .slice(0, cap as number);
  const drafted = await draftsFromCrawlFindings(
    db,
    workspaceId,
    fresh.map((item) => ({
      id: item.findingId,
      title: item.title,
      pageUrl: item.pageUrl,
      howToFix: item.howToFix ?? null,
    })),
  );
  return { drafted, skipped, reason };
}

/**
 * How one input stands against its cap, for a surface that has to render it.
 * A thin pass-through of `capState` kept here so the room imports its cap
 * reasoning from the cycle that enforces it rather than from two places.
 */
export { capState, seoCaps } from './plans';

/** The inputs a plan can bound. Named so a caller cannot pass a typo. */
export const SEO_CAP_KINDS = ['keywords', 'markets', 'rivals', 'weeklyDrafts'] as const;
export type SeoCapKind = (typeof SEO_CAP_KINDS)[number];

export interface CapRefusal {
  readonly kind: SeoCapKind;
  readonly cap: number;
  readonly used: number;
  /** What the surface says. One sentence, and it names the number. */
  readonly line: string;
}

const CAP_NOUN: Record<SeoCapKind, [string, string]> = {
  keywords: ['search', 'searches'],
  markets: ['country', 'countries'],
  rivals: ['rival', 'rivals'],
  weeklyDrafts: ['fix a week', 'fixes a week'],
};

/**
 * Whether `wouldBe` of something breaches its cap — and the sentence if it does.
 *
 * `null` IS THE ANSWER IN TWO DIFFERENT CASES and they are both fine: the cap
 * has room, or nobody has set a cap. Neither is a refusal. What must never
 * happen is the second one becoming a refusal, because every cap in `PLANS` is
 * null today and a surface that refused on a missing number would lock every
 * owner out of every input at once.
 */
export function capRefusal(kind: SeoCapKind, wouldBe: number, cap: number | null): CapRefusal | null {
  if (cap == null || wouldBe <= cap) return null;
  const [one, many] = CAP_NOUN[kind];
  return {
    kind,
    cap,
    used: wouldBe,
    line: `Your plan covers ${cap.toLocaleString()} ${cap === 1 ? one : many}. You asked for ${wouldBe.toLocaleString()}.`,
  };
}

/** Thrown by a write that a cap refuses. Carries the refusal so a route can
 *  answer 409 with the same sentence the screen shows. */
export class SeoCapError extends Error {
  constructor(readonly refusal: CapRefusal) {
    super(refusal.line);
    this.name = 'SeoCapError';
  }
}

/**
 * THE WEEK'S FIX ITEMS, from the signals the weekly engine already builds.
 *
 * `SeoWindow.issueGroups` (insight/signals-seo.ts) is the same defect-level
 * rollup the room's Fix list renders, carrying S19's `writable` flag and the
 * example pages the defect sits on — built server-side, once a week, per
 * workspace, by the job that already runs on Monday. So the cycle does not
 * need a second reader and cannot disagree with the screen.
 *
 * ONE DRAFT PER PAGE, NOT PER DEFECT. A missing title on five pages is five
 * pieces of work; the room shows it as one row (that is a rendering decision,
 * G1-Q5) and the queue holds the unit somebody actually does. The cap is
 * therefore a cap on DRAFTS, which is what costs money, rather than on rows.
 *
 * A GROUP WITH NO EXAMPLE PAGES YIELDS NOTHING. There is no page to write the
 * fix for, and inventing a URL from the defect would be a draft aimed at a
 * page that may not exist.
 */
export function cycleItemsFromGroups(
  groups: ReadonlyArray<{
    id: string;
    title: string;
    fix?: string | null;
    writable?: boolean;
    /** ABSOLUTE crawl URLs. `examplePages` on the same row is shortened to
     *  pathnames for display and is deliberately NOT read here — see
     *  `examplePageUrls` in insight/signals-seo.ts. */
    examplePageUrls?: readonly string[];
  }>,
): CycleFixItem[] {
  const items: CycleFixItem[] = [];
  for (const group of groups) {
    // `writable` is optional on the signal — a window built before S19 carried
    // it has none — and absent must mean NOT writable. The draft pipeline has
    // no block for a defect it was never told it can write, so the optimistic
    // reading would queue a proposal nothing can fill.
    if (group.writable !== true) continue;
    // ABSENT IS NOT "USE THE PATHNAMES". A window written before S20 carries
    // no absolute URLs, and drafting against a pathname would put a page URL
    // in the queue that nothing can fetch. Nothing is drafted for that group.
    for (const pageUrl of group.examplePageUrls ?? []) {
      items.push({
        findingId: group.id,
        title: group.title,
        pageUrl,
        writable: true,
        howToFix: group.fix ?? null,
      });
    }
  }
  return items;
}
