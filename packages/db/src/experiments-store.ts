/**
 * The `swap_experiments` table's reads (migration 0143).
 *
 * Small on purpose. Everything that DECIDES anything about an experiment lives
 * elsewhere and is pure: `experiment-power.ts` sizes it, `experiment-assign.ts`
 * buckets a visitor, `experiment-results.ts` reads a result and refuses to name
 * a winner that is not there. This file only fetches rows, so those three can
 * be tested without a database and cannot quietly acquire a query.
 */
import type { PgDriver } from './driver';

export interface ExperimentRow {
  id: string;
  name: string;
  status: 'draft' | 'running' | 'stopped';
  goal_event_key: string | null;
  goal_path: string | null;
  arms_split: number[];
  underpowered: boolean;
  /** S35 (0215): the pre-registration a fixed-horizon test is bound to; null for an ordinary one. */
  plan_doc: string | null;
  started_at: string | null;
  stopped_at: string | null;
}

const COLUMNS = `id, name, status, goal_event_key, goal_path, arms_split, underpowered, plan_doc,
  to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
  to_char(stopped_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS stopped_at`;

export async function listExperiments(db: PgDriver, workspaceId: string): Promise<ExperimentRow[]> {
  return db.query<ExperimentRow>(
    `SELECT ${COLUMNS} FROM swap_experiments WHERE workspace_id = $1 ORDER BY created_at DESC, id ASC`,
    [workspaceId],
  );
}
