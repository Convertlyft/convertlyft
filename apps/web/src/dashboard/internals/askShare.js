import * as React from 'react';
import { sendFeedback, shareTurn } from './askApi';

// SHARING ONE ANSWER, AND THE THUMB ON IT — split out of `askRuntime.js` at
// the repo's 500-line ceiling, along the seam that was already there: none of
// this is about RUNNING a turn, it is about what can be done to one that has
// already finished. Everything here goes through `patchTurn`, so the caller
// keeps owning the transcript.

/**
 * R2-1,2 (CVL-664): a press shows at once, and a repeat is ignored: the value already shown, or any press on a turn
 * whose last press is still in flight. 1 Helpful · -1 Not helpful · 0 takes it back.
 */
export function sendsFeedback(current, value, inFlight) {
  return !inFlight && (current ?? 0) !== value;
}

/**
 * CVL-664: ONE press, for the full view's answers and the pane's alike: shown at once (`apply`), sent, and on any answer
 * but 200 the value that was shown before put back. A repeat, or a press while this turn's last is in flight, does
 * nothing (sendsFeedback). `pending` is the caller's Set of turns with a press in flight; `send` is for a test.
 * @param {{ ws: string, turnId: string, value: 1 | -1 | 0, before: 1 | -1 | null, pending: Set<string>,
 *           apply: (value: 1 | -1 | null) => void, send?: typeof sendFeedback }} press
 */
export async function pressFeedback({ ws, turnId, value, before, pending, apply, send = sendFeedback }) {
  if (!sendsFeedback(before, value, pending.has(turnId))) return;
  pending.add(turnId);
  apply(value === 0 ? null : value);
  try {
    const res = await send(ws, turnId, value);
    if (res.status !== 200) apply(before);
  } finally {
    pending.delete(turnId);
  }
}

/**
 * @param {{ ws: string, patchTurn: (id: string, change: object) => void,
 *           turnsRef: { current: Array<{ id: string, status: string }> } }} deps
 */
export default function useAskShare({ ws, patchTurn, turnsRef }) {
  /**
   * THE SHARE LINK. Minted server-side for one finished turn; the dialog
   * shows the URL. Revoking makes the link answer 404 from then on.
   */
  const share = React.useCallback(
    async (turnId) => {
      const res = await shareTurn(ws, turnId, 'create');
      if (res.status !== 200 || !res.body?.url) {
        return { ok: false, status: res.status, error: res.body?.error ?? null };
      }
      patchTurn(turnId, { shareToken: res.body.token ?? null });
      return { ok: true, url: res.body.url, token: res.body.token ?? null };
    },
    [patchTurn, ws],
  );

  const revokeShare = React.useCallback(
    async (turnId) => {
      const res = await shareTurn(ws, turnId, 'revoke');
      if (res.status === 200) patchTurn(turnId, { shareToken: null });
      return res.status === 200;
    },
    [patchTurn, ws],
  );

  /**
   * WHICH TURN A "share this answer" card points at: the turn it sits on once
   * that turn has finished, else the nearest earlier turn that did. A turn
   * still being written, or one that was refused, has nothing to share.
   */
  const resolveShareTarget = React.useCallback((turnId) => {
    const all = turnsRef.current;
    const at = all.findIndex((t) => t.id === turnId);
    const shareable = (t) => t && (t.status === 'ready' || t.status === 'truncated');
    for (let i = at === -1 ? all.length - 1 : at; i >= 0; i -= 1) {
      if (shareable(all[i])) return all[i].id;
    }
    return null;
  }, []);

  /** Helpful / Not helpful, the member's own (CVL-664). 1 · -1 · 0 takes it back. A refused press puts back what was shown. */
  const pending = React.useRef(new Set());
  const feedback = React.useCallback(
    async (turnId, value) => {
      const before = turnsRef.current.find((t) => t.id === turnId)?.feedback ?? null;
      await pressFeedback({ ws, turnId, value, before, pending: pending.current, apply: (shown) => patchTurn(turnId, { feedback: shown }) });
    },
    [patchTurn, ws, turnsRef],
  );

  return { share, revokeShare, resolveShareTarget, feedback };
}
