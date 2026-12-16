/**
 * Home's "Edit tiles" (touch-ups #1, migration 0273): which three metrics a
 * person put in Home's tiles.
 *
 *   GET  /connect/home-tiles?ws=   { tiles: string[3] | null }   null = never chose
 *   POST /connect/home-tiles       { ws, tiles }                 -> { tiles }
 *
 * THE CALLER'S OWN ROW, AND ONLY THAT — the same bargain as digest-pref-routes.ts:
 * the user id is the verified account's, never anything the request carries, so
 * no input can name somebody else. That is why the write is at `member`.
 *
 * The route checks the SHAPE (three different short names) and not the names:
 * the metric list belongs to Home (homeMetrics.js), and a key Home no longer
 * knows falls back to the default three on screen.
 */

import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';

export interface HomeTileRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  /** 401 unauthenticated · 403 non-member. */
  requireRole: RequireRole;
}

const KEY = /^[A-Za-z][A-Za-z0-9]{0,31}$/;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

function validTiles(v: unknown): v is string[] {
  // CVL-388 S10 (0385): four slots; three still saves for a page open on the old code.
  return Array.isArray(v) && (v.length === 3 || v.length === 4) && v.every((k) => typeof k === 'string' && KEY.test(k)) && new Set(v).size === v.length;
}

async function read(store: PgDriver, ws: string, userId: string): Promise<string[] | null> {
  const rows = await store.query<{ tiles: string[] }>(
    `select tiles from home_tile_prefs where workspace_id = $1 and user_id = $2`,
    [ws, userId],
  );
  return rows[0]?.tiles ?? null;
}

export async function handleHomeTileRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: HomeTileRouteDeps,
): Promise<boolean> {
  if (url.pathname !== '/connect/home-tiles') return false;
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') return false;

  const body = method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) {
    json(res, 400, { error: 'bad_workspace' });
    return true;
  }
  const authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) {
    json(res, authz.status, { error: authz.error });
    return true;
  }
  const userId = authz.account.userId;

  if (method === 'POST') {
    const tiles = body?.tiles;
    if (!validTiles(tiles)) {
      json(res, 400, { error: 'bad_tiles' });
      return true;
    }
    await deps.store.exec(
      `insert into home_tile_prefs (workspace_id, user_id, tiles)
       values ($1, $2, $3::text[])
       on conflict (workspace_id, user_id) do update set tiles = excluded.tiles, updated_at = now()`,
      [ws, userId, tiles],
    );
  }
  json(res, 200, { tiles: await read(deps.store, ws, userId) });
  return true;
}
