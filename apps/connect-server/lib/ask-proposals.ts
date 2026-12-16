/**
 * THE CARDS A TURN MAY OFFER, AND THE PROOF EACH ONE NEEDS.
 *
 * Split from `ask-turn.ts` at the 500-line ceiling (2026-08-31, when the turn's
 * opening frame moved ahead of the database). The comments moved with the code
 * they explain; nothing about what a card is, or when it survives, changed.
 *
 * The model NOMINATES and the owner PRESSES. Nothing between the two is model
 * text: the action name is looked up in a fixed menu, the title and the line
 * are our copy, and the workspace is the one the turn is already running in.
 */
import { PROPOSABLE_ACTIONS } from './ask-copy.ts';
import type { AskProposal } from './ask-narrate.ts';
import type { AskToolOutcome } from './ask-tools.ts';

/** A card as it rides the `meta` frame and the stored payload. */
export type ProposalCard = Record<string, unknown>;

/** The card, assembled HERE: validated action name + OUR copy + the workspace
 *  it belongs to. No model text reaches the card. */
export function buildProposals(nominated: readonly AskProposal[], ws: string): ProposalCard[] {
  return nominated.flatMap((p) => {
    const card = PROPOSABLE_ACTIONS[p.action];
    if (!card) return [];
    return [
      {
        action: p.action,
        ...(p.seed ? { seed: p.seed } : {}),
        // A funnel draft rides validated: names and paths the owner reviews on
        // the card, in exactly the shape Approve would save.
        ...(p.name ? { name: p.name } : {}),
        ...(p.steps ? { steps: p.steps } : {}),
        ws,
        title: card.title,
        line: card.line,
      },
    ];
  });
}

/**
 * A CARD'S PRECONDITION IS PROVED HERE, NOT AT NOMINATION. The router nominates
 * before any tool has run — its prompt says "only when it reports can_push",
 * but a prompt is a request. Measured on staging 2026-08-30: a fresh workspace
 * was offered the push card in the same turn that cited github.can_push = no,
 * github.status = disconnected. So the nomination is re-checked against the
 * outcome that exists now: the card survives only when cvl_github_access ran,
 * succeeded, and reported can_push === true — a tool that did not run proves
 * nothing, and a press whose precondition is unknown is not offered. Dropped
 * silently: no frame says a card was withheld.
 */
export function proveProposals(cards: readonly ProposalCard[], outcomes: readonly AskToolOutcome[]): ProposalCard[] {
  const access = outcomes.find((o) => o.name === 'cvl_github_access');
  const pushProved =
    access?.ok === true &&
    typeof access.payload === 'object' &&
    access.payload !== null &&
    (access.payload as { can_push?: unknown }).can_push === true;
  // CVL-388 S28: no link opens without signing in, so "Share this answer by link" is never offered.
  const offered = cards.filter((p) => p.action !== 'share-answer');
  return pushProved ? offered : offered.filter((p) => p.action !== 'push-snippet');
}
