/**
 * WHAT THE SITE'S OWN EVENTS MEAN, IN THE ANALYTICS ROOM (Page types epic, slice PT26).
 *
 *   GET  /connect/events/meanings  ?ws                 every custom event key the site sends, with its meaning,
 *                                                      status and why line (any member: the room shows them)
 *   POST /connect/events/meaning   {ws, key, meaning}  the one-click correction: Confirmed, set by you or a
 *                                                      teammate; meaning null puts the key back to the
 *                                                      estimate (the toast's Undo). The `tasks` right.
 *
 * The store half is packages/db/src/event-meaning-store.ts. Every path is two segments under /connect
 * (staging/api/connect/[provider]/[action].mjs matches exactly two); OWNED is checked before a body is read.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { RequireRole } from './authz.ts';
import { asDbDriver } from './ask-tools.ts';
import { MEANING_WINDOW_DAYS, listMeanings, readScan, setMeaning } from '../../../packages/db/src/event-meaning-store.ts';
import { EVENT_MEANINGS, MAX_KEY_STORED, type EventMeaning } from '../../../packages/db/src/event-meaning.ts';

export interface EventMeaningRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
}

const LIST = '/connect/events/meanings';
const SET = '/connect/events/meaning';
const OWNED: ReadonlySet<string> = new Set([`GET ${LIST}`, `POST ${SET}`]);

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleEventMeaningRoute(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: EventMeaningRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  if (!OWNED.has(`${method} ${url.pathname}`)) return false;
  const body = method === 'POST' ? await deps.readJson(req) : null;
  const ws = deps.workspaceFrom(url, body);
  if (!ws) { json(res, 400, { error: 'workspace is required' }); return true; }
  const authz = await deps.requireRole(req, ws, method === 'GET' ? 'member' : 'tasks');
  if (!authz.ok) { json(res, authz.status, { error: authz.error }); return true; }
  const db = asDbDriver(deps.store);

  if (method === 'GET') {
    // The card's own window, stated: when the events were last read, over how many days, and the site's
    // own visits and pages over that window (the denominators beside each event's counts).
    const scan = await readScan(db, ws);
    json(res, 200, {
      windowDays: scan?.windowDays ?? MEANING_WINDOW_DAYS,
      readAt: scan?.readAt ?? null,
      windowFrom: scan?.windowFrom ?? null,
      windowTo: scan?.windowTo ?? null,
      siteVisits: scan?.siteVisits ?? null,
      sitePages: scan?.sitePages ?? null,
      events: await listMeanings(db, ws),
    });
    return true;
  }

  const key = typeof body?.key === 'string' ? body.key : '';
  const meaning = body?.meaning === null ? null : (EVENT_MEANINGS as readonly string[]).includes(body?.meaning as string) ? (body!.meaning as EventMeaning) : undefined;
  if (key === '' || key.length > MAX_KEY_STORED || meaning === undefined) { json(res, 400, { error: 'an event and one of the four meanings are required' }); return true; }
  const actor = { kind: authz.role === 'owner' ? 'you' as const : 'teammate' as const, userId: authz.account.userId };
  const result = await setMeaning(db, ws, { keys: [key], meaning, actor });
  if (result.missing.length > 0) { json(res, 404, { error: 'Your site has not sent that event lately. Reload and look again.' }); return true; }
  json(res, 200, { changed: result.changed, was: result.was });
  return true;
}
