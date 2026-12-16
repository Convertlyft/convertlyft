/**
 * THE THREE GATES THAT CAN END A TURN BEFORE IT SPENDS ANYTHING.
 *
 * Split out of `ask-turn.ts` at the repo's 500-line ceiling (2026-09-24). They
 * belong together and they belong before everything else: each one is a reason
 * this turn must not reach a model, and each answers in the vocabulary the
 * rest of the surface already uses.
 *
 * Order is load-bearing. A surface nobody measured is refused before the key
 * is even looked at, because "we have never been able to look" is true whether
 * or not a model is configured; the ceiling is last because it is the only one
 * that depends on what the day has already cost.
 */
import { MODE_ROUTER } from './ask-copy.ts';
import { absentSurfaces, answerWith, type ExecOutcome, type TurnRow } from './ask-ledger.ts';
import type { PgDriver } from './connections-store.ts';
import type { sink } from './ask-stream.ts';
import { spendBlockReason, type SpendBlock } from '../../../packages/db/src/operator-budget.ts';

export interface Preflight {
  row: TurnRow;
  out: ReturnType<typeof sink>;
  store: PgDriver;
  ws: string;
  surface: string | null;
  key: string | undefined;
  spend: { ask: number; operator: number; cap: number; isPlatformDefault: boolean; spent: number; block?: SpendBlock | null };
}

/** The outcome that ends the turn, or null to carry on. */
export async function preflight(p: Preflight): Promise<ExecOutcome | null> {
  // 1. NEVER MEASURED. Refused before a tool runs and before a model is called:
  //    "we looked and found nothing" and "we have never been able to look" are
  //    opposite facts, and spending money to blur them would be worse than not
  //    answering.
  if (p.surface && (await absentSurfaces(p.store, p.ws)).includes(p.surface)) {
    // No second status line: the opening one is already on this wire, and a
    // turn that reads nothing may not follow it with "Reading your site…".
    p.out.send('meta', { mode: 'router', mode_line: MODE_ROUTER, tools: [], readings: [] });
    const answer =
      `We have not measured ${p.surface} on this site yet, so there is nothing to report. ` +
      'That is missing data, not a clean result.';
    p.out.send('text', { text: answer });
    return answerWith(p.row, 
      { status: 'ready', answer, citations: [], available: {}, refusal: null, parts: [], steps: [], related: [] },
      { mode: 'router', tools_used: [], cost_usd: 0, first_token_ms: null, mode_line: MODE_ROUTER },
    );
  }

  // 2. NO KEY, NO PRETENDING. The deterministic router answers in the browser,
  //    where it already lives with the findings payload — this route says so
  //    and spends nothing.
  if (!p.key) {
    p.out.send('meta', { mode: 'router', mode_line: MODE_ROUTER, tools: [], readings: [] });
    return answerWith(p.row, 
      { status: 'ready', answer: '', citations: [], available: {}, refusal: null, parts: [], steps: [], related: [] },
      { mode: 'router', tools_used: [], cost_usd: 0, first_token_ms: null, mode_line: MODE_ROUTER, defer_to_router: true },
    );
  }

  // 3. THE CEILING, SUMMED ACROSS BOTH LEDGERS, BEFORE ANY FETCH.
  if (p.spend.block || p.spend.spent >= p.spend.cap) {
    const refusal = p.spend.block ? spendBlockReason(p.spend.block) :
      // CVL-446 #7: never the day's dollar figures (Ask, operator runs, ceiling) in the owner's chat.
      'This site has used today’s limit for paid work, so nothing was sent to the model. It comes back at midnight, site time, or move up a plan step for a higher daily limit.';
    p.out.send('refused', { reason: refusal });
    return answerWith(p.row, 
      { status: 'refused', answer: '', citations: [], available: {}, refusal, parts: [], steps: [], related: [] },
      { mode: 'router', tools_used: [], cost_usd: null, first_token_ms: null, mode_line: MODE_ROUTER },
    );
  }

  return null;
}
