/**
 * [removed when published: a note that named a real site or a private business detail]
 * Swaps redesign, app audit 2026-09-30; security review of PR #400).
 *
 *   mintPreview   POST /connect/swaps {action:'preview', id}, behind the
 *                 room's `experiments` gate: a signed link to the swap's own
 *                 page, carrying ?cvl_preview=<token>, for PREVIEW_TTL_SECONDS
 *   readPreview   GET /connect/swaps/preview?token=…&k=…, OPEN (no session,
 *                 CORS *): the tag on the customer's site asks for it
 *
 * THE TOKEN IS TIED TO THE SITE IT RUNS ON. The read answers only when `k` —
 * the asking tag's own `data-workspace-key` (packages/tracker/src/boot.ts) —
 * is the public key of the workspace the token was minted for. Without that,
 * the owner of workspace A could mint a token for their own swap, send
 * https://victim.example/?cvl_preview=<token>, and the victim's tag would
 * rewrite a headline, a link or an image on the victim's domain. A tag from
 * before `k` was sent gets 404 and the page stays as its author wrote it.
 *
 * PREVIEWS ARE FOR SWITCHED-OFF SWAPS ON A SITE THAT IS NOT PAUSED, checked at
 * the mint and again at the read: a swap that is on is already in the file,
 * and a paused site has said "change nothing for anyone".
 *
 * EVERY READ FAILURE IS THE SAME 404 — expired, forged, wrong purpose, wrong
 * site, switched on, paused, or a server with no secret. Telling them apart is
 * an oracle.
 */
import type { PgDriver } from './connections-store.ts';
import { compilePlan, listSwaps } from '../../../packages/db/src/swaps.ts';
import { PREVIEW_TTL_SECONDS, mintPreviewToken, readPreviewToken } from '../../../packages/db/src/swap-preview.ts';

export interface RouteAnswer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

const NO_PREVIEW: RouteAnswer = { status: 404, body: { error: 'no_preview' } };

/** Where a preview link opens: the swap's own page (every page → the homepage),
 *  carrying the token the tag reads (boot.ts `?cvl_preview=`). Null with no address. */
export function previewUrl(
  siteUrl: string | null,
  row: { page_kind: string; page_value: string },
  token: string,
): string | null {
  let url: URL;
  try {
    url = new URL(siteUrl ?? '');
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  const path = row.page_kind === 'any' || !row.page_value ? '/' : row.page_value;
  url.pathname = path.startsWith('/') ? path : `/${path}`;
  url.search = '';
  url.hash = '';
  url.searchParams.set('cvl_preview', token);
  return url.toString();
}

async function workspaceOf(store: PgDriver, ws: string) {
  const rows = await store.query<{ public_key: string; site_url: string | null; paused: boolean }>(
    'SELECT public_key, site_url, swaps_paused_at IS NOT NULL AS paused FROM workspaces WHERE id = $1',
    [ws],
  );
  return rows[0] ?? null;
}

export async function mintPreview(store: PgDriver, ws: string, id: string, secret: string): Promise<RouteAnswer> {
  const row = (await listSwaps(store, ws)).find((r) => r.id === id);
  if (!row) return { status: 404, body: { error: 'not_found' } };
  if (!secret) return { status: 503, body: { error: 'preview_unavailable' } };
  const site = await workspaceOf(store, ws);
  if (site?.paused) return { status: 409, body: { error: 'preview_paused' } };
  if (row.enabled) return { status: 409, body: { error: 'preview_switched_on' } };
  const expires = Math.floor(Date.now() / 1000) + PREVIEW_TTL_SECONDS;
  const token = await mintPreviewToken({ workspaceId: ws, swapId: id, expires }, secret);
  const url = previewUrl(site?.site_url ?? null, row, token);
  if (!url) return { status: 409, body: { error: 'no_site_url' } };
  return { status: 200, body: { url, expires_at: new Date(expires * 1000).toISOString() } };
}

export async function readPreview(store: PgDriver, token: string, key: string, secret: string): Promise<RouteAnswer> {
  const claim = await readPreviewToken(token, secret);
  if (!claim || !key) return NO_PREVIEW;
  const site = await workspaceOf(store, claim.workspaceId);
  if (!site || site.public_key !== key || site.paused) return NO_PREVIEW;
  const row = (await listSwaps(store, claim.workspaceId)).find((r) => r.id === claim.swapId);
  if (!row || row.enabled) return NO_PREVIEW;
  // Compiled through the SAME function the live plan uses, with `enabled`
  // forced true for this one row: a preview that went through a second
  // compiler could show the owner something the real one would refuse.
  // G3: a draft test's arm previews as plain change — the owner is shown that
  // version whichever arm they would fall in, and the test is not running.
  const plan = compilePlan([{ ...row, enabled: true, experiment_id: null, experiment_status: null }], false);
  return { status: 200, body: { v: 1, items: plan.items, watch: plan.watch, refused: plan.refused } };
}
