/**
 * WHAT TO DO, for the dashboard (CVL-388 S9): the to-do list in its tabs, one to-do, and the owner's
 * marks. Same code as the MCP door and REST (packages/db/src/todos-read.ts). A read takes membership;
 * a mark, and adding an owner's own to-do (S9-3), take the `tasks` right, as marking a finding always has. Answers false for any other path.
 */
import type http from 'node:http';
import type { PgDriver } from './connections-store.ts';
import type { Authz, RequireRole } from './authz.ts';
import { MARKS, MarkContended, MarkNotOffered, TABS, addOwnTodo, listTodos, markTodo, todoDetail, type TodoMark, type TodoTab } from '../../../packages/db/src/todos-read.ts';
import { todoCrop, type CropDeps } from './todo-crop.ts';
import { claimRecheck } from '../../../packages/db/src/todos-confirm.ts';
import { listVerdicts } from '../../../packages/db/src/loop/verdicts.ts';
import { isFlagOn } from '../../../packages/db/src/runtime-flags.ts';
import { recheckClaim } from '../../web/todo-recheck.mjs';

export interface TodoRouteDeps {
  store: PgDriver;
  readJson: (req: http.IncomingMessage) => Promise<Record<string, unknown> | null>;
  workspaceFrom: (url: URL, body: Record<string, unknown> | null) => string | null;
  requireRole: RequireRole;
  /** CVL-388: the element crop's photo fetch (the screenshot store); a test hands its own. */
  crop?: CropDeps;
}

/** The crop's photo fetch: the screenshot store (the heatmap tool's own read) unless a test hands one. */
const cropDepsOf = (given?: CropDeps): CropDeps => given ?? {
  photo: async (p) => (await import('../../mcp-server/lib/tools/heatmap.ts')).screenshotBytes(p),
};

function json(res: http.ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
  return true;
}
const refuse = (res: http.ServerResponse, denied: Extract<Authz, { ok: false }>) => json(res, denied.status, { error: denied.error });

export async function handleTodoRoute(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: TodoRouteDeps): Promise<boolean> {
  const { store, readJson, workspaceFrom, requireRole } = deps;
  const path = url.pathname;
  const method = req.method ?? 'GET';
  const db = store;

  if (path === '/connect/todos' && method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' });
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    const id = url.searchParams.get('id');
    if (id) {
      const todo = await todoDetail(db, ws, id);
      return todo ? json(res, 200, { todo }) : json(res, 404, { error: 'not_found' });
    }
    const tab = (url.searchParams.get('tab') ?? 'to_do') as TodoTab;
    if (!TABS.includes(tab)) return json(res, 400, { error: 'bad_tab' });
    const area = url.searchParams.get('area');
    return json(res, 200, await listTodos(db, ws, { tab, area: area && area.length <= 40 ? area : null }));
  }

  // CVL-846 S24: the verdict list (fixes and marked changes), newest first, a page of 50; `after` is the page cursor.
  if (path === '/connect/todos/verdicts' && method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' });
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    const after = url.searchParams.get('after');
    try {
      return json(res, 200, await listVerdicts(db, ws, { after }));
    } catch (e) {
      if (e instanceof Error && e.message === 'bad cursor') return json(res, 400, { error: 'bad_cursor' });
      throw e;
    }
  }

  // CVL-388 (owner "name the fix"; Pane 3's to-do Evidence): a rage or dead-click to-do's element in context, or 204.
  if (path === '/connect/todos/crop' && method === 'GET') {
    const ws = workspaceFrom(url, null);
    if (!ws) return json(res, 400, { error: 'bad_workspace' });
    const authz = await requireRole(req, ws, 'member');
    if (!authz.ok) return refuse(res, authz);
    const id = url.searchParams.get('id') ?? '';
    const crop = await todoCrop(db, ws, id, cropDepsOf(deps.crop));
    if (crop === undefined) return json(res, 404, { error: 'not_found' });
    if (crop === null) {
      res.writeHead(204).end();
      return true;
    }
    // [removed when published: a note that named a real site or a private business detail]
    // the browser keeps the answer five minutes; the picture changes only with a new photo or new clicks.
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=300' });
    res.end(JSON.stringify(crop));
    return true;
  }

  if (path === '/connect/todos/mark' && method === 'POST') {
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' });
    // Before any field is read, so a refusal says nothing about a site the caller is not in.
    const authz = await requireRole(req, ws, 'tasks');
    if (!authz.ok) return refuse(res, authz);
    const mark = body?.mark as TodoMark;
    if (!MARKS.includes(mark)) return json(res, 400, { error: 'bad_mark' });
    const id = typeof body?.id === 'string' ? body.id : '';
    const note = typeof body?.note === 'string' ? body.note.slice(0, 500) : null;
    const snoozeDays = typeof body?.snooze_days === 'number' ? body.snooze_days : undefined;
    let done: Awaited<ReturnType<typeof markTodo>>;
    try {
      done = await markTodo(db, ws, id, mark, { note, snoozeDays });
    } catch (error) {
      // CVL-480 item 4: a mark the to-do does not offer now is refused here as on the MCP door (one rule, the module's).
      if (error instanceof MarkNotOffered) return json(res, 409, { error: 'mark_not_offered', status: error.status, allowed: error.allowed });
      // The to-do changed under every write (review of #1616): not a fault and not "not offered"; the screen says
      // "did not save, try again".
      if (error instanceof MarkContended) return json(res, 503, { error: 'mark_contended' });
      throw error;
    }
    if (!done) return json(res, 404, { error: 'not_found' });
    // CVL-461 S10: "I fixed it" on a crawl to-do re-checks it now (seo_todo_confirm_from_recheck); the claim is kept first.
    // The claim is saved whatever the re-check does: a failure there is logged, never a "did not save".
    const recheck = mark === 'fix_claimed'
      ? await claimRecheck(db as never, ws, id, { recheckClaim, isFlagOn: isFlagOn as never, env: process.env })
        .catch((error) => { console.error('[todos] re-check after the claim failed:', (error as Error)?.message); return null; })
      : null;
    return json(res, 200, recheck ? { ...done, recheck } : done);
  }

  if (path === '/connect/todos/add' && method === 'POST') {
    const body = await readJson(req);
    const ws = workspaceFrom(url, body);
    if (!ws) return json(res, 400, { error: 'bad_workspace' });
    // Before any field is read, as the mark above.
    const authz = await requireRole(req, ws, 'tasks');
    if (!authz.ok) return refuse(res, authz);
    const title = typeof body?.title === 'string' ? body.title : '';
    // A screen's own id for the thing (S9-3): adding it twice is one to-do.
    const key = typeof body?.key === 'string' ? body.key : null;
    try {
      return json(res, 200, { todo: await addOwnTodo(db, ws, { title, key }) });
    } catch (error) {
      if (error instanceof Error && error.message === 'bad_title') return json(res, 400, { error: 'bad_title' });
      throw error;
    }
  }

  return false;
}

