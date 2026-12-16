// The Funnels page's reads and writes, over the connect service on :8788.
//
// apps/web/server.mjs cannot take these: it is read-only by construction — its
// dispatcher never looks at req.method and it has no auth at all. So saving a
// funnel goes to the connect service behind the same (user, workspace) -> role
// check as every other write, carried by the `__Host-cvl_account` cookie the browser
// already sends.
//
// The funnel COMPUTATION still comes from /funnel on the read server: the steps
// are stored here, the arithmetic is done there, and neither knows about the
// other. Storing a funnel changes nothing about how it is measured.

import { authedCall, outcomeOf } from './boardApi';

export { outcomeOf };

/** What the owner is told, per outcome. Never a status code, and never their
 *  fault when it was ours. */
export const FUNNEL_FAILURE_TEXT = {
  // THIS USED TO PRINT A SHELL COMMAND — "Start it with npm start -w
  // @convertlyft/connect-server". An owner cannot run it, does not have the
  // machine it runs on, and should never be shown the name of one of our
  // workspaces. The sentence says the same two true things instead: nothing was
  // lost, and it recovers on its own.
  // apps/web/tests/no-shell-instructions.test.ts holds the rule.
  service_down:
    'We could not reach the part of Convertlyft that saves funnels, so nothing was loaded ' +
    'or saved. Nothing was lost — try again in a moment.',
  unauthorized: 'This browser is not authorised for the local service, so nothing was saved.',
  not_found: 'That funnel is no longer here, so there was nothing to change.',
  error: 'We could not save that. Nothing was changed.',
};

/**
 * The sentence to show for a failed call. The server's own reason always wins:
 * it knows which of the owner's inputs it refused and why, and a stock sentence
 * would replace a specific, actionable answer with a vague one.
 */
export function funnelFailureLine(outcome, body) {
  const reason = typeof body?.reason === 'string' && body.reason.trim() ? body.reason.trim() : null;
  return reason ?? FUNNEL_FAILURE_TEXT[outcome] ?? FUNNEL_FAILURE_TEXT.error;
}

export function listFunnelsCall(ws, deps = {}) {
  return authedCall(`/connect/funnels?ws=${encodeURIComponent(ws)}`, {}, deps);
}

export function suggestFunnelsCall(ws, deps = {}) {
  return authedCall(`/connect/funnels/suggest?ws=${encodeURIComponent(ws)}`, {}, deps);
}

/** create · rename · steps · delete · accept — one POST, one action. */
export function funnelActionCall(ws, action, payload = {}, deps = {}) {
  return authedCall('/connect/funnels', { method: 'POST', body: { ws, action, ...payload } }, deps);
}
