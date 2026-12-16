/**
 * WHAT CALLING A TOOL CAN DO TO YOU — the four classes, and the law that
 * separates them (docs/DESIGN.md §10d.2).
 *
 * The WebMCP spec has no permission prompt, no user-gesture requirement and no
 * consent primitive, and says so plainly: an agent "cannot verify the tool's
 * actual effects before execution". Convertlyft already owns the answer to that
 * — the approval gate is the product's central mechanism — so the missing
 * primitive is supplied here, as a field every tool must carry.
 *
 * IT LIVES IN THE REGISTRY RATHER THAN IN THE BROWSER ADAPTER on purpose. A
 * class enforced only at the point of registration is a class that a second
 * registration path forgets. Declared beside the name and the schema, it
 * travels with the tool to every door: the server MCP publishes it, the REST
 * mirror publishes it, and the browser adapter refuses to build an executing
 * wrapper for anything this file says must be queued.
 *
 *   read   Executes. `readOnlyHint`. Returns what the UI would show.
 *   view   Executes. Changes only what is on screen — a range, a filter, which
 *          room is open. Trivially reversible by looking somewhere else.
 *   write  NEVER executes. Queues a proposal for a human press.
 *   spend  NEVER executes. States the published price in credits first, then
 *          queues for the same press.
 *
 * A future browser consent prompt is additive on top of this, never
 * load-bearing under it.
 */

export const TOOL_CLASSES = ['read', 'view', 'write', 'spend'] as const;

export type ToolClass = (typeof TOOL_CLASSES)[number];

/**
 * The two classes an agent may run without asking anybody.
 *
 * Written as an allowlist rather than as `!needsApproval` so that a fifth class
 * added later is refused by default. A new class that nobody classified must
 * behave like the dangerous half, not like the safe one.
 */
export function executesImmediately(cls: ToolClass): boolean {
  return cls === 'read' || cls === 'view';
}

/** The two that end at a proposal and a press. */
export function needsApproval(cls: ToolClass): boolean {
  return !executesImmediately(cls);
}

/**
 * The sentence a queued tool returns, in the product's own words.
 *
 * ONE STRING, because it is a promise: it tells a model that nothing happened
 * and names the only thing that can make it happen. Two spellings of that
 * promise on two surfaces is how one of them ends up claiming the change went
 * through.
 */
export const QUEUED_SENTENCE = 'Queued. Press Approve in Convertlyft to apply it.';

/**
 * The sentence the SERVER door returns for a write or a spend, today.
 *
 * NOT `QUEUED_SENTENCE`, and the difference is the whole point. "Queued. Press
 * Approve in Convertlyft" is a promise about a proposal that exists; until the
 * one fix pipeline lands (S17) the server door has nothing to queue into, and
 * saying "queued" about a queue with no row in it is the kind of sentence this
 * product exists to not write. So it says what is true: nothing happened, and
 * where the thing that can happen lives.
 *
 * S17 replaces this with a Drafted proposal and its id, at which point
 * `QUEUED_SENTENCE` becomes the honest one.
 */
export const NOT_EXECUTED_SENTENCE =
  'Nothing was done. This tool changes the site or uses paid work, and neither runs from the ' +
  'machine door — an owner does it in Convertlyft.';

/**
 * The same refusal once S17's queue is behind it — a DRAFT now exists.
 *
 * Still not `QUEUED_SENTENCE`. "Press Approve" is a promise about a row that
 * is waiting for a press, and a draft is not: somebody has to send it first
 * (`drafted -> queued_for_approval`). Telling a model to say "press Approve"
 * about a proposal that is not in the inbox is the same class of lie, one step
 * later.
 */
export function draftedSentence(proposalId: string): string {
  return (
    'Nothing was done yet. This is drafted as ' +
    proposalId +
    ' — an owner sends it for approval in Convertlyft, and approving it is what applies it.'
  );
}

/**
 * What a spend tool says BEFORE the sentence above — the price, from the
 * published list, never a number this file knows.
 *
 * `docs/DESIGN.md` §9: "Price before the press. Every AI action states its cost
 * before the button." A spend whose price cannot be read is not queued at all,
 * because a queued item with no price is a button an owner would press without
 * knowing what it costs.
 */
export function priceSentence(line: string): string {
  return `This costs ${line}. ${QUEUED_SENTENCE}`;
}

/** The refusal when the published price list cannot be read. Never a guess. */
export const NO_PRICE_REFUSAL =
  'We could not read the published price for this, so we have not queued it. ' +
  'Nothing spends here without its price on screen first.';
