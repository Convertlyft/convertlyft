/**
 * D15 — THE PROJECTS SURFACE.
 *
 *   GET  /connect/ask/projects   the chips
 *   POST /connect/ask/projects   create · delete · move a thread in or out
 *
 * Split out of `ask-routes.ts` at the repo's 500-line ceiling, like the memory
 * and pins surfaces before it.
 *
 * A PROJECT IS NOT A DATA FILTER. Nothing here touches a reading, an event or
 * a citation, and a turn asked inside a project reads exactly what one asked
 * outside it reads. A project that narrowed what Ask could see would be a
 * place where the same question quietly gets a different answer.
 *
 * EVERY ID IS CHECKED AGAINST THE CALLER'S WORKSPACE IN SQL. A project or a
 * thread from somewhere else is a 404 — as if the row did not exist — and
 * never a write.
 */
import type http from 'node:http';
import { createProject, deleteProject, listProjects, moveThread, readProject } from './ask-projects.ts';
import type { AskRouteDeps } from './ask-routes.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleProjects(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  /**
   * D15 — PROJECTS. A named space inside the workspace, holding threads, pins
   * and instructions. NOT a data filter: nothing here touches a reading, and a
   * turn asked inside a project reads exactly what one asked outside it reads.
   */
    const body = method === 'POST' ? await deps.readJson(req) : null;
    const ws = deps.workspaceFrom(url, body);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    if (method === 'GET') {
      json(res, 200, { projects: await listProjects(deps.store, ws) });
      return true;
    }
    if (method !== 'POST') {
      json(res, 405, { error: 'method_not_allowed' });
      return true;
    }
    const action = typeof body?.action === 'string' ? body.action : '';

    if (action === 'create') {
      const name = typeof body?.name === 'string' ? body.name.trim() : '';
      if (name === '' || name.length > 120) {
        json(res, 400, { error: 'bad_name' });
        return true;
      }
      const description = typeof body?.description === 'string' ? body.description.slice(0, 500) : null;
      json(res, 200, { project: await createProject(deps.store, ws, { name, description }) });
      return true;
    }

    const id = typeof body?.id === 'string' && UUID_RE.test(body.id) ? body.id : '';
    if (action === 'delete') {
      if (id === '' || !(await deleteProject(deps.store, ws, id))) {
        json(res, id === '' ? 400 : 404, { error: id === '' ? 'bad_project' : 'not_found' });
        return true;
      }
      json(res, 200, { deleted: id });
      return true;
    }

    // MOVE A THREAD IN OR OUT. `projectId: null` is out, to the site itself,
    // and is the only case where an absent project id is not an error.
    if (action === 'move') {
      const threadId = typeof body?.threadId === 'string' && UUID_RE.test(body.threadId) ? body.threadId : '';
      const target = body?.projectId === null ? null : id;
      if (threadId === '' || (target !== null && target === '')) {
        json(res, 400, { error: 'bad_move' });
        return true;
      }
      if (target !== null && (await readProject(deps.store, ws, target)) === null) {
        json(res, 404, { error: 'not_found' });
        return true;
      }
      if (!(await moveThread(deps.store, ws, threadId, target))) {
        json(res, 404, { error: 'not_found' });
        return true;
      }
      json(res, 200, { moved: threadId, project_id: target });
      return true;
    }

    json(res, 400, { error: 'unknown_action' });
    return true;
  }

