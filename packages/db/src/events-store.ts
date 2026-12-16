import type { PgDriver } from './driver';

export interface EventRow {
  event_id: string;
  event_key: string;
  visitor_id: string; // anonymous visitor id (matches the SSE payload shape)
  funnel_id: string;
  stage_key: string | null;
  unmapped: boolean;
  occurred_at: string;
  received_at: string;
  properties: Record<string, unknown>;
}

export interface IngestEventInput {
  workspaceId: string;
  /** events_v2.funnel_id is nullable: a server-written event (S35) in a workspace with no stage funnel carries none. */
  funnelId: string | null;
  eventId: string;
  visitorRowId: string;
  eventKey: string;
  stageId: string | null;
  occurredAt: string;
  receivedAt: string;
  properties: Record<string, unknown>;
  isInternal: boolean;
  /** CVL-442 S3: its first_touch was dropped because the visitor holds the identical snapshot (0449). */
  firstTouchFromVisitor?: boolean;
  /** Errors room (Task 4): the error event's issue fingerprint, 'own:'-prefixed for an own visit
   *  (Ruling R1). Absent/null for every event that is not an error. */
  issueFingerprint?: string | null;
}

/**
 * Idempotent insert on (workspace_id, event_id): 'inserted' | 'duplicate'.
 * Dedup is enforced by the event_ids ledger (a partitioned events_v2 can't
 * carry a cross-partition unique). The winner of the ledger race writes the
 * full row to events_v2 in the same transaction — so a v2 write failure rolls
 * back the ledger claim and the event can be retried, never silently lost.
 */
export async function insertEvent(
  driver: PgDriver,
  input: IngestEventInput,
): Promise<'inserted' | 'duplicate'> {
  return driver.transaction(async (tx) => {
    const claimed = await tx.query<{ event_id: string }>(
      `INSERT INTO event_ids (workspace_id, event_id) VALUES ($1, $2)
       ON CONFLICT (workspace_id, event_id) DO NOTHING
       RETURNING event_id`,
      [input.workspaceId, input.eventId],
    );
    if (claimed.length !== 1) return 'duplicate';
    await insertEventV2(driver, input, tx);
    return 'inserted';
  });
}

/** CVL-384 S5: properties promoted to their own events_v2 column, stored once (in the column). */
export const PROMOTED_PROPERTY_KEYS = [
  'session_id', 'path', 'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'channel_type', 'device_type', 'country',
] as const;
/**
 * `path` stays inside properties too: the hourly rollup SQL reads it there (resource errors), and
 * any edit to that SQL moves ROLLUP_EVENTS_V, which rebuilds every site's rollups. Not worth ~30 B.
 */
const KEPT_IN_PROPERTIES = new Set<string>(['path']);
/** Envelope stamps no reader uses (`{dnt,gpc}` and 'cvl_tag' on nearly every row): not stored. */
const DROPPED_PROPERTY_KEYS = ['consent', 'producer'] as const;

/** CVL-442 S3: the event keys the tag sends `first_touch` on. Ingest stores no copy on them when the
 *  visitor already holds the same snapshot (visitors.first_touch), and flags the row (0449). */
export const FIRST_TOUCH_EVENT_KEYS = ['pageview', 'identify'] as const;

/**
 * A row's stored properties with its first_touch put back: a row flagged first_touch_from_visitor (0449)
 * gets `first_touch` from its visitor; every other row (with its own copy, or sent without one) is returned
 * exactly as stored. jsonb orders keys itself, so the result serializes the same as the row with its copy did.
 */
export function withFirstTouch(alias: string): string {
  return `CASE WHEN ${alias}.first_touch_from_visitor THEN ${alias}.properties || COALESCE((SELECT jsonb_build_object('first_touch', fv.first_touch)
     FROM visitors fv WHERE fv.id = ${alias}.visitor_id AND fv.workspace_id = ${alias}.workspace_id AND fv.first_touch IS NOT NULL), '{}'::jsonb) ELSE ${alias}.properties END`;
}

/** The flag column (0449): internal, never returned by an export (they return the row as it was before). */
export const FIRST_TOUCH_FLAG_COLUMN = 'first_touch_from_visitor';

/**
 * An events_v2 row's properties as they were sent: the stored object with its promoted columns put
 * back (rows before CVL-384 S5 still hold them inside; the column wins, as the repair and relabel
 * jobs keep it current), and its first_touch (CVL-442 S3). For any reader that returns properties whole.
 */
export function propertiesWithColumns(alias: string): string {
  return `((${withFirstTouch(alias)}) || jsonb_strip_nulls(jsonb_build_object(${PROMOTED_PROPERTY_KEYS.map((k) => `'${k}', ${alias}.${k}`).join(', ')})))`;
}

/** The properties to store: a COPY without what has a column (when it went there) and the dropped stamps. */
export function storedProperties(p: Record<string, unknown>): Record<string, unknown> {
  const out = { ...p };
  for (const k of PROMOTED_PROPERTY_KEYS) if (typeof out[k] === 'string' && !KEPT_IN_PROPERTIES.has(k)) delete out[k];
  for (const k of DROPPED_PROPERTY_KEYS) delete out[k];
  return out;
}

/**
 * Write an accepted event into the partitioned events_v2 (docs/STORAGE.md),
 * promoting hot dimensions from properties to typed columns. Called only for
 * newly-inserted (ledger-deduped) events, so v2 never sees a duplicate.
 * `exec` lets insertEvent run this inside its dedup transaction.
 */
export async function insertEventV2(
  driver: PgDriver,
  input: IngestEventInput,
  exec: PgDriver = driver,
): Promise<void> {
  await exec.exec(`${EVENTS_V2_INSERT}
     VALUES ${eventV2Placeholders(0)}`, eventV2Values(input));
}

const EVENTS_V2_INSERT = `INSERT INTO events_v2
       (workspace_id, event_id, event_key, visitor_id, session_id, funnel_id, stage_id, path,
        occurred_at, received_at, utm_source, utm_medium, utm_campaign, utm_term, utm_content, channel_type, device_type, country, referring_path, is_internal, properties,
        issue_fingerprint, first_touch_from_visitor)`;
const EVENTS_V2_COLUMNS = 23;
/** One row's `($1,…,$23)`, numbered from the row's offset in a multi-row VALUES. */
const eventV2Placeholders = (row: number): string =>
  `(${Array.from({ length: EVENTS_V2_COLUMNS }, (_, i) => `$${row * EVENTS_V2_COLUMNS + i + 1}`).join(',')})`;

/** One events_v2 row's values, in EVENTS_V2_INSERT's column order. */
function eventV2Values(input: IngestEventInput): unknown[] {
  const p = input.properties || {};
  const s = (k: string): string | null => (typeof p[k] === 'string' ? (p[k] as string) : null);
  return [
    input.workspaceId, input.eventId, input.eventKey, input.visitorRowId,
    s('session_id'), input.funnelId, input.stageId, s('path'),
    input.occurredAt, input.receivedAt,
    s('utm_source'), s('utm_medium'), s('utm_campaign'), s('utm_term'), s('utm_content'), s('channel_type'), s('device_type'), s('country'),
    s('referring_path'),
    input.isInternal,
    JSON.stringify(storedProperties(p)),
    input.issueFingerprint ?? null,
    input.firstTouchFromVisitor === true,
  ];
}

/**
 * CVL-442 S11: insertEvent for many events in ONE transaction — one multi-row ledger claim, then
 * one multi-row events_v2 insert of the winners (the same row insertEvent writes). Results are in
 * input order. An event_id repeated in the input is claimed once, by its first occurrence; the
 * later ones are 'duplicate', as they are when insertEvent meets them one at a time. Any failure
 * rolls the whole set back (nothing claimed, nothing stored) and throws.
 */
export async function insertEvents(
  driver: PgDriver,
  inputs: readonly IngestEventInput[],
): Promise<Array<'inserted' | 'duplicate'>> {
  const key = (workspaceId: string, eventId: string) => `${workspaceId.toLowerCase()}:${eventId.toLowerCase()}`;
  const first = new Map<string, number>();
  inputs.forEach((e, i) => {
    if (!first.has(key(e.workspaceId, e.eventId))) first.set(key(e.workspaceId, e.eventId), i);
  });
  const claims = [...first.values()].map((i) => inputs[i]!);
  return driver.transaction(async (tx) => {
    const claimed = await tx.query<{ workspace_id: string; event_id: string }>(
      `INSERT INTO event_ids (workspace_id, event_id)
       SELECT * FROM unnest($1::uuid[], $2::uuid[])
       ON CONFLICT (workspace_id, event_id) DO NOTHING
       RETURNING workspace_id, event_id`,
      [claims.map((e) => e.workspaceId), claims.map((e) => e.eventId)],
    );
    const won = new Set(claimed.map((r) => key(r.workspace_id, r.event_id)));
    const results = inputs.map((e, i): 'inserted' | 'duplicate' =>
      first.get(key(e.workspaceId, e.eventId)) === i && won.has(key(e.workspaceId, e.eventId)) ? 'inserted' : 'duplicate');
    const winners = inputs.filter((_, i) => results[i] === 'inserted');
    if (winners.length) {
      await tx.exec(
        `${EVENTS_V2_INSERT}
     VALUES ${winners.map((_, row) => eventV2Placeholders(row)).join(', ')}`,
        winners.flatMap(eventV2Values),
      );
    }
    return results;
  });
}

/** events_v2 row count for a workspace (tests / migration verification). */
export async function countEventsV2(driver: PgDriver, workspaceId: string): Promise<number> {
  const rows = await driver.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM events_v2 WHERE workspace_id = $1`,
    [workspaceId],
  );
  return rows[0]?.n ?? 0;
}

/** Most recent events, newest first, projected into the SSE payload shape. */
export async function recentEvents(
  driver: PgDriver,
  workspaceId: string,
  limit = 50,
  funnelId?: string,
): Promise<EventRow[]> {
  const rows = await driver.query<
    Omit<EventRow, 'unmapped'> & { stage_id: string | null }
  >(
    `SELECT e.event_id, e.event_key, e.funnel_id,
            to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred_at,
            to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS received_at,
            ${propertiesWithColumns('e')} AS properties, e.stage_id, s.key AS stage_key, v.anonymous_id AS visitor_id
     FROM events_v2 e
     LEFT JOIN stages s ON s.id = e.stage_id
     JOIN visitors v ON v.id = e.visitor_id
     WHERE e.workspace_id = $1${funnelId ? ' AND e.funnel_id = $2' : ''}
     ORDER BY e.received_at DESC, e.event_id DESC
     LIMIT ${funnelId ? '$3' : '$2'}`,
    funnelId ? [workspaceId, funnelId, limit] : [workspaceId, limit],
  );
  return rows.map(({ stage_id, ...row }) => ({ ...row, unmapped: stage_id === null }));
}

/**
 * The live stream's cursor read (SPEED-SCALE-BUILD B3): events received at or
 * after `since`, oldest first, minus the ids the viewer already has, in the
 * NOTIFY frame's shape and key order. Timestamps keep milliseconds, as the
 * NOTIFY payload (`toISOString()`) did; `recentEvents` above rounds to seconds.
 * Its filter and order are idx_events_v2_ws_received (0304).
 */
export const RECENT_EVENTS_SINCE_SQL = `SELECT e.event_id, e.event_key, v.anonymous_id AS visitor_id, e.funnel_id, s.key AS stage_key, e.stage_id,
            to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS occurred_at,
            to_char(e.received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at,
            ${propertiesWithColumns('e')} AS properties
     FROM events_v2 e
     LEFT JOIN stages s ON s.id = e.stage_id
     JOIN visitors v ON v.id = e.visitor_id
     WHERE e.workspace_id = $1 AND e.received_at >= $2::timestamptz AND NOT (e.event_id = ANY($3::uuid[]))
     ORDER BY e.received_at, e.event_id
     LIMIT $4`;

export async function recentEventsSince(
  driver: PgDriver,
  workspaceId: string,
  since: string,
  exclude: readonly string[],
  limit = 200,
): Promise<EventRow[]> {
  const rows = await driver.query<Omit<EventRow, 'unmapped'> & { stage_id: string | null }>(
    RECENT_EVENTS_SINCE_SQL,
    [workspaceId, since, [...exclude], limit],
  );
  return rows.map((r) => ({
    event_id: r.event_id,
    event_key: r.event_key,
    visitor_id: r.visitor_id,
    funnel_id: r.funnel_id,
    stage_key: r.stage_key,
    unmapped: r.stage_id === null,
    occurred_at: r.occurred_at,
    received_at: r.received_at,
    properties: r.properties,
  }));
}

export async function countEvents(driver: PgDriver, workspaceId: string): Promise<number> {
  const rows = await driver.query<{ n: number }>(
    'SELECT COUNT(*)::int AS n FROM events_v2 WHERE workspace_id = $1',
    [workspaceId],
  );
  return rows[0]!.n;
}
