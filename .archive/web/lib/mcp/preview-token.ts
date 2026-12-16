import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Backlog #89 — `cvl_change_apply` runs only with a `preview_token` from a
 * `cvl_change_preview` of the same change, for the same workspace, inside
 * half an hour. "Preview first" was advice the door did not check; now it is
 * the call's shape.
 *
 * Stateless and signed, the same pattern as `window-handle.ts`: one secret
 * (CONVERTLYFT_SESSION_SECRET) and a domain label of its own, so no other
 * scheme's token can pass this check. The token binds what the apply will
 * write — the note and the `marked_at` the caller gave — so a preview of one
 * change cannot be spent on another.
 */

const GLOBAL_KEY = '__convertlyftPreviewTokenSecret__';
const g = globalThis as Record<string, unknown>;

function secret(): string {
  const fromEnv = process.env.CONVERTLYFT_SESSION_SECRET;
  if (fromEnv && fromEnv.length > 0) return fromEnv;
  if (!g[GLOBAL_KEY]) g[GLOBAL_KEY] = randomBytes(32).toString('hex');
  return g[GLOBAL_KEY] as string;
}

const DOMAIN = 'cvl.change-preview.v1|';
export const PREVIEW_TOKEN_TTL_SECONDS = 1800;

/** What the token is about: the workspace and the two arguments the apply writes. */
function subject(workspaceId: string, args: Record<string, unknown>): string {
  const note = typeof args.note === 'string' ? args.note.trim() : '';
  const markedAt = typeof args.marked_at === 'string' ? args.marked_at.trim() : '';
  return JSON.stringify([workspaceId, note, markedAt]);
}

const sign = (expires: number, about: string) =>
  createHmac('sha256', secret()).update(`${DOMAIN}${expires}|${about}`).digest('base64url');

export function issuePreviewToken(workspaceId: string, args: Record<string, unknown>, now: Date = new Date()): { preview_token: string; preview_expires_at: string } {
  const expires = Math.floor(now.getTime() / 1000) + PREVIEW_TOKEN_TTL_SECONDS;
  return {
    preview_token: `${expires}.${sign(expires, subject(workspaceId, args))}`,
    preview_expires_at: new Date(expires * 1000).toISOString(),
  };
}

export type PreviewCheck = { ok: true } | { ok: false; code: string; reason: string };

export function checkPreviewToken(workspaceId: string, args: Record<string, unknown>, now: Date = new Date()): PreviewCheck {
  const token = typeof args.preview_token === 'string' ? args.preview_token.trim() : '';
  if (token === '') {
    return { ok: false, code: 'preview_token_required', reason: 'preview_token is required — call cvl_change_preview with the same note and marked_at, show the person what it would write, and pass the preview_token it returns.' };
  }
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match) return { ok: false, code: 'preview_token_invalid', reason: 'preview_token is not one cvl_change_preview issued. Preview the change again.' };
  const expires = Number(match[1]);
  const given = Buffer.from(match[2]!);
  const expected = Buffer.from(sign(expires, subject(workspaceId, args)));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) {
    return { ok: false, code: 'preview_token_mismatch', reason: 'preview_token was issued for a different change (the note or marked_at differ) or another workspace. Preview this exact change, then apply it.' };
  }
  if (expires * 1000 < now.getTime()) {
    return { ok: false, code: 'preview_token_expired', reason: `preview_token has expired (it lasts ${PREVIEW_TOKEN_TTL_SECONDS / 60} minutes). Preview the change again.` };
  }
  return { ok: true };
}
