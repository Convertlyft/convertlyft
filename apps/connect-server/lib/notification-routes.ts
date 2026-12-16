/**
 * #7 — THE BELL AND "WHAT TO SEND WHERE" (app touch-ups 2026-10-11; migration 0272).
 *
 *   GET  /connect/notifications?filter=all|unread|failed&before=&limit=   { items, next, unread }
 *   POST /connect/notifications { action: read|unread|dismiss|read_all, ids? }   { unread }
 *   GET  /connect/notifications/prefs?ws=                                   { prefs }
 *   POST /connect/notifications/prefs { ws, event, channel, enabled }       { prefs }
 *
 * THE CALLER'S OWN, AND ONLY THAT. The person is the verified account; no input names a user. The
 * bell spans every site the person is still on (`memberWorkspaces`), and every item names its site.
 * Prefs are the caller's own row for one site, so a member may change them — the same reasoning as
 * /connect/digests/me — and in-app cannot be switched off (the table refuses it; so does this).
 *
 * Email and Telegram leave through the site's Destinations (notify-deliver.ts); which of those places
 * exist is the Destinations read's to say, so the card reads that, not this.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { MemberWorkspaces, RequireRole } from './authz.ts';
import {
  NOTIFY_CHANNELS,
  NOTIFY_EVENTS,
  listNotifications,
  markAllRead,
  readPrefs,
  setNotificationStatus,
  setPref,
  unreadCount,
  type NotifyChannel,
  type NotifyEvent,
  type NotifyFilter,
} from '../../../packages/db/src/notifications.ts';

export interface NotificationRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  memberWorkspaces: MemberWorkspaces;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILTERS: readonly NotifyFilter[] = ['all', 'unread', 'failed'];
const STATUS_OF = { read: 'read', unread: 'unread', dismiss: 'dismissed' } as const;
const MAX_IDS = 200;

function json(res: http.ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
  return true;
}

async function bell(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: NotificationRouteDeps): Promise<true> {
  const who = await deps.memberWorkspaces(req);
  if (!who.ok) return json(res, who.status, { error: who.error });
  const userId = who.account.userId;
  const ids = who.workspaceIds;

  if (req.method === 'GET') {
    const raw = url.searchParams.get('filter') ?? 'all';
    const filter = (FILTERS as readonly string[]).includes(raw) ? (raw as NotifyFilter) : 'all';
    const page = await listNotifications(deps.store, {
      recipientId: userId, workspaceIds: ids, filter,
      limit: Number(url.searchParams.get('limit') ?? 20), before: url.searchParams.get('before'),
    });
    return json(res, 200, { ...page, unread: await unreadCount(deps.store, userId, ids) });
  }

  const body = await deps.readJson(req);
  const action = String(body?.action ?? '');
  if (action === 'read_all') {
    await markAllRead(deps.store, userId, ids);
  } else if (action in STATUS_OF) {
    const list = Array.isArray(body?.ids) ? body.ids : [];
    if (list.length === 0 || list.length > MAX_IDS || !list.every((id) => typeof id === 'string' && UUID_RE.test(id))) {
      return json(res, 400, { error: 'bad_ids' });
    }
    // Scoped to `ids` as read_all is: a POST's list leaves out a suspended site (memberWorkspaces).
    await setNotificationStatus(deps.store, userId, list as string[], STATUS_OF[action as keyof typeof STATUS_OF], ids);
  } else {
    return json(res, 400, { error: 'bad_action' });
  }
  return json(res, 200, { unread: await unreadCount(deps.store, userId, ids) });
}

async function prefs(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: NotificationRouteDeps): Promise<true> {
  const body = req.method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) return json(res, 400, { error: 'bad_workspace' });
  const authz = await deps.requireRole(req, ws, 'member');
  if (!authz.ok) return json(res, authz.status, { error: authz.error });
  const userId = authz.account.userId;

  if (req.method === 'POST') {
    const event = String(body?.event ?? '');
    const channel = String(body?.channel ?? '');
    if (!(NOTIFY_EVENTS as readonly string[]).includes(event)) return json(res, 400, { error: 'bad_event' });
    if (!(NOTIFY_CHANNELS as readonly string[]).includes(channel) || channel === 'in_app') {
      return json(res, 400, { error: 'bad_channel', reason: 'In-app is always on.' });
    }
    if (typeof body?.enabled !== 'boolean') return json(res, 400, { error: 'bad_enabled' });
    await setPref(deps.store, ws, userId, event as NotifyEvent, channel as NotifyChannel, body.enabled);
  }
  return json(res, 200, { prefs: await readPrefs(deps.store, ws, userId) });
}

export async function handleNotificationRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: NotificationRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') return false;
  if (url.pathname === '/connect/notifications') return bell(req, res, url, deps);
  if (url.pathname === '/connect/notifications/prefs') return prefs(req, res, url, deps);
  return false;
}
