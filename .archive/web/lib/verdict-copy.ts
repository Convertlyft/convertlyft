import {
  MARKER_AFTER_DAYS,
  MARKER_BEFORE_DAYS,
  MARKER_MIN_VISITORS,
  type MarkerVerdict,
  type TransitionVerdict,
} from '@convertlyft/db';
import { dayLabel } from './digest-copy';
import { rateText } from '../../../packages/db/src/rate-text';

/**
 * CVL-77 / T2 — the verdict's words.
 *
 * Same rule as lib/digest-copy, and the same reason for existing: every
 * sentence the product can say about a marked change lives in ONE module, so
 * the claims boundary is one read (and one gate — tests/43).
 *
 * WHAT THIS MAY CLAIM. A verdict is a comparison: the 7 whole days after the
 * marker against the same funnel's 28 days before it (CVL-921 S14, owner
 * Q-S14 (3): no next-morning verdict), judged by the one Worked rule. That is all
 * the engine holds, so that is all these sentences say. There is no control
 * group and nothing else about the day is held still — a sale, a holiday, a
 * broken payment provider and the marked change all land in the same number —
 * so no sentence here says the change is what moved it. Every verdict carries
 * that boundary explicitly in its disclosure rather than leaving the reader to
 * infer a causal claim we cannot make.
 *
 * AND THE FOURTH STATE IS SPELLED OUT. "Not enough data" never borrows the
 * words of "no detectable change": it names the gate it failed and the real
 * number that failed it, so a quiet small site is never told its change did
 * nothing when the truth is nobody looked at enough of it to say.
 *
 * Composition (PRD A4d, carried from the digest panel): the finding in one
 * sentence, one quiet next-step line, exactly ONE primary action — the deep
 * link to the funnel step the sentence is about — and every supporting number
 * behind the row's disclosure.
 */

export type VerdictTone = 'lift' | 'leak' | 'quiet';
export type ChipTone = 'ok' | 'warn' | 'bad' | 'mut';

export interface RenderedVerdict {
  /** The marker's own words, or what we can honestly call it without them. */
  title: string;
  /** Quiet metadata: when the change was marked. */
  when: string;
  chip: { tone: ChipTone; label: string };
  tone: VerdictTone;
  headline: string;
  next_step: string;
  /** The row's ONE primary action; null when there is nothing to open. */
  action: { label: string; href: string } | null;
  /** Behind the disclosure — the arithmetic, and the boundary. */
  detail: string[];
}

function percent(rate: number): string {
  return rateText(rate);
}

function count(value: number): string {
  return value.toLocaleString('en-US');
}

function plural(value: number, one: string, many: string): string {
  return value === 1 ? one : many;
}

/**
 * The one sentence that keeps this surface honest. It is appended to EVERY
 * verdict's disclosure — including the good news, which is exactly where a
 * causal claim is most tempting to make and most expensive to be wrong about.
 */
function boundaryLine(verdict: MarkerVerdict): string {
  return (
    `This is what your funnel did from ${dayLabel(verdict.after_day)} to ${dayLabel(verdict.after_to)}, ` +
    `the ${MARKER_AFTER_DAYS} days after ${dayLabel(verdict.change_day)}, against the ${MARKER_BEFORE_DAYS} days before it. ` +
    `Everything else that happened in those days is in the number too, so we cannot tell you your change is what moved it.`
  );
}

/** The one Worked rule, in the owner's words (CVL-921 S14, Q-S14 (1)). */
const RULE_LINE = 'A step counts as moved only if it moved by at least a fifth and the visitors are enough to rule out chance.';
const AFTER = `in the ${MARKER_AFTER_DAYS} days after`;
const BEFORE = `in the ${MARKER_BEFORE_DAYS} days before`;

/**
 * The same boundary before anything has been read.
 *
 * The measured line above states that we looked at a day — which is false for
 * a marker whose day is not over, and false for a workspace whose funnel we
 * could not read. Printing it there would be the panel claiming a reading it
 * never took, in the one place a reader is most likely to trust it.
 */
function pendingBoundaryLine(verdict: MarkerVerdict): string {
  return (
    `Nothing has been compared yet. When ${dayLabel(verdict.after_to)} is over we read the ` +
    `${MARKER_AFTER_DAYS} days after ${dayLabel(verdict.change_day)} against the ${MARKER_BEFORE_DAYS} days before it — and everything ` +
    `else that happens in those days will be in that number too, so we will still not be able to tell ` +
    `you your change is what moved it.`
  );
}

function title(verdict: MarkerVerdict): string {
  const note = verdict.marker.note?.trim();
  if (verdict.marker.source === 'release') {
    return note ? `Release ${note}` : 'Release';
  }
  return note && note.length > 0 ? note : 'Change marked';
}

function when(verdict: MarkerVerdict): string {
  return verdict.marker.source === 'release'
    ? `First seen ${dayLabel(verdict.change_day)}`
    : `Marked ${dayLabel(verdict.change_day)}`;
}

/** One line per step in the disclosure, judged or not — the depth behind the
 *  headline, and the proof that the other steps were looked at too. */
function transitionLine(t: TransitionVerdict): string {
  const step = `${t.from_stage} → ${t.to_stage}`;
  if (t.state !== 'not_enough_data') {
    return `${step}: ${percent(t.rate!)} against ${percent(t.baseline_rate!)} before the change.`;
  }
  // NAME THE GATE THAT ACTUALLY STOPPED IT. A step with 99 visits reported as
  // "not judged — 99 visits entered" reads as a sample-size problem when the
  // real reason is that nobody reached the next step in the week before the
  // change, and the owner goes looking for traffic they already have.
  if (t.blocker === 'no_baseline') {
    // Which side of the ratio was empty is carried by baseline_days: zero days
    // with traffic means nobody entered; days with traffic and a zero mean
    // means nobody arrived at the far end of them.
    const missing =
      t.baseline_days === 0
        ? `nobody entered ${t.from_stage}`
        : `nobody reached ${t.to_stage}`;
    return (
      `${step}: not judged — ${missing} ${BEFORE} the change, ` +
      `so there is no rate to compare against.`
    );
  }
  // OUR limit, not the customer's history — see VerdictBlocker.
  if (t.blocker === 'not_a_rate') {
    return (
      `${step}: not judged — more visitors were seen at ${t.to_stage} than at ${t.from_stage}, ` +
      `so there is no rate to state.`
    );
  }
  if (t.entering_visitors === 0) return `${step}: not judged — nobody entered ${t.from_stage} ${AFTER} the change.`;
  return (
    `${step}: not judged — too few to tell: ${count(t.converting_visitors)} of ${count(t.entering_visitors)} ` +
    `${AFTER} the change, against ${count(t.baseline_converting)} of ${count(t.baseline_entering)} ${BEFORE} it.`
  );
}

function judged(verdict: MarkerVerdict, t: TransitionVerdict): string[] {
  return [
    `${count(t.converting_visitors)} visitors were seen at ${t.to_stage} against ` +
      `${count(t.entering_visitors)} at ${t.from_stage} from ${dayLabel(verdict.after_day)} to ${dayLabel(verdict.after_to)}; ` +
      `stage order is not enforced, so this is a ratio, not a path.`,
    `Compared with ${count(t.baseline_converting)} at ${t.to_stage} against ${count(t.baseline_entering)} at ` +
      `${t.from_stage} from ${dayLabel(verdict.baseline_from)} to ${dayLabel(verdict.baseline_to)}.`,
    RULE_LINE,
  ];
}

function stepAction(t: TransitionVerdict): { label: string; href: string } {
  return { label: 'See the step', href: `/app?stage=${encodeURIComponent(t.to_stage_key)}` };
}

export function renderVerdict(verdict: MarkerVerdict): RenderedVerdict {
  const head = { title: title(verdict), when: when(verdict) };
  const others = verdict.transitions
    .filter((t) => t !== verdict.headline)
    .map(transitionLine);

  if (verdict.state === 'improved' || verdict.state === 'worsened') {
    const t = verdict.headline!;
    const better = verdict.state === 'improved';
    return {
      ...head,
      // "Worse" is a leak — the row's own tone says so — and BRAND.md reserves
      // red for broken. The chip carries the warn tone WITH the amber dot; a
      // red chip on an amber row was the surface contradicting itself.
      chip: better ? { tone: 'ok', label: 'Better' } : { tone: 'warn', label: 'Worse' },
      tone: better ? 'lift' : 'leak',
      headline:
        `Since your change on ${dayLabel(verdict.change_day)}, ${better ? 'more' : 'fewer'} people ` +
        `are getting from ${t.from_stage} to ${t.to_stage} — ${percent(t.rate!)} ${AFTER} it, ` +
        `against ${percent(t.baseline_rate!)} over the ${MARKER_BEFORE_DAYS} days before it.`,
      next_step: better
        ? `Open the ${t.to_stage} step on your Overview funnel to see where the extra people came from.`
        : `Open the ${t.to_stage} step on your Overview funnel to see how many arrived and what they did, then decide what to keep.`,
      action: stepAction(t),
      detail: [...judged(verdict, t), ...others, boundaryLine(verdict)],
    };
  }

  if (verdict.state === 'no_detectable_change') {
    const t = verdict.headline!;
    return {
      ...head,
      chip: { tone: 'mut', label: 'No clear change' },
      tone: 'quiet',
      headline:
        `No detectable change after ${dayLabel(verdict.change_day)} — ${t.from_stage} to ` +
        `${t.to_stage} was ${percent(t.rate!)} ${AFTER} it, against ` +
        `${percent(t.baseline_rate!)} over the ${MARKER_BEFORE_DAYS} days before it.`,
      next_step: `Open the ${t.to_stage} step on your Overview funnel if you want the whole week.`,
      action: stepAction(t),
      detail: [...judged(verdict, t), ...others, boundaryLine(verdict)],
    };
  }

  // --- the fourth state: we could not tell, and here is exactly why ---------
  if (verdict.blocker === 'too_soon') {
    return {
      ...head,
      chip: { tone: 'mut', label: 'Still reading' },
      tone: 'quiet',
      headline:
        `We read the ${MARKER_AFTER_DAYS} whole days after a change against the ${MARKER_BEFORE_DAYS} days before it, ` +
        `and ${dayLabel(verdict.after_to)} is not over yet — so there is no verdict to give.`,
      next_step: `Nothing to do. This turns into a verdict once ${dayLabel(verdict.after_to)} is over.`,
      action: null,
      detail: [pendingBoundaryLine(verdict)],
    };
  }

  if (verdict.blocker === 'archived') {
    const month = new Date(`${verdict.after_day}T00:00:00Z`).toLocaleString('en', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    return {
      ...head,
      chip: { tone: 'mut', label: 'Archived' },
      tone: 'quiet',
      headline: `Visits from ${month} are archived, so this change can no longer be checked here.`,
      next_step: 'Nothing to do. Changes you mark from now on get a verdict as usual.',
      action: null,
      detail: [],
    };
  }

  if (verdict.blocker === 'no_funnel') {
    return {
      ...head,
      chip: { tone: 'mut', label: 'Not enough data' },
      tone: 'quiet',
      headline:
        'We could not read a funnel for this workspace, so there is nothing to compare the days after your change against.',
      next_step: 'Map at least two funnel stages, and the next change you mark gets a verdict.',
      action: null,
      detail: [pendingBoundaryLine(verdict)],
    };
  }

  if (verdict.blocker === 'no_baseline') {
    const t = verdict.headline!;
    // The old sentence said "there is no traffic in the 7 days before" for
    // every one of these, including the case where a full week of traffic is
    // on record and only the far end of the step was empty.
    const missing =
      t.baseline_days === 0
        ? `nobody entered ${t.from_stage}`
        : `nobody reached ${t.to_stage}`;
    return {
      ...head,
      chip: { tone: 'mut', label: 'Not enough data' },
      tone: 'quiet',
      headline:
        `Not enough data to tell yet — ${missing} ${BEFORE} ` +
        `${dayLabel(verdict.change_day)}, so there is no rate to compare ` +
        `the ${MARKER_AFTER_DAYS} days after it against.`,
      next_step:
        t.baseline_days === 0
          ? `Nothing to do. We need traffic in the ${MARKER_BEFORE_DAYS} days before a change to have a normal to judge it against.`
          : `Nothing to do. Once people are reaching ${t.to_stage} on an ordinary day, the next change you mark gets a verdict.`,
      action: null,
      // Every step, including the one the headline is about: filtering the
      // headline out left the row talking about a transition whose own line
      // was nowhere in the disclosure.
      detail: [...verdict.transitions.map(transitionLine), boundaryLine(verdict)],
    };
  }

  if (verdict.blocker === 'not_a_rate') {
    const t = verdict.headline!;
    return {
      ...head,
      chip: { tone: 'mut', label: 'Not enough data' },
      tone: 'quiet',
      headline:
        `We could not read a rate for this step — more visitors were seen at ${t.to_stage} ` +
        `than at ${t.from_stage} ${t.converting_visitors > t.entering_visitors ? AFTER : BEFORE} ${dayLabel(verdict.change_day)}.`,
      next_step:
        `Nothing to do here — but if ${t.to_stage} should be a step people reach after ` +
        `${t.from_stage}, check which events you mapped to each of them.`,
      action: null,
      detail: [...verdict.transitions.map(transitionLine), boundaryLine(verdict)],
    };
  }

  const t = verdict.headline;
  const shortfall =
    t && t.entering_visitors > 0
      ? `${count(t.entering_visitors)} ${plural(t.entering_visitors, 'visitor', 'visitors')} entered ` +
        `${t.from_stage} ${AFTER} ${dayLabel(verdict.change_day)} and ${count(t.baseline_entering)} ${BEFORE}; ` +
        `a step is only judged from ${MARKER_MIN_VISITORS} on each side, with enough of them reaching the next step to rule out chance.`
      : `nothing entered your funnel ${AFTER} ${dayLabel(verdict.change_day)}.`;
  return {
    ...head,
    chip: { tone: 'mut', label: 'Not enough data' },
    tone: 'quiet',
    headline: `Not enough data to tell yet — ${shortfall}`,
    next_step: `Nothing to do. The next change you mark gets a verdict once its step has ${MARKER_MIN_VISITORS} visitors on each side.`,
    action: null,
    detail: [...verdict.transitions.map(transitionLine), boundaryLine(verdict)],
  };
}
