// CVL-667 Ask S14 (epic CVL-636) — PAST CONVERSATIONS, the pane's side of connect-server's
// lib/ask-conversation-routes.ts. The caller's own conversations only; anything else answers 404 like an unknown id.
//
//   GET    /connect/ask/conversations ?ws=&q=           ->  { conversations: [{ id, title, turns, created_at, updated_at }] }
//   GET    /connect/ask/conversation  ?ws=&id=          ->  { id, title, turns: [{ turn_id, question, answer, status, asked_at }] }
//   POST   /connect/ask/conversation  { ws, id, title } ->  { id, title }
//   DELETE /connect/ask/conversation  ?ws=&id=          ->  { id, deleted: true }
//
// A reopened conversation shows every earlier answer AS WRITTEN and dated, and is never re-asked: carrying on sends
// the conversation's id with the next question (askPaneRunner start), and the server carries a short summary forward.

import { ASK_PANE } from '../../../../../packages/db/src/owner-words';
import { fill } from './askPane';
import { reportZone } from './reportZone';

const q = (ws, more = '') => `?ws=${encodeURIComponent(ws)}${more}`;

/** The list, most recently active first; `search` matches titles and questions. `null` when it could not be read. */
export async function listConversations(call, ws, search = '') {
  const res = await call(`/connect/ask/conversations${q(ws, search.trim() ? `&q=${encodeURIComponent(search.trim())}` : '')}`);
  return res.status === 200 && Array.isArray(res.body?.conversations) ? res.body.conversations : null;
}

/** One conversation with its questions and answers, or `null` (gone, not yours, or not readable now). */
export async function readConversation(call, ws, id) {
  const res = await call(`/connect/ask/conversation${q(ws, `&id=${encodeURIComponent(id)}`)}`);
  return res.status === 200 && Array.isArray(res.body?.turns) ? res.body : null;
}

/** The new title as the server keeps it (clipped like an auto title), or `null`. */
export async function renameConversation(call, ws, id, title) {
  const res = await call('/connect/ask/conversation', { method: 'POST', body: { ws, id, title } });
  return res.status === 200 && typeof res.body?.title === 'string' ? res.body.title : null;
}

/** True once the conversation is deleted (archived: off the list; its answers stay on record). */
export async function deleteConversation(call, ws, id) {
  const res = await call(`/connect/ask/conversation${q(ws, `&id=${encodeURIComponent(id)}`)}`, { method: 'DELETE' });
  return res.status === 200 && res.body?.deleted === true;
}

/**
 * "Asked 3 Nov 2026": the site's own day a question was asked, in its report zone (K3), as every other date on the
 * [removed when published: a note that named a real site or a private business detail]
 * '' for a bad stamp.
 */
export function askedOnLine(iso, zone = reportZone()) {
  const d = typeof iso === 'string' ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '';
  const date = d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: zone });
  return fill(ASK_PANE.askedOn, { date });
}

const STILL_WORKING = ['queued', 'running'];

/**
 * A reopened conversation as the pane's turns. A finished question is `past`: its answer as written (or none), when it
 * was asked, and no runner. One still working keeps its turn id and is read again like any running question.
 */
export function historyTurns(thread, askedOn) {
  return (thread?.turns ?? []).map((t) => {
    const working = STILL_WORKING.includes(t.status);
    return {
      clientTurnId: `past-${t.turn_id}`,
      turnId: t.turn_id,
      question: t.question,
      askedOn,
      ...(working ? {} : { past: true, answer: typeof t.answer === 'string' ? t.answer : null, askedAt: t.asked_at ?? null }),
    };
  });
}
