// "CONNECT YOUR AI" — the first-run step after the tag (front-end epic slice 6,
// app half). Pure: no fetch, no JSX, pinned by apps/web/tests/connect-ai-step.test.ts.
//
// The card's address and link are this site's own (connect-your-ai.js pinnedUrl,
// claudeAddLink) since 2026-11-12; the bare address and the coding tools' links
// stay on /developers and in the AI apps room.
//
// DONE IS READ, NEVER ASSUMED. The step is done only when GET /api/tokens lists
// a live connected-app token — the one an AI app is given when the owner
// presses Allow (connected-apps.js). A read that failed or was refused is
// unknown, and says nothing either way.

import { CONNECTED_APP_SUFFIX } from './connected-apps';

/**
 * Is an AI app connected to this workspace? From a connectCall(`/api/tokens?ws=`) answer.
 * @param {{ status: number, body: any } | null} res
 * @param {number} [now]
 * @returns {boolean | null} null when the read did not answer with a token list
 */
export function aiConnected(res, now = Date.now()) {
  if (!res || res.status !== 200 || !Array.isArray(res.body?.tokens)) return null;
  return res.body.tokens.some(
    (t) =>
      !t.revoked_at &&
      String(t.name ?? '').endsWith(CONNECTED_APP_SUFFIX) &&
      !(t.expires_at && Date.parse(t.expires_at) <= now),
  );
}

// "Not now" — a per-browser convenience, never progress.
const dismissKey = (ws) => `cvl-connect-ai-dismissed:${ws}`;

/** @param {string} ws @param {Pick<Storage, 'getItem'> | null | undefined} storage */
export function readAiStepDismissed(ws, storage) {
  try {
    return storage?.getItem(dismissKey(ws)) === '1';
  } catch {
    return false;
  }
}

/** @param {string} ws @param {Pick<Storage, 'setItem'> | null | undefined} storage */
export function rememberAiStepDismissed(ws, storage) {
  try {
    storage?.setItem(dismissKey(ws), '1');
  } catch {
    // A browser that refuses storage just sees the step again next time.
  }
}
