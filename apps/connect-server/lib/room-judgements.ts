/**
 * THE ROOM'S THREE JUDGEMENTS (S25), AND THE GATE THEY ALL SIT BEHIND.
 *
 * The crawler has five of these about a page. These three are about the
 * room's own data, and they exist for the same reason: a rule can tell you two
 * strings are similar and cannot tell you whether a rival sells what you sell.
 *
 *   rival-type          is this competitor in the same business as you, or
 *                       does it merely rank for the same words?
 *   best-page           which of YOUR pages is the one that should rank for
 *                       this search?
 *   discover-relevance  is this suggested keyword about your business at all?
 *
 * ────────────────────────────────────────────────────────────────────────────
 * SHOWN ONLY ONCE VERIFIED, AND THE GATE IS THE CRAWLER'S
 * ────────────────────────────────────────────────────────────────────────────
 * The harness that scores judgements lives in the crawler, and its verdict
 * travels on every crawl (S10). So the room asks the same question the room's
 * findings ask: has the build that produced this data verified the thing I am
 * about to show? A judgement with no verdict behind it is withheld, WITH a
 * sentence — a screen that silently shows less than it did is a screen nobody
 * can debug.
 *
 * NOT MEASURED IS NOT A VERDICT, here as everywhere: a 429, a 529, a timeout,
 * a missing key or an answer outside the closed set all produce nothing, and
 * nothing is shown as "not measured" rather than as the safest-looking answer.
 */

import { askClosed, type JevDeps } from './jev';

export type RivalType = 'competitor' | 'unrelated';
export type DiscoverRelevance = 'relevant' | 'unrelated';

export interface RoomJudgementGate {
  /** `fields` off the crawl payload's `crawler` block. */
  readonly verifiedFields?: string[];
}

/**
 * Whether this build has verified the room's judgements.
 *
 * FALSE FOR EVERY UNCERTAIN CASE — no crawl, no verdict, a verdict that does
 * not mention them. All three are "we have not shown this works", and a screen
 * that guessed otherwise would be showing an owner an opinion dressed as a
 * measurement.
 */
export function roomJudgementsVerified(gate: RoomJudgementGate | null | undefined): boolean {
  const fields = gate?.verifiedFields;
  return Array.isArray(fields) && fields.includes('judgements.en');
}

/** What a withheld judgement says instead of nothing. */
export const WITHHELD_NOTE =
  'We are not showing this yet: the check behind it has not been verified on this build of the '
  + 'crawler. It is withheld rather than guessed.';

export interface RivalInput {
  readonly ourSite: string;
  readonly ourDescription: string;
  readonly rivalDomain: string;
  readonly rivalTitle: string;
  readonly rivalDescription: string;
}

export async function rivalType(
  input: RivalInput,
  gate: RoomJudgementGate | null,
  deps: JevDeps = {},
): Promise<RivalType | null> {
  if (!roomJudgementsVerified(gate)) return null;
  return askClosed(
    'Do these two businesses sell the same kind of thing to the same kind of customer? Answer with '
    + 'exactly one word: competitor, unrelated.',
    [
      `US: ${input.ourSite}`,
      `WHAT WE SAY WE DO: ${input.ourDescription.slice(0, 600)}`,
      `THEM: ${input.rivalDomain}`,
      `WHAT THEY SAY THEY DO: ${`${input.rivalTitle} ${input.rivalDescription}`.slice(0, 600)}`,
    ].join('\n'),
    ['competitor', 'unrelated'],
    deps,
  );
}

export interface BestPageInput {
  readonly keyword: string;
  /** The candidate pages, as the room already holds them. */
  readonly pages: ReadonlyArray<{ url: string; title: string; text: string }>;
}

/**
 * Which of our pages should rank for this search.
 *
 * THE ANSWER SET IS THE CANDIDATE LIST, which is what makes this closed: the
 * model picks an index, and an index outside the list is discarded. It cannot
 * name a page that does not exist, which is the failure mode of asking for a
 * URL.
 *
 * ONE CANDIDATE IS NOT A CHOICE. With a single page there is nothing to judge
 * and the answer is that page, free — asking would be paying for arithmetic.
 */
export async function bestPageFor(
  input: BestPageInput,
  gate: RoomJudgementGate | null,
  deps: JevDeps = {},
): Promise<{ url: string; evidence: 'indexed' | 'modelled' } | null> {
  if (input.pages.length === 0) return null;
  if (input.pages.length === 1) return { url: input.pages[0]!.url, evidence: 'indexed' };
  if (!roomJudgementsVerified(gate)) return null;

  const labels = input.pages.map((_, i) => String(i + 1));
  const answer = await askClosed(
    `Which ONE of the numbered pages below is the best answer for the search "${input.keyword}"? `
    + `Answer with exactly one number: ${labels.join(', ')}.`,
    input.pages
      .map((p, i) => `${i + 1}. ${p.title}\n   ${p.text.slice(0, 300)}`)
      .join('\n\n'),
    labels,
    deps,
  );
  if (answer === null) return null;
  const page = input.pages[Number(answer) - 1];
  return page ? { url: page.url, evidence: 'modelled' } : null;
}

export async function discoverRelevance(
  input: { keyword: string; ourDescription: string },
  gate: RoomJudgementGate | null,
  deps: JevDeps = {},
): Promise<DiscoverRelevance | null> {
  if (!roomJudgementsVerified(gate)) return null;
  return askClosed(
    'Is this search about the business described below? Answer with exactly one word: relevant, '
    + 'unrelated.',
    `BUSINESS: ${input.ourDescription.slice(0, 600)}\n\nSEARCH: ${input.keyword}`,
    ['relevant', 'unrelated'],
    deps,
  );
}
