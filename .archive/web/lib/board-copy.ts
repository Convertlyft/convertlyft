import type { BoardSource, BoardStatus } from '@convertlyft/db';

/**
 * CVL-79 / T4 — the action board's words.
 *
 * Same rule as lib/digest-copy and lib/verdict-copy, and the same reason for
 * existing: every sentence this surface can print lives in ONE module, so the
 * claims boundary is one read and one gate (tests/43).
 *
 * WHAT THIS SURFACE MAY CLAIM. The board is a queue of things already stated
 * elsewhere — an error `issue_groups` counted, a finding the morning briefing
 * emitted, a line the owner typed. It adds no detection of its own, so no
 * sentence here diagnoses anything: a row repeats the reading behind it and
 * points at the section that holds the evidence.
 *
 * WHICH IS WHY A BRIEFING ROW'S OWN SENTENCE IS NOT HERE. The next step and
 * the action for a leak, a quiet page and a slow page are composed in
 * lib/digest-copy, the module that already owns those findings' words, and
 * lib/board-rows takes them from there — one finding cannot drift into two
 * wordings on two surfaces. What lives in THIS module is what only the board
 * says: the rungs, the readings, the ranking rule and the panel's notes.
 *
 * AND THE LADDER IS DECLARED, NOT DETECTED. Open -> Investigating -> Fix in
 * review -> Measuring -> Resolved is the design draft's ladder, and four of
 * its five rungs describe work in a repository this product cannot see (the
 * Connect Layer, CVL-13, does not ship). So the note says plainly that the
 * owner sets the status and that nothing moves on its own, and no sentence
 * here implies we watched a branch, a review or a merge.
 *
 * WHAT "MEASURED" MEANS, AND WHICH ROWS IT IS EVEN ABOUT. The draft's closure
 * discipline is that a row closes only when its fix is merged AND measured. We
 * own a slice of half of that: T2's change verdict reads ONE thing — a funnel
 * stage transition over the 7 whole days after a marked change, which it
 * cannot attribute to the change. It says nothing about an error, a page's
 * speed, a page nobody uses or a line the owner typed, so only a funnel-shaped
 * row is offered it (see `ladderStep`); every other row is told plainly that
 * nothing of ours measures it. The merge is the owner's word throughout.
 *
 * Composition (PRD A4d, carried from the digest and verdict rows): one primary
 * action per row, the next step as one quiet sentence, and everything else —
 * the overflow queue, the reading behind a row — behind a disclosure or in
 * quiet metadata.
 *
 * TYPE-ONLY IMPORTS, on purpose. The board view renders these strings itself
 * rather than receiving every one of them down the wire, and a VALUE import
 * from @convertlyft/db would drag pg + pglite into the browser bundle (the
 * trap lib/verdict-copy documents from the other side). The ladder's order is
 * therefore restated below and pinned to the store's own constant by a test —
 * a cheap duplication with a gate, instead of a bundle nobody can ship.
 */

export type ChipTone = 'ok' | 'warn' | 'bad' | 'mut';

/**
 * How many pending rows the board shows before the rest go behind a
 * disclosure.
 *
 * A board is a decision, not an inventory. Thirty cards ranked by urgency is a
 * list nobody triages, and the reader ends up choosing nothing at all — so the
 * pending column shows the few that the readings put at the top and keeps the
 * rest one click away rather than deleting them.
 */
export const BOARD_PENDING_VISIBLE = 5;

/**
 * How many error groups the board tracks at once.
 *
 * The errors read is already ordered by people affected, so the cap drops the
 * quietest issues rather than an arbitrary slice — and the note says the
 * number out loud instead of letting the board look like the whole truth.
 */
export const BOARD_ERROR_LIMIT = 50;

/** The draft's own "From" column: which surface opened the row. It is a TAG on
 *  one queue, never a separate board. */
export const SOURCE_LABEL: Record<BoardSource, string> = {
  errors: 'Errors',
  digest: 'Digest',
  performance: 'Performance',
  you: 'You',
};

/**
 * The draft's ladder, in the draft's own words.
 *
 * Two drawn labels are deliberately shorter than the draft's. "Measuring —
 * day 6 of 14" counts down a measurement window this product does not run, and
 * "Resolved — lift confirmed" asserts a confirmation nothing here performed.
 * Both would be a chip claiming a capability that does not ship.
 */
export const LADDER: readonly BoardStatus[] = [
  'open',
  'investigating',
  'fix_in_review',
  'measuring',
  'resolved',
] as const;

export const STATUS_LABEL: Record<BoardStatus, string> = {
  open: 'Open',
  investigating: 'Investigating',
  fix_in_review: 'Fix in review',
  measuring: 'Measuring',
  resolved: 'Resolved',
};

/**
 * Open is the same "known, unresolved" severity the Errors table's own Open
 * chip states, and two kinds of the same severity share one tone (BRAND.md
 * §Color) — so it is warn on both surfaces, never red: red is broken, and a
 * queued row is not the product breaking. The mid-ladder rungs are the owner's
 * own declaration of progress — a category, not a severity — so they are
 * muted rather than wearing the leak tone for work that is being done.
 */
const STATUS_TONE: Record<BoardStatus, ChipTone> = {
  open: 'warn',
  investigating: 'mut',
  fix_in_review: 'mut',
  measuring: 'mut',
  resolved: 'ok',
};

export function statusChip(status: BoardStatus): { tone: ChipTone; label: string } {
  return { tone: STATUS_TONE[status], label: STATUS_LABEL[status] };
}

/** The whole ladder, composed once, so the view's control is a pure render of
 *  what the store accepts rather than a second list that can drift from it. */
export function statusLadder(): Array<{ value: BoardStatus; label: string }> {
  return LADDER.map((value) => ({ value, label: STATUS_LABEL[value] }));
}

function count(value: number): string {
  return value.toLocaleString('en-US');
}

function plural(value: number, one: string, many: string): string {
  return value === 1 ? one : many;
}

/**
 * How long ago, in the plainest words that stay true.
 *
 * Composed against an explicit `nowMs` — the same instant the response stamps
 * as its `as_of` — so a row that says "yesterday" says it about a clock the
 * response names, not about whenever a reader's tab happened to render.
 */
export function agoLabel(iso: string, nowMs: number): string {
  const days = Math.floor((nowMs - Date.parse(iso)) / 86_400_000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 14) return `${days} days ago`;
  const weeks = Math.floor(days / 7);
  if (weeks < 9) return `${weeks} weeks ago`;
  const months = Math.floor(days / 30);
  return `${months} ${plural(months, 'month', 'months')} ago`;
}

// --- the reading behind a row -------------------------------------------------
//
// THIS IS THE RANK, AND IT IS ALSO THE PROOF OF THE RANK. Every pending row
// prints the figure it was ordered by, so the order is checkable rather than
// mysterious — and every figure is a number its own source already stored.
//
// It is deliberately NOT a money figure. Nothing in the store attributes
// revenue to an error or to a step, and an "estimated $ impact" would be a
// number the product invented about the customer's business.

export interface Reading {
  /** What the rows are sorted by, descending. Null when nothing measured it. */
  size: number | null;
  /** The same figure in words, printed under the row's title. */
  text: string | null;
}

export function errorReading(people: number): Reading {
  return { size: people, text: `${count(people)} ${plural(people, 'person', 'people')} hit it` };
}

/**
 * A leak's reading: how many fewer people reached the next step than the same
 * step's own trailing normal would put there at that day's volume.
 *
 * Arithmetic on the finding's stored numbers, not a new detection — the
 * briefing already states the two rates this subtracts. Clamped at zero: a
 * negative shortfall is not a leak, and printing one would be the row
 * contradicting the sentence that opened it.
 */
export function leakReading(input: {
  entering_visitors: number;
  converting_visitors: number;
  baseline_rate: number;
  to_stage: string;
}): Reading {
  const expected = Math.round(input.entering_visitors * input.baseline_rate);
  const short = Math.max(0, expected - input.converting_visitors);
  return {
    size: short,
    text: `${count(short)} fewer ${plural(short, 'person', 'people')} than usual reached ${input.to_stage}`,
  };
}

export function deadPageReading(pageviews: number): Reading {
  return {
    size: pageviews,
    text: `${count(pageviews)} ${plural(pageviews, 'view', 'views')}, none of them acted`,
  };
}

/**
 * A slow page's reading, and the one figure on this board whose name has to
 * work hardest: it is the page's TRAFFIC, not its speed.
 *
 * `samples` is how many page loads the vitals detector measured that day, so
 * "N speed readings" reads as a statement about speed to anybody who is not
 * holding the schema. The whole board ranks by REACH — people for an error,
 * the people a step lost, views for a quiet page — and this is that same
 * figure for a slow page, said in the words it deserves.
 */
export function vitalsReading(samples: number): Reading {
  return {
    size: samples,
    text: `measured on ${count(samples)} page ${plural(samples, 'load', 'loads')}`,
  };
}

/** A row the owner typed. Nothing measured it, and saying so is the honest
 *  answer to "why is this at the bottom". */
export function ownReading(): Reading {
  return { size: null, text: 'nothing of ours counted this one' };
}

/**
 * The rule, named in the UI so the order is legible.
 *
 * The slow page gets its own clause because its figure is the one a reader
 * would otherwise assume is severity: the board places it by how many page
 * loads were measured — reach, like every other row — and never by how much
 * slower the page got. Saying which is which is the difference between an
 * order a reader can check and one they have to trust.
 */
export const RANKING_RULE =
  'Ordered by the size of the reading behind each one — people for an error, ' +
  'the people a funnel step lost, views for a quiet page. A slow page is placed by ' +
  'how many page loads were measured on it, not by how much slower it got. ' +
  'The rows you added carry no reading of ours, so they sit last, newest first.';

// --- row titles ---------------------------------------------------------------
//
// Short enough to be a row, and never more specific than the detector that
// produced them: the stage detectors name stages, the per-path ones name a
// path, and an error's title is whatever the ingest stored (no humanizer this
// epic, PRD A5).

export function leakTitle(from: string, to: string): string {
  return `Fewer people than usual are getting from ${from} to ${to}`;
}

export function deadPageTitle(path: string): string {
  return `${path} gets views and nobody acts on it`;
}

export function overflowSummary(hidden: number): string {
  return `${count(hidden)} more open, ranked below these`;
}

// --- next steps ---------------------------------------------------------------
//
// One quiet sentence and at most ONE primary action per row (PRD A4d). An
// action may only point at a view that can actually answer the sentence above
// it, so a row with nothing to open offers nothing rather than a dead link.

export interface NextStep {
  next_step: string;
  action: { label: string; href: string } | null;
}

/**
 * Where the ladder itself sends you, once a row has left its evidence behind —
 * and it is NOT the same answer for every row.
 *
 * The only measurement this product ships is T2's change verdict, and it reads
 * one thing: a funnel stage transition over the 7 whole days after a change
 * the owner marked, compared with that step's own trailing normal. It is not a
 * reading of an error, of a page's speed, of a page nobody uses, or of a line
 * somebody typed — so `funnelRow` decides whether "we will measure this" is a
 * sentence this board is allowed to say at all.
 *
 * A row it is not about gets the same rung with no verdict link and the plain
 * admission instead. An action that opened a reading which could never be about
 * the row above it is worse than no action: it is a promise, and the reader
 * only finds out it was empty after the day it was promised for.
 */
export function ladderStep(status: BoardStatus, funnelRow: boolean): NextStep | null {
  if (status === 'fix_in_review') {
    return funnelRow
      ? {
          next_step:
            'Mark the change on your Overview when it goes live, and we read your funnel over the 7 whole days after it, against the 28 days before it.',
          action: { label: 'Mark the change', href: '/app' },
        }
      : {
          next_step:
            'Nothing of ours measures this one — our one reading is on your funnel. Move it along yourself once the fix is live and you have checked it.',
          action: null,
        };
  }
  if (status === 'measuring') {
    return funnelRow
      ? {
          next_step:
            'Read the funnel verdict on your Overview once the 7 whole days after your change are over — it cannot tell you your fix is what moved it.',
          action: { label: 'Read the verdict', href: '/app' },
        }
      : {
          next_step:
            'Nothing of ours measures this one — our one reading is on your funnel, and it cannot see this. Check it yourself, and close the row when you are satisfied.',
          action: null,
        };
  }
  if (status === 'resolved') {
    return {
      next_step: 'Nothing to do. If it comes back, move it to Open again.',
      action: null,
    };
  }
  return null;
}

export function errorStep(status: BoardStatus): NextStep {
  return (
    ladderStep(status, false) ?? {
      next_step: 'Open Errors and read the stack, with the message for your builder under it.',
      action: { label: 'See the error', href: '/app/errors' },
    }
  );
}

/**
 * A row the owner typed has no evidence to open, so it gets no action at all.
 *
 * The draft sends this row to the agent chat ("Agent asked: which popup?
 * Reply"). There is no agent to ask — the Phase-3 roster is upcoming, not live
 * — so the row says what is actually true of it instead.
 */
export function ownStep(status: BoardStatus): NextStep {
  return (
    ladderStep(status, false) ?? {
      next_step: 'Nothing of ours watches this one — move it along the ladder as you work on it.',
      action: null,
    }
  );
}

// --- the panel's own words ----------------------------------------------------

export const BOARD_TITLE = 'Issues';
export const BOARD_HEADING = 'Everything worth fixing, tracked in one place';

/**
 * The draft's sub, reworded — see the declared deviations on the Issues page.
 *
 * The drawn line ("an issue closes only when its fix is merged and measured —
 * never because someone said 'done'") is a closure rule this panel does not
 * enforce and could not: the status control three inches below it is the ONLY
 * thing that closes a row, and the note at the foot of the same panel says so.
 * Two sentences on one panel stating opposite rules is worse than either, and
 * the sub is the one a reader takes away — so it owns the declaration instead
 * of claiming an enforcement.
 */
export const BOARD_SUB =
  'closing a row is your call — the ladder holds where you put it, and it cannot check a merge';

export const LADDER_NOTE = `Status ladder: ${LADDER.map((s) => STATUS_LABEL[s]).join(' → ')}.`;

export const DECLARED_NOTE =
  'You set the status. We cannot see your code or your pull requests, so nothing here moves on its own.';

/**
 * "We can do the measuring" was a bigger claim than the engine makes.
 *
 * One measurement ships, it reads one thing, and it is not about most of this
 * board — so the note names what the verdict actually is, what it cannot tell
 * you even where it applies, and which rows it has nothing to say about.
 */
export const CLOSURE_NOTE =
  'Resolved means the fix is merged and measured. The measuring we can do is one reading, on your ' +
  'funnel: mark the change on your Overview and we read your funnel over the 7 whole days after it, against the 28 ' +
  'days before it — and everything else that happened in those days is in that number too, so it cannot tell you your fix ' +
  'is what moved it. On an error, a slow page, a quiet page or a row you added, nothing of ours ' +
  'measures the fix at all. The merge is your word: connecting a repository to this product is not ' +
  'something we do yet.';

/**
 * The last clause matters more than it looks. A briefing row is READ from the
 * newest briefing rather than copied onto the board, so a finding the briefing
 * stops emitting stops being a row — and a reader who watched one disappear
 * without being told why would reasonably assume the board lost it.
 */
export const SOURCES_NOTE =
  'Errors your visitors hit and findings from your morning briefing open rows here on their own, and ' +
  'you can add your own — the board treats them the same way. A briefing row leaves the board when ' +
  'your briefing stops reporting it; a row you added stays until you close it.';

export function trackingNote(errorLimit: number): string {
  return `The board tracks up to ${count(errorLimit)} errors at a time, the ones that touched the most people first.`;
}

/** Q6-A: the section for errors the platform or an installed app owns. The
 *  sentence under it travels in the response (`not_yours_note`). */
export const NOT_YOURS_HEADING = 'Not yours to fix';

export const EMPTY_HEADING = 'Nothing is waiting on you';
export const EMPTY_BODY =
  'Errors your visitors hit and findings from your morning briefing open rows here on their own. ' +
  'You can add one yourself any time.';

/**
 * The other empty board: one whose briefing has never run.
 *
 * "Nothing is waiting on you" over a day-one workspace is a verdict on a read
 * that has not happened — half these rows come from a briefing that has not
 * been composed yet. The Overview's digest panel already distinguishes exactly
 * this case, and the two surfaces sit on the same page, so they must not
 * answer it differently.
 *
 * IT LIVES HERE, of all places, for the reason the header gives: lib/digest-
 * copy owns the briefing's words but imports the detection constants from
 * @convertlyft/db at runtime, so no client view can import it. This module is
 * the one both views can read, so the sentence is defined once here and the
 * digest panel imports it back.
 */
export const BRIEFING_PENDING = 'Your first digest arrives tomorrow at 06:00 UTC.';
export const BRIEFING_PENDING_BODY =
  'Every morning it reads your funnel, your errors, your page speed and the pages nobody uses, ' +
  'and tells you what to look at.';

/**
 * Before the board has been read, and after a filter that matched nothing.
 *
 * LOADING IS NOT EMPTY. An unread board rendered as "nothing is waiting on
 * you" would be the product stating a fact about the workspace it has not
 * looked up yet — the same fabrication class as a zero standing in for an
 * absent measurement.
 */
export const LOADING_BODY = 'Reading your board…';
export const NONE_OPEN = 'Nothing is open right now.';
export const NONE_RESOLVED = 'Nothing has been closed yet.';

/** The lengths the store accepts, restated for the same reason LADDER is: the
 *  view imports them and must not pull the db package into the browser. Pinned
 *  to `BOARD_TITLE_MAX` / `BOARD_PATH_MAX` by a test. */
export const TITLE_MAX = 200;
export const PATH_MAX = 400;

export const ADD_SUMMARY = 'Add something you noticed';
export const ADD_TITLE_PLACEHOLDER = 'Newsletter popup fires twice';
export const ADD_PATH_PLACEHOLDER = '/checkout — optional';
export const ADD_SUBMIT = 'Add to the board';

export const DENIED_NOTE = 'Only the workspace owner can change this board.';
export const FAILED_NOTE = 'We couldn’t save that — please try again.';

/** The filter the draft draws above the table. */
export const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'open', label: 'Open' },
  { value: 'resolved', label: 'Resolved' },
] as const;

export type BoardFilter = (typeof FILTERS)[number]['value'];
