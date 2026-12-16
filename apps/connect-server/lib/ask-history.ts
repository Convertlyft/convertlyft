/**
 * A PRIOR TURN, AS THE NEXT ONE SEES IT — what was said, and what was done.
 *
 * Split out of `ask-narrate.ts` when that file reached this repo's 500-line
 * ceiling. The seam is real: `ask-narrate.ts` is the two model CALLS a turn
 * makes; this is the shape of the turns BEFORE it, rendered into the messages
 * both calls read. Nothing here fetches, and nothing here knows a vendor.
 */

/**
 * A PRIOR TURN, AS THE NEXT ONE SEES IT — what was said, and what was done.
 *
 * It carried `{question, answer}` alone until 2026-09-13, which is
 * `JARVIS-BASELINE.md` failure class 8: a follow-up reached the router knowing
 * the prose of the last turn and nothing about its work, so "go ahead and
 * validate it" started blind. It would re-offer a reading that had just refused
 * and promise a figure the turn before it had already established it could not
 * get.
 *
 * THREE OF THE FOUR COST NOTHING TO STORE. `toolsUsed`, `refusal` and
 * `cannotMeasure` were already written to the row and already fetched by
 * `readThread` on every thread read; `ask-turn.ts` discarded them in its
 * `.map()`, so recovering them was a widening of an existing shape rather than
 * a new persistence path.
 *
 * `skills` IS NEW, and is the exception — it had no column until 0150, was
 * streamed to the browser and dropped, and nothing before 2026-09-13 can be
 * backfilled. The migration carries that reasoning in full.
 */
export interface Exchange {
  question: string;
  answer: string;
  /** The readings that ran on that turn. */
  toolsUsed?: readonly string[];
  /** Why that turn refused, if it did. */
  refusal?: string | null;
  /** What that turn could not measure — the coverage line's own list. */
  cannotMeasure?: readonly string[];
  /** The one question that turn put to the owner, and their answer if it has
   *  come (0151). Carried so the follow-up knows what was asked and chosen. */
  asked?: { question: string; answer: string | null } | null;
  /** The expertise packs that turn loaded (0150). Carried so a follow-up keeps
   *  the pack that made the first answer good rather than re-running the
   *  routing lottery and silently losing it. */
  skills?: readonly string[];
}

/** The last few turns, so a follow-up question means what it says. Bounded:
 *  a whole thread in the prompt is an unbounded bill. */
export const HISTORY_TURNS = 6;

/**
 * What a turn DID, as one bracketed line under what it said.
 *
 * IT IS EARNED, NOT DECORATIVE. A turn with nothing to declare renders exactly
 * as it did before, so a greeting thread stays a greeting thread and the
 * cheapest turns pay no tokens for an empty annotation.
 *
 * IT RIDES ON THE ASSISTANT MESSAGE RATHER THAN A SYSTEM LINE OF ITS OWN,
 * because T1.1 specifies the message *pair* and because interleaving system
 * messages between history turns is handled inconsistently across models. The
 * cost is that the shape is visible to the model as part of its own prior
 * words; it is bracketed and labelled so it reads as a record rather than as a
 * style to imitate. If an answer is ever seen copying this format, the fix is a
 * line in the spine, not a quieter annotation.
 */
function turnRecord(turn: Exchange): string {
  const parts: string[] = [];
  if (turn.toolsUsed?.length) parts.push(`readings: ${turn.toolsUsed.join(', ')}`);
  if (turn.refusal) parts.push(`refused: ${turn.refusal}`);
  if (turn.cannotMeasure?.length) parts.push(`could not measure: ${turn.cannotMeasure.join(', ')}`);
  if (turn.skills?.length) parts.push(`expertise: ${turn.skills.join(', ')}`);
  if (turn.asked) {
    parts.push(`asked: ${turn.asked.question}`);
    parts.push(turn.asked.answer ? `answered: ${turn.asked.answer}` : 'not yet answered');
  }
  return parts.length > 0 ? `\n\n[turn record — ${parts.join(' · ')}]` : '';
}

export function historyMessages(history: readonly Exchange[]): Array<{ role: 'user' | 'assistant'; content: string }> {
  return history.slice(-HISTORY_TURNS).flatMap((turn) => [
    { role: 'user' as const, content: turn.question },
    { role: 'assistant' as const, content: `${turn.answer}${turnRecord(turn)}` },
  ]);
}
