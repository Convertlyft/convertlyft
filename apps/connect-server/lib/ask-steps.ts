/**
 * THE STEP LIST OF ONE TURN — the lines a person watches, and the row they
 * leave behind. Split from `ask-turn.ts` at the 500-line ceiling (2026-08-30),
 * when the route step moved ahead of the router call and the file ran out of
 * room. The comments moved with the code they explain.
 *
 * TWO SHAPES OF THE SAME LIST, and the difference is the point. The WIRE
 * carries every transition as it happens — `running`, then `done` or `failed`
 * with the milliseconds it took — because that is what makes a wait legible.
 * The ROW keeps the final state of each: a step whose id has been seen replaces
 * it, so the stored turn holds one line per thing that ran, in the order it
 * started. Reopening a thread shows what happened, not a replay of the waiting.
 *
 * `record` EXISTS FOR THE FRAMES THAT MAY NOT BE SENT. Nothing follows a
 * refusal on the wire — `refused` is the last frame a refused turn writes — so
 * a step that resolves after one is written into the row and no further.
 */
import type { AskStep } from './ask-store.ts';
import type { sink } from './ask-stream.ts';

export interface TurnSteps {
  /** The final state of each step, in the order they started. Stored. */
  steps: AskStep[];
  /** Write into the row without sending a frame. */
  record: (step: AskStep) => void;
  /** Write into the row and send the frame. */
  step: (step: AskStep) => void;
}

export function createSteps(out: ReturnType<typeof sink>): TurnSteps {
  const steps: AskStep[] = [];
  const record = (s: AskStep): void => {
    const at = steps.findIndex((x) => x.id === s.id);
    if (at === -1) steps.push(s);
    else steps[at] = s;
  };
  return {
    steps,
    record,
    step: (s: AskStep): void => {
      record(s);
      out.send('step', s);
    },
  };
}
