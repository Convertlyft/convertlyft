import type { PgDriver } from './driver';
import { retentionCutoff } from './replay';
import type { ReplayObjectStore } from './replay-store';

/**
 * The replay retention sweep — the module behind scripts/replay-sweep.ts
 * (CVL-204 / CVL-165; 0269 for the Storage objects). Split out of replay.ts,
 * which keeps storage, listing and playback: what deletes lives here with its
 * dry-run counter, so the two predicates cannot drift apart.
 */

/**
 * What the sweep WOULD remove, from the same cutoff and the same two predicates
 * it deletes on. Lives beside the sweep on purpose: `scripts/replay-sweep.ts`
 * previously carried its own copy of both `WHERE` clauses for `--dry-run`, and
 * a dry run whose predicates can drift from the real ones reports a number the
 * real run will not produce — which is the one thing a dry run exists to rule
 * out. Nothing imports that script, so nothing could have caught the drift.
 */
export async function countExpiredReplays(
  driver: PgDriver,
  now: Date = new Date(),
): Promise<{ recordings: number; chunks: number }> {
  const cutoff = retentionCutoff(now);
  const [chunks] = await driver.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM replay_chunks WHERE occurred_at < $1::timestamptz`,
    [cutoff],
  );
  const [recordings] = await driver.query<{ n: number }>(
    // CVL-582 S3: started_at < cutoff is implied by last_at < cutoff; it lets the count use 0508's index.
    `SELECT count(*)::int AS n FROM replay_recordings WHERE started_at < $1::timestamptz AND last_at < $1::timestamptz`,
    [cutoff],
  );
  return { recordings: recordings?.n ?? 0, chunks: chunks?.n ?? 0 };
}

export interface SweepResult {
  recordings: number;
  chunks: number;
  /** 0269: Storage objects removed with their rows. */
  objects: number;
  /** The budget ran out with expired recordings left; the next run continues. */
  more: boolean;
  /** One line per batch whose objects could not be removed (its rows are kept for the next run). */
  failed: string[];
}

/** Expired recordings read per batch; a run loops over batches until the budget is spent. */
export const REPLAY_SWEEP_BATCH = 500;
/** Wall-clock budget for one run; past it the run stops and says `more: true`. */
export const REPLAY_SWEEP_BUDGET_MS = 5 * 60_000;
const NIL_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * The retention sweep. Returns what it removed, so a quiet run is legible.
 *
 * 0269: A PACKED RECORDING'S OBJECT GOES BEFORE ITS ROW, and the row goes only
 * once the object is gone. The other order leaves an object nothing can find;
 * this order, interrupted, leaves a row the next run finishes. With no store
 * (the job's environment lacks the bucket's names) a packed row is kept and
 * reported rather than deleted — a row is the only thing that names the object.
 *
 * IN BATCHES, UNDER A BUDGET: expired recordings are walked oldest first by
 * keyset, REPLAY_SWEEP_BATCH at a time; a batch's objects go in ONE bulk
 * delete (`removeMany`) and its rows in one DELETE. A batch whose objects
 * would not go keeps its rows, is named, and the walk moves on past it.
 */
export async function sweepExpiredReplays(
  driver: PgDriver,
  now: Date = new Date(),
  store?: ReplayObjectStore | null,
  opts: { batch?: number; budgetMs?: number } = {},
): Promise<SweepResult> {
  const cutoff = retentionCutoff(now);
  const batch = Math.max(1, Math.trunc(opts.batch ?? REPLAY_SWEEP_BATCH));
  const deadline = Date.now() + (opts.budgetMs ?? REPLAY_SWEEP_BUDGET_MS);
  const chunks = await driver.query<{ n: number }>(
    `WITH gone AS (DELETE FROM replay_chunks WHERE occurred_at < $1::timestamptz RETURNING 1)
     SELECT count(*)::int AS n FROM gone`,
    [cutoff],
  );
  const out: SweepResult = { recordings: 0, chunks: chunks[0]?.n ?? 0, objects: 0, more: false, failed: [] };
  let after = { started_at: '-infinity', workspace_id: NIL_UUID, session_id: '' };
  for (;;) {
    // CVL-582 S3: walked on started_at (0508 idx_replay_recordings_started), the exact last_at check kept, so a long
    // recording that started before the cutoff but is still uploading is kept, as before.
    const expired = await driver.query<{ workspace_id: string; session_id: string; started_at: string; object_path: string | null; format: string }>(
      `SELECT workspace_id, session_id, to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at, object_path, format
         FROM replay_recordings
        WHERE started_at < $1::timestamptz AND last_at < $1::timestamptz
          AND started_at >= $2::timestamptz AND (started_at, workspace_id, session_id) > ($2::timestamptz, $3::uuid, $4)
        ORDER BY started_at, workspace_id, session_id
        LIMIT $5`,
      [cutoff, after.started_at, after.workspace_id, after.session_id, batch],
    );
    if (expired.length === 0) break;
    const packed = expired.filter((r) => r.object_path !== null);
    let deletable = expired.filter((r) => r.object_path === null);
    if (packed.length > 0) {
      const named = `${packed.slice(0, 3).map((r) => r.session_id).join(', ')}${packed.length > 3 ? ` and ${packed.length - 3} more` : ''}`;
      if (!store) {
        out.failed.push(`${named}: ${packed.length} object(s) left behind (no store); rows kept`);
      } else {
        try {
          // E5 (SPEED-SCALE-BUILD): a /rec.js recording (format rec1) keeps one object per
          // upload under object_path as a PREFIX; each is listed and removed by name through
          // the Storage API (deleting storage.objects rows would leave the files).
          const paths: string[] = [];
          for (const r of packed) {
            if (r.format === 'rec1') paths.push(...(await store.list(r.object_path!)));
            else paths.push(r.object_path!);
          }
          await store.removeMany(paths);
          out.objects += paths.length;
          deletable = deletable.concat(packed);
        } catch (error) {
          out.failed.push(`${named}: ${packed.length} object(s) not removed — ${String((error as Error)?.message ?? error).slice(0, 160)}; rows kept`);
        }
      }
    }
    if (deletable.length > 0) {
      const gone = await driver.query<{ n: number }>(
        `WITH gone AS (
           DELETE FROM replay_recordings r
            USING unnest($1::uuid[], $2::text[]) AS k(workspace_id, session_id)
            WHERE r.workspace_id = k.workspace_id AND r.session_id = k.session_id
            RETURNING 1)
         SELECT count(*)::int AS n FROM gone`,
        [deletable.map((r) => r.workspace_id), deletable.map((r) => r.session_id)],
      );
      out.recordings += gone[0]?.n ?? 0;
    }
    const last = expired[expired.length - 1]!;
    after = { started_at: last.started_at, workspace_id: last.workspace_id, session_id: last.session_id };
    if (expired.length < batch) break;
    if (Date.now() >= deadline) {
      out.more = true;
      break;
    }
  }
  return out;
}
