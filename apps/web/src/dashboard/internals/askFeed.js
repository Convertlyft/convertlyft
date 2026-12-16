// D5 / D9 / D10 — WHAT THE FEED SHOWS, decided without a DOM.
//
// The rule the PRD sets and this enforces: an empty list is NEVER shown as a
// list. "Since you were last here" with nothing under it reads as "nothing
// changed", which is a claim nobody made, and a zero in it would be a figure
// nobody measured. So every state has a sentence, and the sentence says which
// state it is.

import { emptyLine } from './askHome';

/**
 * Which of the four states the feed is in.
 *
 *   cards        there is something to show
 *   failed       the read did not come back — checked FIRST, because showing
 *                "nothing new" over a failed read is the page inventing a
 *                reassurance it has no grounds for
 *   no-events    nothing has ever arrived from this site
 *   nothing-new  events arrive, and none of them needs the owner
 *
 * @param {{ failed?: boolean, cards?: Array<unknown>, hasEvents?: boolean, lastVisit?: string|null }} input
 * @returns {{ kind: string, line: string|null }}
 */
export function feedState({ failed = false, cards = [], hasEvents = false, lastVisit = null }) {
  if (failed) return { kind: 'failed', line: emptyLine('feed', { failed: true }) };
  if (Array.isArray(cards) && cards.length > 0) return { kind: 'cards', line: null };
  if (!hasEvents) return { kind: 'no-events', line: emptyLine('feed', { hasEvents: false }) };
  return { kind: 'nothing-new', line: emptyLine('feed', { hasEvents: true, lastVisit }) };
}

/**
 * The failed sentence without its trailing affordance.
 *
 * The PRD's wording is "Couldn't load what changed · Try again", and that
 * stays — it is the line an owner reads when nothing can retry for them. But
 * where a real button carries the retry, rendering both puts "Try again" on
 * the page twice in a row, which is what it looked like on 2026-09-24.
 *
 * @param {string|null} line @returns {string|null}
 */
export function withoutRetry(line) {
  return typeof line === 'string' ? line.replace(/\s*·\s*Try again$/, '') : line;
}

/**
 * WHAT A CARD OFFERS TO DO.
 *
 * THE SIGNAL'S OWN SUBJECT DECIDES IT, so nothing is invented. A finding about
 * a PAGE names that page, and a text change to a page is a thing this product
 * already knows how to draft — so that card offers it. Everything else offers
 * "Add a to-do" (in What to do), which is honest for any signal whatever it is about.
 *
 * WHAT IS NOT OFFERED, and why: "create a funnel" needs steps nobody has named
 * and "draft a swap" on a tag that has stopped sending is nonsense. A card that
 * offers the wrong action is worse than one that offers fewer — the owner is
 * already having a bad day when they read it.
 *
 * `drafted` IS WHAT MAKES THE APPROVAL CARD SAY "Drafting…" FIRST. A drafted
 * action costs a model call when it is PRESSED, exactly as that action costs
 * one everywhere else in the product; nothing is spent building the feed.
 *
 * `canDraft` false — Ask switched off, so there is no model to write the
 * draft — and a page card falls back to Add a to-do like every other card.
 */
export function cardAction(card, { canDraft = true } = {}) {
  if (!card || typeof card !== 'object') return null;
  if (canDraft && card.subjectKind === 'page' && typeof card.subject === 'string' && card.subject !== '') {
    return {
      id: 'draft-change',
      label: 'Draft a change',
      drafted: true,
      subject: card.subject,
      summary: `Write a text change for ${card.subject}, saved switched OFF for you to read.`,
    };
  }
  return {
    id: 'add-todo',
    label: 'Add a to-do',
    drafted: false,
    summary: `Add “${card.title}” to What to do.`,
  };
}

/**
 * The phase an inline approval card is in, and what its button says.
 *
 * `offered` -> `drafting` (only for a drafted action) -> `running` -> `done`
 * or `failed`. NOTHING APPLIES ON THE FIRST CLICK: pressing the action opens
 * the card, and a second, separate press is the approval.
 */
export function approvalVerb(phase) {
  if (phase === 'drafting') return 'Drafting…';
  if (phase === 'running') return 'Applying…';
  if (phase === 'failed') return 'Try again';
  return 'Approve';
}

/** The line under a card once the owner has pressed. A failure names the
 *  reason the server gave, and the card STAYS — it never reads as applied. */
export function approvalLine(phase, { action, reason } = {}) {
  if (phase === 'done') return `What changed · ${action ?? 'applied'}`;
  if (phase === 'failed') return `Not applied · ${reason ?? 'it did not go through'}`;
  return null;
}

// Home's three cards ("Needs you") are the SAME read, ordered Fix first and
// then by the insight engine's rank: internals/homeLists.js `needsYou`.
