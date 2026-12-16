import type { AskStep, AskToolOutcome, AskToolRequest } from './ask-tools.ts';
import type { routeAsk } from './ask-narrate.ts';
import type { sink } from './ask-stream.ts';
import { ROUTE_STEP, statusLineFor } from './ask-copy.ts';
import { refusedHints, secondRoutePicks, secondRouteSituation, type AskQuestion } from './ask-second-route.ts';

/**
 * THE SECOND ROUTE, AT MOST ONCE (`ask-second-route.ts` says why): a reading refused and named a tool
 * this turn did not run, so the router is asked again with that refusal in front of it, and what it
 * picks runs. Moved out of ask-turn.ts as it was (file ceiling); the turn passes in its router call
 * and its readings runner, which carries the gate (CVL-462: rebuilt from this turn's first readings).
 *
 * Nothing happens when no refusal named a tool. A router that cannot be reached twice leaves the first
 * readings exactly as they were: the second route is a courtesy, never the turn.
 */
export async function secondPass(opts: {
  outcomes: readonly AskToolOutcome[];
  baseSituation: string | null;
  route: (situation: string) => ReturnType<typeof routeAsk>;
  run: (picks: AskToolRequest[]) => Promise<AskToolOutcome[]>;
  /** The router answered: its cost and its question go on the turn at once, as they did inline. */
  onRouted: (costUsd: number, ask: AskQuestion | null) => void;
  /** The picks ran: their outcomes join the turn's. */
  onRan: (picks: AskToolRequest[], more: AskToolOutcome[]) => void;
  step: (s: AskStep) => void;
  out: ReturnType<typeof sink>;
  turnId: string;
}): Promise<void> {
  const hints = refusedHints(opts.outcomes);
  if (hints.named.length === 0) return;
  const again = Date.now();
  opts.step({ id: 'route', label: ROUTE_STEP, state: 'running' });
  try {
    const second = await opts.route(secondRouteSituation(opts.baseSituation, hints.lines));
    opts.onRouted(second.costUsd ?? 0, second.ask);
    opts.step({ id: 'route', label: ROUTE_STEP, state: 'done', ms: Date.now() - again });
    if (second.ask) opts.out.send('ask', { turn_id: opts.turnId, ...second.ask });
    const picks = secondRoutePicks(second.tools, hints.named);
    if (picks.length > 0) {
      opts.out.send('status', { text: statusLineFor(picks.map((r) => r.name)) });
      opts.onRan(picks, await opts.run(picks));
    }
  } catch {
    opts.step({ id: 'route', label: ROUTE_STEP, state: 'failed', ms: Date.now() - again });
  }
}
