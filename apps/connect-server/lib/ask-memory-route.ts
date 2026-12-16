/**
 * WHAT ASK REMEMBERS, AND WHAT THE OWNER TOLD IT.
 *
 * Split out of `ask-routes.ts` at the repo's 500-line ceiling (D14,
 * 2026-09-24), when this surface gained a second writer and stopped being one
 * GET and one DELETE.
 *
 * THE GATE RUNS BEFORE THE METHOD IS LOOKED AT, so a caller with no cookie is
 * told 401 whatever verb they tried — the same door for the whole surface.
 *
 * DELETE IS A METHOD ON THIS ROUTE, not a third path segment (`ask-routes.ts`
 * says why), and it is `forgetMemory` from the ledger: the COUNT comes back,
 * not a boolean, because "deleted 0" and "deleted 1" are different answers and
 * only one of them means the id was wrong. No tombstone: a deleted note is
 * gone.
 *
 * NOTES NEVER LEAVE THIS WORKSPACE. Every read here is scoped in SQL, and
 * nothing else in the product reads the ledger across workspaces — which is
 * the whole consent story this surface makes.
 *
 * THE AUTHOR IS THE ROUTE'S WORD (D14). POST and PATCH write `owner`; the
 * end-of-turn note and `cvl_remember` write `ask`. A body that could name its
 * own author could put words in the owner's mouth and have the model's brief
 * carry them as instructions.
 */
import type http from 'node:http';
import { forgetMemory, ownerNotes, recallMemory, writeOwnerNote } from '../../../packages/db/src/agent-memory.ts';
import type { AskRouteDeps } from './ask-routes.ts';
import { ASK_OFF, askOnFor } from '../../../packages/db/src/ask-switch.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function json(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

export async function handleMemory(
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  deps: AskRouteDeps,
): Promise<boolean> {
  const method = req.method ?? 'GET';
  const project = UUID_RE.test(url.searchParams.get('project') ?? '') ? url.searchParams.get('project') : null;
  /**
   * WHAT ASK REMEMBERS, AND THE DELETE (T4.1, T4.2). The gate runs BEFORE the
   * method is looked at, so a caller with no cookie is told 401 whatever verb
   * they tried — the same door for the whole surface.
   *
   * DELETE IS A METHOD ON THIS ROUTE, not a third path segment (the header
   * says why), and it is `forgetMemory` from the ledger — exported with zero
   * callers until today, and ported from the archived handler's shape: the
   * COUNT comes back, not a boolean, because "deleted 0" and "deleted 1" are
   * different answers and only one of them means the id was wrong. No
   * tombstone: a deleted note is gone.
   *
   * NOTES NEVER LEAVE THIS WORKSPACE. Every read here is scoped in SQL, and
   * nothing else in the product reads the ledger across workspaces — which is
   * the whole consent story this surface makes, and the panel says so.
   */
    const ws = deps.workspaceFrom(url, null);
    if (!ws) {
      json(res, 400, { error: 'bad_workspace' });
      return true;
    }
    const authz = await deps.requireRole(req, ws, 'ai_spend');
    if (!authz.ok) {
      json(res, authz.status, { error: authz.error });
      return true;
    }
    // CVL-770 (Apply live, 4 Nov; Orch, 4 Nov): reading and deleting take the role only, no switch. What is stored about
    // a site is its owner's to see and remove whatever wrote it (a press, MCP's cvl_remember) and whether Ask is on.
    if (method === 'GET') {
      const result = await recallMemory(deps.store as never, ws);
      json(res, 200, {
        notes: result.rows,
        total: result.total,
        returned: result.returned,
        limit: result.limit,
        // D14 — "Using N things you told Ask". The panel could count the rows
        // itself, but the BRIEF counts them here, and a line that claims what
        // is in effect has to be counted by whatever puts it there.
        // D15 — the count is what is IN EFFECT for this composer: the site's
        // instructions, plus this project's when one is open. A line that
        // claims what is in effect has to be counted where the effect is.
        owner_notes: (await ownerNotes(deps.store as never, ws, project)).length,
      });
      return true;
    }
    /**
     * THE OWNER WRITES (D14). POST adds, PATCH edits. The server writes
     * `author = 'owner'` from the ROUTE, never from the body — a caller that
     * could name its own author could put words in the owner's mouth and have
     * the brief carry them as instructions.
     *
     * The gate is unchanged by any of this: an instruction shapes what Ask
     * looks at and how it words things, and a numeral typed into one is
     * refused like any other numeral that is not a reading.
     */
    if (method === 'POST' || method === 'PATCH') {
      // An instruction shapes Ask, so it is written only where Ask is on for this site (askOnFor: the global switch, the
      // test list or the site's own), read after the role check as the start route reads it.
      if (!(await askOnFor(deps.env, ws, deps.store))) {
        json(res, 503, ASK_OFF);
        return true;
      }
      const body = await deps.readJson(req);
      const id = method === 'PATCH' ? (typeof body?.id === 'string' ? body.id : '') : undefined;
      if (method === 'PATCH' && !UUID_RE.test(id ?? '')) {
        json(res, 400, { error: 'bad_note' });
        return true;
      }
      const out = await writeOwnerNote(deps.store as never, ws, {
        ...(id ? { id } : {}),
        // The project comes from the query string, the same place the count
        // above reads it, so the note and the line agree about where it applies.
        projectId: project,
        kind: (typeof body?.kind === 'string' ? body.kind : '') as never,
        statement: typeof body?.statement === 'string' ? body.statement : '',
      });
      if (!out.ok) {
        json(res, out.code === 'no_such_note' ? 404 : 400, { error: out.code, detail: out.error });
        return true;
      }
      json(res, 200, { id: out.id });
      return true;
    }
    if (method === 'DELETE') {
      const id = url.searchParams.get('id') ?? '';
      if (!UUID_RE.test(id)) {
        json(res, 400, { error: 'bad_note' });
        return true;
      }
      json(res, 200, { deleted: await forgetMemory(deps.store as never, ws, id) });
      return true;
    }
    json(res, 405, { error: 'method_not_allowed' });
    return true;
  }

