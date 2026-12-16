import type { PgDriver } from './driver';

/** Stage admin queries (S8): rename and reorder. */

export interface StageLookup {
  stageId: string;
  funnelId: string;
  workspaceId: string;
}

/** Stage with its owning workspace, for authz checks in the routes. */
export async function getStageWithWorkspace(
  db: PgDriver,
  stageId: string,
): Promise<StageLookup | null> {
  const rows = await db.query<StageLookup>(
    `SELECT s.id AS "stageId", s.funnel_id AS "funnelId", f.workspace_id AS "workspaceId"
     FROM stages s JOIN funnels f ON f.id = s.funnel_id
     WHERE s.id = $1`,
    [stageId],
  );
  return rows[0] ?? null;
}

/**
 * Rename a stage. Historical events keep stage_id, so attribution is
 * untouched — only the display name changes.
 */
export async function renameStage(db: PgDriver, stageId: string, name: string): Promise<void> {
  await db.exec('UPDATE stages SET name = $1 WHERE id = $2', [name, stageId]);
}

/** All stage ids of a funnel (for reorder validation). */
export async function stageIdsOfFunnel(db: PgDriver, funnelId: string): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    'SELECT id FROM stages WHERE funnel_id = $1 ORDER BY position ASC',
    [funnelId],
  );
  return rows.map((r) => r.id);
}

/**
 * Rewrite positions 1..n in the given order. Callers MUST have validated
 * that stageIds is exactly the funnel's stage set, each id once.
 */
export async function reorderStages(
  db: PgDriver,
  funnelId: string,
  stageIds: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    // Park positions in negative space first: UNIQUE(funnel_id, position)
    // would otherwise collide mid-rewrite.
    for (const [index, stageId] of stageIds.entries()) {
      await tx.exec('UPDATE stages SET position = $1 WHERE id = $2 AND funnel_id = $3', [
        -(index + 1),
        stageId,
        funnelId,
      ]);
    }
    for (const [index, stageId] of stageIds.entries()) {
      await tx.exec('UPDATE stages SET position = $1 WHERE id = $2 AND funnel_id = $3', [
        index + 1,
        stageId,
        funnelId,
      ]);
    }
  });
}
