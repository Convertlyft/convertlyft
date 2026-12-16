/**
 * The "stayed fixed" verdict (docs/design/errors-room-2026-09-25.md §7.3–7.4, Q5, Q6; Task 10). PURE:
 * no driver, no pg, no clock of its own — `error-lifecycle-store.ts` reads the counts and calls this,
 * and the room may import it for the words.
 *
 * EVIDENCE, NOT TIME (Q5). After the fix marker, once the page loads of the affected pages would have
 * produced at least 3 events at the old rate and 0 were seen, the issue stayed fixed: under no change,
 * the chance of 0 when 3 were expected is e^-3 ≈ 0.0498, under 5 % (Poisson). Before that it is quiet —
 * never "fixed" early, and never "no effect": the voice law's equivalence rule applied to a lifecycle
 * state. An issue with no baseline rate (no events before the marker, or none on a page we could name)
 * therefore never closes on its own; it can only come back.
 *
 * A MERGE IS NOT A DEPLOY (Q6). An event within 24 hours of a merge-only marker (`pr_merged`, `commit`)
 * reads "Seen after the merge. Is the fix live yet?", not "came back" — we cannot know the merged code
 * was serving. After the owner's button or their agent's MCP call, one event came back.
 *
 * The rate is on the kind's own denominator (§5.3): an exception counts times per page load; a failed
 * resource or request counts DISTINCT page loads hit per page load — the tracker dedupes only by exact
 * url|status and a group is wider (a path pattern), so one page load can carry several of one group's
 * events, and counting them all would inflate the rate and make "3 expected" really fewer
 * (error-verdict-store.ts counts the hits). The same holds for the events since the marker.
 */
import { TODO_WORDS } from './owner-words';
import type { ErrorKind } from './error-owner';

/** e^-3 ≈ 0.0498 < 5 %: 3 expected events and 0 seen is the close. */
export const STAYED_FIXED_EXPECTED = 3;
/** An event this soon after a merge-only marker may predate the deploy. */
export const MERGE_GRACE_HOURS = 24;
/** The baseline rate reads this many days before the marker. */
export const BASELINE_DAYS = 14;

export type Verdict = { state: 'stayed_fixed' } | { state: 'quiet'; expected: number } | { state: 'came_back' } | { state: 'seen_after_merge' };

export interface FixVerdictInput {
  /** Events per page load of the affected pages, over the 14 days before the marker. */
  baselineRate: number;
  /** Page loads of the affected pages in sessions that began after the marker. */
  exposureSinceMarker: number;
  /** The issue's events since the marker, in sessions that began after it. */
  eventsSinceMarker: number;
  markerSource: 'pr_merged' | 'commit' | 'button' | 'mcp';
  hoursSinceMarker: number;
}

/** The verdict words the room shows (§7.1, §7.3, §7.4). */
export const VERDICT_WORDS: Readonly<Record<Verdict['state'], string>> = Object.freeze({
  // CVL-388 S20-3: the to-do list's words (owner ruling 2026-10-18) — "Fixed — checking" while the clock runs,
  // "Confirmed fixed" when the check says so, "Came back" (ERROR_STATES.regressed) if it returns.
  stayed_fixed: TODO_WORDS.confirmedFixed,
  quiet: TODO_WORDS.fixChecking,
  came_back: 'Came back',
  seen_after_merge: 'Seen after the merge. Is the fix live yet?',
});

/** §7.3–7.4: one event decides between the two "seen" readings; otherwise the Poisson close. */
export function fixVerdict(input: FixVerdictInput): Verdict {
  if (input.eventsSinceMarker > 0) {
    const mergeOnly = input.markerSource === 'pr_merged' || input.markerSource === 'commit';
    return mergeOnly && input.hoursSinceMarker < MERGE_GRACE_HOURS ? { state: 'seen_after_merge' } : { state: 'came_back' };
  }
  const expected = input.baselineRate * input.exposureSinceMarker;
  return expected >= STAYED_FIXED_EXPECTED ? { state: 'stayed_fixed' } : { state: 'quiet', expected };
}

/** `issue_groups.fix_baseline`: the rate, its unit, the pages it was measured on, and the two counts behind it. */
export interface FixBaseline {
  rate: number;
  unit: 'times_per_page_load' | 'hits_per_page_load';
  pages: string[];
  events: number;
  pageLoads: number;
}

/** §5.3: exceptions count occurrences; resources and requests count page loads hit. */
export const baselineUnit = (kind: ErrorKind): FixBaseline['unit'] =>
  kind === 'exception' ? 'times_per_page_load' : 'hits_per_page_load';

/**
 * The stored baseline's rate and pages, or null. It is jsonb, and nothing here trusts its shape: a
 * missing or malformed baseline reads as no rate and no pages, which can never close as stayed fixed.
 */
export function readBaseline(stored: unknown): { rate: number; pages: string[] } | null {
  if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) return null;
  const { rate, pages } = stored as Record<string, unknown>;
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate < 0) return null;
  if (!Array.isArray(pages) || !pages.every((p) => typeof p === 'string')) return null;
  return { rate, pages: pages as string[] };
}
