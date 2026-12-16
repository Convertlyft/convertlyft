// CVL-770 item 5 (S24) P2 — THE PRESS CARD'S WIRE AND WORDS (design final 3 Nov: §1, Rev 2 M5, owner Q114).
//
//   POST /connect/ask/press  { card_id, args_digest }  ->  201 { card_id, apply_turn_id } · 200 the same press again
//   POST /connect/ask/close  { conversation_id }       ->  200 { conversation_id, closed: true } · 404
//
// A card comes on a turn's steps read (`cards`, AskPressCardView: no args, only what it will write). The browser never
// decides whether a card may be pressed: the server checks it under the card's lock (0560 ask_press_card). The words are
// ASK_PRESS's (GLOSSARY.md), each field and fixed value by ask-press-words.ts, the same lookup the server stores cards with.
import * as React from 'react';
import { ASK_NOT_CHANGED, ASK_PRESS } from '../../../../../packages/db/src/owner-words';
import { pressFieldWord, pressValueWord } from '../../../../../packages/db/src/ask-press-words';
import { stepName } from './eventNames';

const own = (table, key) => (Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined);
const RANK = { proposed: 0, pressed: 1, applying: 2 };
/** How far along a card is. A card only moves forward (0560's trigger); every state past applying is its last. */
const rank = (state) => RANK[state] ?? 3;

/** The change's own words ("the new funnel"), never model text. */
export const changeOf = (tool) => own(ASK_NOT_CHANGED, tool) ?? ASK_NOT_CHANGED.anyChange;

/**
 * Every card the pane's runs hold, one copy each: the furthest along. The proposing turn's read stops when that turn
 * ends; the apply turn's read carries the same card on (§3.6: a card is on both turns' reads).
 */
export function cardsById(runs) {
  const out = new Map();
  for (const r of Object.values(runs ?? {})) {
    for (const c of r?.cards ?? []) {
      const had = out.get(c.id);
      if (!had || rank(c.state) > rank(had.state)) out.set(c.id, c);
    }
  }
  return out;
}

/**
 * What the card will write, each line `{ label, value }` in the owner's words, whole and as written (no markup). Null
 * when any field or fixed value has no word: the card is not offered (fail closed), as the server would not store it.
 */
export function cardRows(card) {
  const rows = [];
  for (const { field, text } of card.writes ?? []) {
    const label = pressFieldWord(card.tool, field);
    const value = pressValueWord(card.tool, field, text);
    if (label === null || value === null) return null;
    // A funnel step's event by the Funnels room's own name ("Added to cart"); a key it does not know, as itself.
    rows.push({ label, value: card.tool === 'cvl_create_funnel' && /\.event$/.test(field) ? stepName({ event: text }).text : value });
  }
  return rows;
}

const NO_SEAT = new Set(['seat_removed', 'right_removed', 'account_suspended', 'access_revoked', 'owner_role_required', 'ask_right_removed']);

/** The line a card says where it stands, by the server's state; null while it waits for Apply. */
export function cardLine(card) {
  switch (card.state) {
    case 'pressed':
    case 'applying': return ASK_PRESS.applying;
    case 'applied': return ASK_PRESS.applied.replace('{change}', changeOf(card.tool));
    case 'expired': return ASK_PRESS.expired;
    case 'cancelled': return ASK_PRESS.stopped;
    case 'unknown': return ASK_PRESS.unknown.replace('{place}', own(ASK_PRESS.place, card.tool) ?? ASK_PRESS.place.anyChange);
    case 'refused':
      if (NO_SEAT.has(card.result_code)) return ASK_PRESS.noSeat;
      return card.result_code === 'press_stale' ? ASK_PRESS.stale : ASK_PRESS.refused;
    default: return null;
  }
}

/** Notes after which Apply may be pressed again (nothing reached the card). */
export const PRESS_AGAIN = new Set(['notSent', 'busy']);

/** What a press the route did not take says (an ASK_PRESS key); null when it was taken (201) or was taken before (200). */
export function pressNote(status, error) {
  if (status === 200 || status === 201) return null;
  if (status === 0) return 'notSent';
  if (status === 429) return 'busy';
  if (status === 503) return error === 'press_off' ? 'pressOff' : 'askOff';
  if (status === 403 && error !== 'cross_site') return 'noSeat';
  if (status === 404 || status === 410) return 'expired';
  return 'refused';
}

/** Q114 (b): the pane closed. Best effort: it outlives the page (keepalive) and carries JSON, as M5 asks. */
export const closeConversation = (call, conversationId) =>
  call('/connect/ask/close', { method: 'POST', body: { conversation_id: conversationId }, keepalive: true });

/**
 * The pane's Apply. One press per card while it is out (a double click sends one); once taken the card says Applying…
 * until its own read moves it, and its apply turn joins the conversation through `onTurn(applyTurnId, question)`,
 * read like any question (so Stop works on it as on any).
 */
export function useAskPress({ call, turns, onTurn }) {
  const [notes, setNotes] = React.useState(/** @type {Record<string, string | null>} */ ({}));
  const out = React.useRef(new Set());
  const apply = async (card) => {
    if (out.current.has(card.id)) return;
    out.current.add(card.id);
    setNotes((n) => ({ ...n, [card.id]: 'pressing' }));
    const res = await call('/connect/ask/press', { method: 'POST', body: { card_id: card.id, args_digest: card.args_digest } });
    out.current.delete(card.id);
    const note = pressNote(res.status, res.body?.error);
    setNotes((n) => ({ ...n, [card.id]: note ?? 'pressing' }));
    const turnId = res.body?.apply_turn_id;
    if (!note && typeof turnId === 'string' && !turns.some((t) => t.turnId === turnId)) {
      onTurn(turnId, ASK_PRESS.applyQuestion.replace('{change}', changeOf(card.tool)));
    }
  };
  return { notes, apply };
}

/**
 * Q114 (b): the pane closing closes its conversation, so none of its cards can be pressed after: every close (Close,
 * Escape, Back, the Ask button, Open full view) but a step aside to a room's form (5a), and pagehide (a reload too:
 * accepted, the safe direction). Only a conversation that showed a card: one without stays as today. Returns
 * `stepAside`, called just before a close that is not one.
 */
export function useCloseChat({ call, open, conversationId, carded, forget }) {
  const aside = React.useRef(false);
  const was = React.useRef(open);
  React.useEffect(() => {
    const closing = was.current && !open;
    was.current = open;
    if (!closing) return;
    if (aside.current) { aside.current = false; return; }
    if (conversationId && carded) { void closeConversation(call, conversationId); forget(); }
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    if (!conversationId || !carded) return undefined;
    const bye = () => { void closeConversation(call, conversationId); };
    window.addEventListener('pagehide', bye);
    return () => window.removeEventListener('pagehide', bye);
  }, [call, conversationId, carded]);
  return () => { aside.current = true; };
}
