/**
 * G8 (SPEED-SCALE-BUILD) — AI-proposed wording for one part of a page.
 *
 * The owner describes the change ("make the button sound less pushy"); the
 * model proposes up to three rewrites of THAT element's words, in the site's
 * own voice (it is shown the page's other headings and buttons). Nothing is
 * saved here: the room shows the proposals one at a time, a chosen one is
 * [removed when published: a note that named a real site or a private business detail]
 * live only when the owner switches it on.
 *
 * Every proposal is screened before it is shown: the swap refusals (never a
 * price, stock, legal text or a claim about the business), the words voice.md
 * forbids, and any number the original did not already carry — a model must
 * not invent a figure on somebody's live page.
 */
import type { PgDriver } from './connections-store.ts';
import type { EnvMap } from './config.ts';
import { narrateAsk } from './ask-narrate.ts';
import { ledger, narrateAskWorstUsd, withPlatformHold } from './ask-ledger.ts';
import { spendBlockReason } from '../../../packages/db/src/operator-budget.ts';
import { refuseSwap } from '../../../packages/db/src/swap-refusals.ts';
import { recordVendorCall } from '../../web/vendor-calls.mjs';
import { BANNED } from './content-draft.ts';

export const MAX_PROPOSALS = 3;

export function proposeSpine(): string {
  return [
    'You rewrite the words of ONE element on a website, as its owner asked.',
    `Answer with at most ${MAX_PROPOSALS} rewrites, one per line, each line starting "1. ", "2. ", "3. ". Nothing else.`,
    'Keep the site\'s own voice: match the tone, length and capitalisation of the other words from the page you are shown.',
    'Keep roughly the length of the original. Plain words. No exclamation marks unless the site uses them.',
    'Never mention a price, a discount, a number, stock or availability, a guarantee, a legal term, or a claim about the business that the original does not make.',
    'Never use: revolutionary, AI-powered, game-changing, seamless, best, leading, #1, guaranteed.',
  ].join('\n');
}

export function proposeBrief(input: { description: string; original: string; siteWords: readonly string[] }): string {
  const words = input.siteWords.slice(0, 12).map((w) => `- ${w}`).join('\n');
  return [
    `The element's words today: "${input.original}"`,
    `What the owner wants: ${input.description}`,
    words ? `Other words on this page (the site's voice):\n${words}` : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** The numbered lines out of the model's answer. */
export function parseProposals(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((l) => /^\s*\d+[.)]\s+(.+?)\s*$/.exec(l)?.[1] ?? '')
    .map((t) => t.replace(/^["“”']+|["“”']+$/g, '').trim())
    .filter((t) => t !== '')
    .slice(0, MAX_PROPOSALS);
}

const numbersIn = (s: string): string[] => s.match(/\d+(?:[.,]\d+)*/g) ?? [];

/** Each proposal kept, or refused with the reason the owner would be told. */
export function screenProposals(
  proposals: readonly string[],
  ctx: { original: string; selector: string },
): { kept: string[]; refused: Array<{ text: string; because: string }> } {
  const kept: string[] = [];
  const refused: Array<{ text: string; because: string }> = [];
  const allowed = new Set(numbersIn(ctx.original));
  for (const text of proposals) {
    if (text === ctx.original.trim()) continue;
    const refusal = refuseSwap({ name: 'Suggested wording', elementSelector: ctx.selector, changeKind: 'text', changeValue: text });
    if (refusal) {
      refused.push({ text, because: refusal.because });
      continue;
    }
    const banned = BANNED.find((w) => text.toLowerCase().includes(w));
    if (banned) {
      refused.push({ text, because: `It used “${banned}”, a word we do not put on anyone's page.` });
      continue;
    }
    const invented = numbersIn(text).find((n) => !allowed.has(n));
    if (invented) {
      refused.push({ text, because: `It added a number (${invented}) the page does not say. We do not invent figures.` });
      continue;
    }
    kept.push(text);
  }
  return { kept, refused };
}

export type ProposeOutcome =
  | { ok: true; proposals: string[]; refused: Array<{ text: string; because: string }> }
  | { ok: false; status: number; error: string };

export async function proposeSwapCopy(
  deps: { env: EnvMap; store: PgDriver; fetchImpl: typeof fetch; narrate?: typeof narrateAsk },
  input: { ws: string; description: string; original: string; selector: string; siteWords: readonly string[] },
): Promise<ProposeOutcome> {
  const key = deps.env.OPENROUTER_API_KEY;
  if (!key) return { ok: false, status: 503, error: 'No model key is configured on this deployment, so nothing can be suggested.' };
  const spend = await ledger(deps.store, input.ws);
  if (spend.spent >= spend.cap) {
    return { ok: false, status: 429, error: `This site has reached its daily spending ceiling (${spend.cap}), so nothing was suggested.` };
  }
  let raw = '';
  // CVL-712: the call's worst case is held on the platform day before it runs, and let go once its cost is recorded.
  const ask: Parameters<typeof narrateAsk>[0] = {
    key,
    fetchImpl: deps.fetchImpl,
    // The call is the charge, recorded whatever happens to the proposals (0265).
    onVendorCall: (facts) => recordVendorCall(deps.store, { ...facts, workspaceId: input.ws, feature: 'swap-propose' }),
    spine: proposeSpine(),
    brief: proposeBrief(input),
    question: 'Write the rewrites.',
    history: [],
    maxTokens: 400,
  };
  // CVL-712: the call's worst case is held on the platform day before it runs, and let go once its cost is recorded.
  const held = await withPlatformHold(deps.store, input.ws, narrateAskWorstUsd(ask), () => (deps.narrate ?? narrateAsk)(ask, (text) => { raw += text; }));
  if ('blocked' in held) return { ok: false, status: 402, error: spendBlockReason(held.blocked) };
  const narration = held.value;
  if (narration.finishReason === 'length') {
    return { ok: false, status: 502, error: 'The model ran out of room before it finished, so nothing is shown. Try again.' };
  }
  const screened = screenProposals(parseProposals(raw), { original: input.original, selector: input.selector });
  return { ok: true, proposals: screened.kept, refused: screened.refused };
}
