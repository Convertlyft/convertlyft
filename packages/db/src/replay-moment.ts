import type { PgDriver } from './driver';
import { retentionCutoff } from './replay';
import { targetLabel } from './behavior';

/**
 * AGENT SURFACE S8 (D11) — one moment of one visit, as a model can read it.
 *
 * Two sources, each for what only it holds:
 *   - `events_v2`: pages, clicks with the element's label, errors. The same
 *     rows `sessionTimeline` reads, bounded to the window.
 *   - `replay_chunks`: typed input, which the recorder keeps as a LENGTH only
 *     (`packages/tracker/src/replay.ts` onInput; a password sends no length).
 *     Nothing else leaves a chunk here: snapshots and mutations can carry page
 *     text, so they are never read past their `k`.
 *
 * Every read binds the workspace, so another tenant's session is a miss.
 */

/** Either side of the moment (D11). */
export const MOMENT_SPAN_MS = 10_000;
/** A bot or a kiosk can pack thousands of events into 20 seconds; past this the answer says so. */
export const MAX_MOMENT_STEPS = 200;
/** How far back an error group or a session is looked for. Recordings are kept 30 days. */
const LOOKBACK_DAYS = 30;
/** Chunks are stamped when RECEIVED, after the events in them (flush every 40 events or 5 idle seconds). */
const CHUNK_LAG_MS = 120_000;
const MAX_CHUNKS = 100;
const LABEL_MAX = 80;
const ERROR_MAX = 200;

const ISO = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export interface MomentStep {
  t_ms: number;
  at: string;
  kind: string;
  path: string | null;
  label?: string;
  error?: string;
  input_length?: number | null;
}

/** Whether this workspace holds the visit, and whether a recording of it is kept. */
export async function momentSession(
  db: PgDriver,
  workspaceId: string,
  sessionId: string,
): Promise<{ started_at: string; recording_held: boolean } | null> {
  const cutoff = retentionCutoff();
  const rows = await db.query<{ started_at: string | null; recording_held: boolean }>(
    `SELECT coalesce(
              (SELECT ${ISO('started_at')} FROM sessions WHERE workspace_id = $1 AND session_id = $2),
              (SELECT ${ISO('started_at')} FROM replay_recordings WHERE workspace_id = $1 AND session_id = $2)) AS started_at,
            exists (SELECT 1 FROM replay_recordings
                     WHERE workspace_id = $1 AND session_id = $2 AND last_at >= $3::timestamptz) AS recording_held`,
    [workspaceId, sessionId, cutoff],
  );
  const row = rows[0];
  return row?.started_at ? { started_at: row.started_at, recording_held: row.recording_held } : null;
}

/** The visit's first error, rage click or dead click — where a person would start watching. */
export async function firstFriction(
  db: PgDriver,
  workspaceId: string,
  sessionId: string,
): Promise<{ at: string; event: string } | null> {
  const rows = await db.query<{ at: string; event: string }>(
    `SELECT ${ISO('occurred_at')} AS at, event_key AS event FROM events_v2
      WHERE workspace_id = $1 AND session_id = $2 AND event_key IN ('exception', 'rageclick', 'dead_click')
      ORDER BY occurred_at ASC, event_id ASC LIMIT 1`,
    [workspaceId, sessionId],
  );
  return rows[0] ?? null;
}

/** The newest occurrence of an error group, preferring a visit with a recording kept. */
export async function issueMoment(
  db: PgDriver,
  workspaceId: string,
  fingerprint: string,
): Promise<{ session_id: string; at: string; event: string } | null> {
  const rows = await db.query<{ session_id: string; at: string; event: string }>(
    `SELECT e.session_id, ${ISO('e.occurred_at')} AS at, e.event_key AS event FROM events_v2 e
      WHERE e.workspace_id = $1 AND e.issue_fingerprint = $2 AND e.session_id IS NOT NULL
        AND e.occurred_at >= now() - ($3::int * interval '1 day')
      ORDER BY exists (SELECT 1 FROM replay_recordings r
                        WHERE r.workspace_id = $1 AND r.session_id = e.session_id) DESC,
               e.occurred_at DESC
      LIMIT 1`,
    [workspaceId, fingerprint, LOOKBACK_DAYS],
  );
  return rows[0] ?? null;
}

interface EventRow {
  event_key: string;
  path: string | null;
  properties: Record<string, unknown> | null;
  /** behavior.ts targetLabel, read in the same query (CVL-731). */
  label: string | null;
  at: string;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

function errorOf(event: string, properties: Record<string, unknown> | null): string | undefined {
  if (event !== 'exception' && event !== 'resource_error') return undefined;
  const message = text(properties?.message) ?? text(properties?.url);
  return message ? clip(message, ERROR_MAX) : undefined;
}

/**
 * The steps between `from` and `to` (ISO instants), ordered, offsets in ms from
 * `moment`. `truncated` when more than MAX_MOMENT_STEPS fell in the window.
 */
export async function momentTimeline(
  db: PgDriver,
  workspaceId: string,
  sessionId: string,
  moment: string,
  withRecording: boolean,
): Promise<{ steps: MomentStep[]; truncated: boolean; from: string; to: string }> {
  const at = Date.parse(moment);
  const from = new Date(at - MOMENT_SPAN_MS).toISOString();
  const to = new Date(at + MOMENT_SPAN_MS).toISOString();

  const rows = await db.query<EventRow>(
    // CVL-731: each step's element is named in this query by behavior.ts targetLabel, the words cvl_dead_clicks gives
    // it (the one naming source, element-name-sql.mjs, plus CVL-524's identifiers), never a JS copy of the ladder.
    `SELECT e.event_key, e.path, e.properties, ${targetLabel('e')} AS label, ${ISO('e.occurred_at')} AS at FROM events_v2 e
      WHERE e.workspace_id = $1 AND e.session_id = $2
        AND e.occurred_at >= $3::timestamptz AND e.occurred_at <= $4::timestamptz
      ORDER BY e.occurred_at ASC, e.event_id ASC
      LIMIT $5`,
    [workspaceId, sessionId, from, to, MAX_MOMENT_STEPS + 1],
  );
  const steps: MomentStep[] = rows.map((r) => {
    const properties = (r.properties ?? null) as Record<string, unknown> | null;
    const label = typeof r.label === 'string' && r.label.trim() ? clip(r.label.trim(), LABEL_MAX) : undefined;
    const error = errorOf(r.event_key, properties);
    return {
      t_ms: Date.parse(r.at) - at,
      at: r.at,
      kind: r.event_key,
      path: r.path,
      ...(label ? { label } : {}),
      ...(error ? { error } : {}),
    };
  });

  if (withRecording) {
    const chunks = await db.query<{ payload: string }>(
      `SELECT payload FROM replay_chunks
        WHERE workspace_id = $1 AND session_id = $2
          AND occurred_at >= $3::timestamptz AND occurred_at <= $4::timestamptz AND occurred_at >= $5::timestamptz
        ORDER BY occurred_at ASC, page_id ASC, seq ASC
        LIMIT ${MAX_CHUNKS}`,
      [workspaceId, sessionId, from, new Date(at + MOMENT_SPAN_MS + CHUNK_LAG_MS).toISOString(), retentionCutoff()],
    );
    for (const chunk of chunks) steps.push(...inputsIn(chunk.payload, at));
  }

  // Events past the row bound were never read, so nothing later than the first
  // unread one may be shown either — the answer stops at one point in time.
  const unread = rows[MAX_MOMENT_STEPS];
  const stop = unread ? Date.parse(unread.at) - at : Infinity;
  const kept = steps.filter((s) => s.t_ms < stop).sort((a, b) => a.t_ms - b.t_ms);
  const truncated = unread !== undefined || kept.length > MAX_MOMENT_STEPS;
  return { steps: kept.slice(0, MAX_MOMENT_STEPS), truncated, from, to };
}

/** The `input` events of one stored chunk inside the window — a length or null, nothing else. */
function inputsIn(payload: string, at: number): MomentStep[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: MomentStep[] = [];
  for (const ev of parsed) {
    if (!ev || typeof ev !== 'object' || (ev as Record<string, unknown>).k !== 'input') continue;
    const stamp = (ev as Record<string, unknown>).at;
    const when = typeof stamp === 'string' ? Date.parse(stamp) : NaN;
    if (!Number.isFinite(when) || Math.abs(when - at) > MOMENT_SPAN_MS) continue;
    const len = (ev as Record<string, unknown>).len;
    out.push({
      t_ms: when - at,
      at: new Date(when).toISOString(),
      kind: 'input',
      path: null,
      input_length: typeof len === 'number' && Number.isInteger(len) && len >= 0 ? len : null,
    });
  }
  return out;
}
