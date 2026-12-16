// CVL-661 Ask S10 (epic CVL-636) — THE PANE'S OWN RULES, decided without a DOM.
//
// The pane is the conversation reachable from every page (G12): a top-bar button on computers, one chip above the
// bottom bar on phones. It slides over the right side at a fixed width and the page under it never resizes (G17);
// below 768 px it is full height. It knows which page it is on (G21) and it never retargets a running answer when the
// page changes: the header keeps the page and dates the question was asked on (the ticket).
import * as React from 'react';
import { ASK_PANE, ASK_PRESS } from '../../../../../packages/db/src/owner-words';
import { cardLine, cardRows } from './askPress';
import { placeOf } from './places';

/** screens.html `.pane2 { width: 400px }`: the fixed width over the right side (G17). */
export const PANE_WIDTH = 400;
/** G17 / the ticket: below this width the pane is full height (a modal dialog), at it and above a slide-over. */
export const PHONE_BELOW = 768;

/**
 * Where the slide-over starts, under the shell's top bar (screens.html `.pane2 { top: 52px }` on the drawn shell):
 * below md (900) the fixed phone bar at the top of the screen, from md up the top bar with Search and Ask. Measured on
 * the real shell (the browser checks, tests/e2e/ask-pane.spec.mjs, assert the pane meets the bar's bottom edge).
 */
export const PANE_TOP = { belowMd: 69, md: 64 };

/** Room the phone chip needs above the bottom bar, in theme spacing (8 px): the bar (64), a gap, the chip (44), a gap.
 *  The page's own bottom padding grows to it, so the chip never covers the last row (the ticket). */
export const CHIP_ROOM = 16;

/** @param {number} width @returns {'phone' | 'computer'} */
export const paneMode = (width) => (width < PHONE_BELOW ? 'phone' : 'computer');

/**
 * Whether the pane shows here. Every page, Home included (G12 reverses D11's "yields on Home"); never on the full Ask
 * view, which is the conversation at full width (G19). Unknown page: no pane, so it never flashes onto one.
 */
export function paneVisible(page) {
  return typeof page === 'string' && page !== '' && page !== 'ask';
}

/** The header's title (G18): the newest question, or "New conversation" before one is asked. */
export function paneTitle(turns) {
  const q = Array.isArray(turns) && turns.length ? String(turns[turns.length - 1]?.question ?? '').trim() : '';
  return q || ASK_PANE.newConversation;
}

/**
 * D2 / G21 — THE "LOOKING AT" CHIP IS A PROMISE. It shows only for a page the SERVER says it can read
 * (`mapped_pages`, from ask-page-map.ts). Before that list has loaded the browser does not know, and guessing would
 * show the chip for a frame on every page.
 */
export function paneChip(page, mappedPages, label) {
  if (!Array.isArray(mappedPages) || typeof page !== 'string') return null;
  return mappedPages.includes(page) ? (label ?? page) : null;
}

/** The places that are help only (G21: AI apps and Settings, with their tabs). */
const HELP_PLACES = ['settings', 'connected-apps'];

/**
 * What Ask has on this page (G21): 'mapped' (the server reads it first, the chip shows), 'help' (AI apps and
 * Settings: help only), 'floor' (Home, Traffic and the rest: the headline numbers only), or null before the server
 * list is known.
 */
export function pageKind(page, mappedPages) {
  if (!Array.isArray(mappedPages) || typeof page !== 'string') return null;
  if (mappedPages.includes(page)) return 'mapped';
  return HELP_PLACES.includes(placeOf(page)?.place) ? 'help' : 'floor';
}

/**
 * CVL-661 follow-up: the answer as the pane shows it. The model ends an answer with a RELATED: list (and a NOTES: slot,
 * connect-server lib/ask-related.ts), follow-ups the pane has no place for yet (S11): the tail from the first line that
 * starts with one of them is dropped, never shown as text. A marker inside a sentence stays.
 */
export function answerShown(text) {
  return String(text ?? '').replace(/\n[ \t]*(?:RELATED|NOTES):[\s\S]*$/, '').trimEnd();
}

/** **bold** from balanced pairs only (an odd count, or an empty pair, leaves the whole text literal). No markup is
 *  parsed: the pane builds <strong> from these parts as React elements. */
export function boldParts(text) {
  const parts = String(text ?? '').split('**');
  if (parts.length === 1 || parts.length % 2 === 0 || parts.some((p, i) => i % 2 === 1 && p === '')) return [{ text: String(text ?? ''), strong: false }];
  return parts.map((p, i) => ({ text: p, strong: i % 2 === 1 })).filter((p) => p.text !== '');
}

/**
 * S12: what the pane's live log says next. Each trail line once, then a done turn's answer once, as the pane shows it
 * (no tail, no ** marks), and each press card's state once. A reopened conversation's past turns have no run, so they
 * are not read out again. `said` holds what was said already, and is added to.
 */
export function newlySaid(turns, runs, said) {
  const add = [];
  const once = (k, text) => { if (text && !said.has(k)) { said.add(k); add.push(text); } };
  for (const t of turns) {
    const r = runs[t.clientTurnId];
    for (const s of r?.steps ?? []) once(`${t.clientTurnId}:${s.step_no}`, s.visible?.label);
    // CVL-770 S24: an apply turn's answer is its card's last line, said by the card below, not twice.
    const applies = (r?.cards ?? []).some((c) => c.apply_turn_id && c.apply_turn_id === r.turnId);
    if (r?.status === 'done' && !applies) once(`${t.clientTurnId}:answer`, boldParts(answerShown(r.answer)).map((p) => p.text).join(''));
    // CVL-770 (#2203): the × is aria-hidden; the log says the line that a failed answer shows.
    if (r?.status === 'failed') once(`${t.clientTurnId}:failed`, ASK_PANE.didNotFinish);
    // A card once when it shows, then each new line it says once (it is on two turns' reads: keyed by card and line).
    for (const c of r?.cards ?? []) {
      const line = c.state === 'proposed' ? ASK_PRESS.cardHead : cardLine(c);
      if (cardRows(c) !== null) once(`card:${c.id}:${line}`, line);
    }
  }
  return add;
}

/** Fills `{name}` slots in an owner-words template. */
export function fill(template, values) {
  return String(template).replace(/\{(\w+)\}/g, (_, k) => String(values?.[k] ?? ''));
}

/** The pane's first lines: what Ask reads here, or what it can help with where it cannot read (G21). */
export function introFor(kind, label) {
  if (kind === 'mapped') return { head: fill(ASK_PANE.mappedHead, { page: label }), line: ASK_PANE.mappedLine };
  // CVL-770 (UX review 3 Nov A3): where Ask reads the headline numbers only, the limitation is not the first line; it
  // sits under the input box (footerFor).
  if (kind === 'floor') return { head: ASK_PANE.floorHead, line: null };
  if (kind === 'help') return { head: ASK_PANE.helpHead, line: ASK_PANE.helpLine };
  return null;
}

/** The line under the input box: what Ask can't read, on a headline-numbers page; the usual line elsewhere, and on
 *  Home, which is the numbers (review of #2203). */
export const footerFor = (kind, page) => (kind === 'floor' && page !== 'home' ? ASK_PANE.floorLine : ASK_PANE.footer);

/** CVL-770 (#2203): the question to put back in the box: the newest one asked here, once its answer didn't arrive
 *  (`done` holds the ones put back already). An older question failing late never lands under a newer one. */
export function refillFor(turns, runs, done) {
  const t = Array.isArray(turns) && turns.length ? turns[turns.length - 1] : null;
  return t && !t.past && runs?.[t.clientTurnId]?.status === 'failed' && !done.has(t.clientTurnId) ? t : null;
}

/** The pane's side of refillFor (split out of AskPane.jsx at its 500-line ceiling): once per question, as didNotStart
 *  does, and never over what was typed since. */
export function useRefill(turns, runs, setDraft) {
  const refilled = React.useRef(new Set());
  React.useEffect(() => {
    const t = refillFor(turns, runs, refilled.current);
    if (!t) return;
    refilled.current.add(t.clientTurnId);
    setDraft((d) => (d.trim() ? d : t.question));
  }, [turns, runs]); // eslint-disable-line react-hooks/exhaustive-deps
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const short = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
};

/** The dashboard's range as the owner reads it: "Oct 1 – Oct 30", one day alone. */
export function datesLabel(range) {
  if (!range || !DAY.test(range.from ?? '') || !DAY.test(range.to ?? '')) return null;
  return range.from === range.to ? short(range.to) : `${short(range.from)} – ${short(range.to)}`;
}

/**
 * The page and dates a question is asked on, frozen with the question. Moving to another page while it runs never
 * changes it (the ticket: "the header keeps the page and dates the question was asked on").
 * @param {{ ws?: string | null, page: string, label: string, mappedPages: string[] | null | undefined,
 *   range: { from?: string | null, to?: string | null } | null, dateScoped: boolean }} at
 */
export function askedOnFor({ ws = null, page, label, mappedPages, range, dateScoped }) {
  return { ws, page, label, mapped: paneChip(page, mappedPages, label) !== null, dates: dateScoped ? datesLabel(range) : null };
}

/** The line under the header: the chip (a mapped page only) and the dates; an unmapped page by name, never as a chip. */
export function contextLine(askedOn) {
  if (!askedOn) return { chip: null, text: null };
  if (askedOn.mapped) return { chip: fill(ASK_PANE.lookingAt, { page: askedOn.label }), text: askedOn.dates };
  return { chip: null, text: [askedOn.label, askedOn.dates].filter(Boolean).join(' · ') || null };
}

/** The input box names the page now shown; a follow-up on the page the conversation is on says so. */
export function placeholderFor({ page, label, turns }) {
  const newest = Array.isArray(turns) && turns.length ? turns[turns.length - 1] : null;
  if (newest && newest.askedOn?.page === page) return ASK_PANE.askFollowUp;
  return fill(ASK_PANE.askAbout, { page: label });
}

/** Where the pane keeps itself across a reload (a deploy reloads the tab: shell/stale-chunk.js). One tab only. */
export const PANE_KEY = 'cvl-ask-pane';

const isTurn = (t) => t && typeof t.question === 'string' && typeof t.clientTurnId === 'string'
  && (t.turnId === null || typeof t.turnId === 'string') && t.askedOn && typeof t.askedOn.page === 'string';
// S14 (CVL-667): a question reopened from Past conversations keeps its answer as written and when it was asked.
const keep = (t) => ({
  clientTurnId: t.clientTurnId, turnId: t.turnId, question: t.question, askedOn: t.askedOn,
  ...(t.past === true ? { past: true, answer: typeof t.answer === 'string' ? t.answer : null, askedAt: typeof t.askedAt === 'string' ? t.askedAt : null } : {}),
});
const CONVERSATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** S14: the conversation the pane is carrying on, when there is one. */
const withConversation = (id) => (typeof id === 'string' && CONVERSATION_RE.test(id) ? { conversationId: id } : {});

/**
 * R2-9 — THE PANE AND ITS CONVERSATION SURVIVE A DEPLOY. Whether it was open and which questions it holds (their turn
 * ids) are kept; the steps are not: they are read again from the server, so the trail only grows (R3-1). Anything
 * that does not read as that shape reads as closed and empty.
 */
export function readPaneState(store) {
  const none = { open: false, turns: [] };
  try {
    const v = JSON.parse(store.getItem(PANE_KEY) ?? 'null');
    if (!v || typeof v.open !== 'boolean' || !Array.isArray(v.turns) || !v.turns.every(isTurn)) return none;
    return { open: v.open, turns: v.turns.map(keep), ...withConversation(v.conversationId) };
  } catch {
    return none;
  }
}

/**
 * @param {{ setItem: (key: string, value: string) => void }} store
 * @param {{ open: boolean, turns: Array<any>, conversationId?: string | null }} state
 */
export function writePaneState(store, { open, turns, conversationId = null }) {
  try {
    store.setItem(PANE_KEY, JSON.stringify({ open: Boolean(open), turns: (turns ?? []).filter(isTurn).map(keep), ...withConversation(conversationId) }));
  } catch {
    // Storage refused (a private window): the pane works, it just will not come back after a reload.
  }
}
