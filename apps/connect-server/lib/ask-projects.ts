/**
 * D15 — PROJECTS: a named space inside the site's workspace.
 *
 * A project holds its own threads, its own pins and its own instructions, so
 * related work sits together instead of being found by scrolling a rail.
 *
 * A PROJECT IS NOT A DATA FILTER, and that is the load-bearing sentence.
 * Readings stay site-wide. A project that narrowed what Ask could see would be
 * a place where the same question quietly gets a different answer, and the
 * owner would have no way to tell which one was about their site. Nothing in
 * this file touches a reading, an event or a citation.
 *
 * WHAT IT DOES FILTER: which THREADS and which PINS are listed. That is a view
 * over rows the owner already owns, not a view over their data.
 */
import type { PgDriver } from './connections-store.ts';

export interface ProjectRow {
  id: string;
  name: string;
  description: string | null;
  created_at: string;
}

const SELECT = `id, name, description,
  to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as created_at`;

export async function createProject(
  db: PgDriver,
  workspaceId: string,
  input: { name: string; description?: string | null },
): Promise<ProjectRow> {
  const rows = await db.query<ProjectRow>(
    `insert into ask_projects (workspace_id, name, description) values ($1, $2, $3)
     returning ${SELECT}`,
    [workspaceId, input.name.trim(), input.description?.trim() || null],
  );
  return rows[0]!;
}

export async function listProjects(db: PgDriver, workspaceId: string): Promise<ProjectRow[]> {
  return db.query<ProjectRow>(
    `select ${SELECT} from ask_projects where workspace_id = $1 order by created_at asc`,
    [workspaceId],
  );
}

/** One project, or null. Scoped in SQL: a project id from another workspace is
 *  a miss here and a 404 above, never a leak. */
export async function readProject(db: PgDriver, workspaceId: string, id: string): Promise<ProjectRow | null> {
  const rows = await db.query<ProjectRow>(
    `select ${SELECT} from ask_projects where id = $1 and workspace_id = $2`,
    [id, workspaceId],
  );
  return rows[0] ?? null;
}

/**
 * Move a thread into a project, or out of it with null.
 *
 * BOTH IDS ARE CHECKED AGAINST THE SAME WORKSPACE, in the statement itself. A
 * thread moved into a project belonging to somebody else would be a row whose
 * two halves disagree about whose it is — and the predicate is what makes that
 * zero rows instead.
 */
export async function moveThread(
  db: PgDriver,
  workspaceId: string,
  conversationId: string,
  projectId: string | null,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `update ask_conversations c set project_id = $3
      where c.id = $1 and c.workspace_id = $2
        and ($3::uuid is null or exists (
          select 1 from ask_projects p where p.id = $3 and p.workspace_id = $2))
      returning c.id`,
    [conversationId, workspaceId, projectId],
  );
  return rows.length > 0;
}

/** Delete a project. Its threads and pins are RELEASED, not destroyed — the
 *  grouping goes, the work stays, back under All (the foreign keys say so). */
export async function deleteProject(db: PgDriver, workspaceId: string, id: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `delete from ask_projects where id = $1 and workspace_id = $2 returning id`,
    [id, workspaceId],
  );
  return rows.length > 0;
}

/**
 * Which project a thread is in, or null for the site itself.
 *
 * READ FROM THE THREAD, not from the request. A follow-up asked in a project's
 * thread is inside that project whether or not the browser repeats the id —
 * and a browser that stopped sending it would otherwise silently drop the
 * project's instructions half way through a conversation.
 */
export async function threadProject(
  db: PgDriver,
  workspaceId: string,
  conversationId: string,
): Promise<string | null> {
  const rows = await db.query<{ project_id: string | null }>(
    `select project_id from ask_conversations where id = $1 and workspace_id = $2`,
    [conversationId, workspaceId],
  );
  return rows[0]?.project_id ?? null;
}
