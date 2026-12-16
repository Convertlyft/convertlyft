/**
 * IS THIS SENTENCE IN THE PAGE? (S25)
 *
 * ────────────────────────────────────────────────────────────────────────────
 * WHAT THIS IS FOR
 * ────────────────────────────────────────────────────────────────────────────
 * The whole content lane rests on one rule: never add a fact the page did not
 * say. Every guard before this is a rule — banned words, a numeral that is not
 * in the source, a claim shape. They catch a lot and they cannot catch the
 * thing that actually goes wrong, which is a sentence that is fluent, plausible
 * and not in the page.
 *
 * So each drafted line is rated against the page's own words:
 *
 *   supported   the page says this.
 *   partly      part of it is in the page and part is not. USUALLY THE
 *               DANGEROUS ONE — a true half carries a false half past a reader
 *               who has already started nodding.
 *   not         the page does not say this.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * "NOT MEASURED" IS A FOURTH ANSWER AND IT IS NOT A PASS
 * ────────────────────────────────────────────────────────────────────────────
 * A line the model could not be asked about — no key, a timeout, a vendor
 * refusal — is NOT rated `supported`. It is `null`, the caller shows it as
 * unrated, and a draft with unrated lines is a draft a person has to read.
 * Defaulting an unknown to "supported" is how a grounding check becomes a
 * rubber stamp the first time a vendor has a bad afternoon.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * EVERY LINE CARRIES A REFERENCE TO ITS SOURCE SENTENCE
 * ────────────────────────────────────────────────────────────────────────────
 * A rating with no pointer is an opinion. The reference is the page's own
 * sentence, quoted, so an owner can check the rating himself rather than
 * taking our word for it — which is the only version of this that is worth
 * having on a screen.
 */

import { askClosed, type JevDeps } from './jev';

export type GroundingRating = 'supported' | 'partly' | 'not';
export const GROUNDING_RATINGS: readonly GroundingRating[] = ['supported', 'partly', 'not'];

export interface GroundedLine {
  readonly line: string;
  /** null is NOT MEASURED, and it is not a pass. */
  readonly rating: GroundingRating | null;
  /**
   * The page's own sentence this was judged against, quoted. Null when the
   * line was not rated, or when nothing in the page was close enough to
   * quote — a reference we made up would be worse than none.
   */
  readonly reference: string | null;
}

const QUESTION =
  'Does the SOURCE below say this? Answer with exactly one word: supported if the source says it, '
  + 'partly if some of it is in the source and some is not, not if the source does not say it.';

/** Sentences, roughly. Good enough to quote back; this is not a parser. */
export function sentencesOf(text: string): string[] {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * The page sentence closest to a drafted line, or null.
 *
 * WORD OVERLAP, NOT A MODEL. The reference exists so a person can check the
 * rating; asking the model to also choose the evidence for its own verdict is
 * asking it to mark its own work. Overlap is crude, it is ours, and when it
 * finds nothing it says so rather than quoting the first sentence on the page.
 */
export function closestSentence(line: string, sourceSentences: readonly string[]): string | null {
  const words = (s: string) => new Set(
    s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 3),
  );
  const target = words(line);
  if (target.size === 0) return null;
  let best: { sentence: string; score: number } | null = null;
  for (const sentence of sourceSentences) {
    const candidate = words(sentence);
    let shared = 0;
    for (const word of target) if (candidate.has(word)) shared += 1;
    const score = shared / target.size;
    if (!best || score > best.score) best = { sentence, score };
  }
  // A THIRD OF THE LINE'S OWN WORDS. Below that the "reference" is a sentence
  // that happens to share a couple of nouns, and printing it beside a rating
  // would be inventing evidence.
  return best && best.score >= 0.34 ? best.sentence : null;
}

/**
 * Rate each drafted line against the page's own words.
 *
 * ONE CALL PER LINE. A batched prompt asking about six lines at once gets six
 * answers whose order nobody can verify, and the failure is silent: line three
 * wears line four's rating and both look fine.
 */
export async function groundDraft(
  lines: readonly string[],
  sourceText: string,
  deps: JevDeps = {},
): Promise<GroundedLine[]> {
  const sentences = sentencesOf(sourceText);
  const source = sourceText.slice(0, 4_000);
  const out: GroundedLine[] = [];
  for (const line of lines) {
    const rating = await askClosed(
      QUESTION,
      `SOURCE:\n${source}\n\nSENTENCE:\n${line}`,
      GROUNDING_RATINGS,
      deps,
    );
    out.push({
      line,
      rating,
      // NO RATING, NO REFERENCE. Quoting a sentence beside "not measured"
      // would suggest we compared them.
      reference: rating === null ? null : closestSentence(line, sentences),
    });
  }
  return out;
}

/**
 * Whether a draft is safe to hand over without a person reading every line.
 *
 * ANY UNRATED LINE COUNTS AGAINST IT, the same as a `not`. The point of the
 * check is that somebody reads what the model could not vouch for, and an
 * unknown that passed silently would be the one case where nobody does.
 */
export function draftIsGrounded(lines: readonly GroundedLine[]): boolean {
  return lines.length > 0 && lines.every((l) => l.rating === 'supported');
}

/** What the screen says about a draft, in one sentence. */
export function groundingSummary(lines: readonly GroundedLine[]): string {
  if (lines.length === 0) return 'There are no lines to check.';
  const count = (rating: GroundingRating | null) => lines.filter((l) => l.rating === rating).length;
  const unrated = count(null);
  const parts: string[] = [];
  if (count('supported') > 0) parts.push(`${count('supported')} the page says`);
  if (count('partly') > 0) parts.push(`${count('partly')} only partly in the page`);
  if (count('not') > 0) parts.push(`${count('not')} the page does not say`);
  if (unrated > 0) parts.push(`${unrated} we could not check`);
  return `${parts.join(', ')}. Read anything that is not in the first group before you use it.`;
}
