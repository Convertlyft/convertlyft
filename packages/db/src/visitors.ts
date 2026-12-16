import { randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';

/** Find-or-create a visitor by anonymous id; returns the visitor row id. */
export async function findOrCreateVisitor(
  driver: PgDriver,
  workspaceId: string,
  anonymousId: string,
): Promise<string> {
  await driver.exec(
    `INSERT INTO visitors (id, workspace_id, anonymous_id, created_at)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (workspace_id, anonymous_id) DO NOTHING`,
    [randomUUID(), workspaceId, anonymousId, new Date().toISOString()],
  );
  const rows = await driver.query<{ id: string }>(
    'SELECT id FROM visitors WHERE workspace_id = $1 AND anonymous_id = $2',
    [workspaceId, anonymousId],
  );
  return rows[0]!.id;
}

/**
 * Resolve an anonymous id to its visitor row, FOLLOWING merges: a merged
 * (tombstone) row resolves to its canonical row so post-identify events
 * carrying the old anonymous id attach to the stitched visitor.
 */
export async function findVisitorByAnonymousId(
  driver: PgDriver,
  workspaceId: string,
  anonymousId: string,
): Promise<string | null> {
  const rows = await driver.query<{ id: string }>(
    'SELECT COALESCE(merged_into, id) AS id FROM visitors WHERE workspace_id = $1 AND anonymous_id = $2',
    [workspaceId, anonymousId],
  );
  return rows[0]?.id ?? null;
}

/**
 * Find-or-create an IDENTIFIED visitor by one identity column. The row's
 * anonymous_id is a namespaced placeholder on the create path; the insert is
 * conflict-tolerant so a concurrent create resolves to one row.
 */
async function findOrCreateIdentifiedVisitor(
  driver: PgDriver,
  workspaceId: string,
  column: 'identified_email' | 'external_id',
  value: string,
): Promise<string> {
  const found = await driver.query<{ id: string }>(
    `SELECT id FROM visitors WHERE workspace_id = $1 AND ${column} = $2`,
    [workspaceId, value],
  );
  if (found[0]) return found[0].id;
  const placeholder = column === 'identified_email' ? `email:${value}` : `ext:${value}`;
  await driver.exec(
    `INSERT INTO visitors (id, workspace_id, anonymous_id, ${column}, created_at)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (workspace_id, anonymous_id) DO NOTHING`,
    [randomUUID(), workspaceId, placeholder, value, new Date().toISOString()],
  );
  const rows = await driver.query<{ id: string }>(
    `SELECT id FROM visitors WHERE workspace_id = $1 AND ${column} = $2`,
    [workspaceId, value],
  );
  return rows[0]!.id;
}

/** Find-or-create an IDENTIFIED visitor by email (placeholder `email:<email>`). */
export function findOrCreateVisitorByEmail(
  driver: PgDriver,
  workspaceId: string,
  email: string,
): Promise<string> {
  return findOrCreateIdentifiedVisitor(driver, workspaceId, 'identified_email', email);
}

export async function visitorEmail(driver: PgDriver, visitorRowId: string): Promise<string | null> {
  const rows = await driver.query<{ email: string | null }>(
    'SELECT identified_email AS email FROM visitors WHERE id = $1',
    [visitorRowId],
  );
  return rows[0]?.email ?? null;
}

/**
 * S3: persist the first-touch snapshot, write-once — only a visitor with no
 * stored first_touch takes the write; later (different) snapshots are noise.
 * CVL-442 S3: true when the visitor now holds exactly this snapshot, so the
 * event's own copy is a duplicate the caller may drop. Compared as text: jsonb
 * `=` calls 1.0 and 1 equal, but each keeps its own digits.
 */
export async function setVisitorFirstTouch(
  driver: PgDriver,
  visitorRowId: string,
  firstTouch: Record<string, unknown>,
): Promise<boolean> {
  const rows = await driver.query<{ same: boolean | null }>(
    `WITH u AS (UPDATE visitors SET first_touch = $2 WHERE id = $1 AND first_touch IS NULL RETURNING first_touch)
     SELECT COALESCE((SELECT first_touch FROM u), (SELECT first_touch FROM visitors WHERE id = $1))::text = $2::jsonb::text AS same`,
    [visitorRowId, JSON.stringify(firstTouch)],
  );
  return rows[0]?.same === true;
}

/** S8: find-or-create an IDENTIFIED visitor by external id (placeholder `ext:<id>`). */
export function findOrCreateVisitorByExternalId(
  driver: PgDriver,
  workspaceId: string,
  externalId: string,
): Promise<string> {
  return findOrCreateIdentifiedVisitor(driver, workspaceId, 'external_id', externalId);
}

/** CVL-442 S3: a moved event (e) keeps its own first_touch: flagged, and the canonical row (c) holds a snapshot that is not
 *  the anonymous row's (a), compared as text (jsonb `=` calls 1.0 and 1 equal). */
const COPY_BACK = 'e.first_touch_from_visitor AND a.first_touch IS NOT NULL AND c.first_touch IS NOT NULL AND c.first_touch::text <> a.first_touch::text';

/** Shared merge transaction: fold anonymousRowId into canonicalId. */
async function mergeInto(
  driver: PgDriver,
  workspaceId: string,
  anonymousRowId: string,
  canonicalId: string,
): Promise<string> {
  if (anonymousRowId === canonicalId) return canonicalId; // placeholder case

  const anon = (
    await driver.query<{ mergedInto: string | null }>(
      'SELECT merged_into AS "mergedInto" FROM visitors WHERE id = $1',
      [anonymousRowId],
    )
  )[0];
  if (!anon || anon.mergedInto === canonicalId) return canonicalId;

  await driver.transaction(async (tx) => {
    // CVL-442 S3 review: both visitor rows are locked first (in id order, so two merges cannot deadlock),
    // so no ingest's setVisitorFirstTouch (an UPDATE on visitors, which waits on this lock) can give the
    // canonical row a snapshot between the events move below and the inherit after it.
    await tx.query('SELECT 1 FROM visitors WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [[anonymousRowId, canonicalId]]);
    // D2 (0302): the UTC days before today whose distinct-visitor counts the move changes are
    // marked for the rollup writer to re-derive, in this transaction, from the rows the update
    // itself touched. Today is re-derived by every run anyway, and leaving it out keeps merges on
    // one site from queueing on the same (site, today) mark.
    // K4 (prod parity 2026-10-16): the event rollups are written once per received_at slice, so the hours
    // already written kept the anonymous id's hash in their visitor sketches beside the canonical one. It is
    // swapped here, in the hours the moved events occurred in. ponytail: on a cut sketch (over SKETCH_K
    // visitors in that hour and row) the swapped-in hash may sit past the true k-th value, so that row's
    // estimate can be off slightly; re-derive the row from raw if that ever matters.
    // CVL-442 S3: a moved row flagged first_touch_from_visitor (0449: its first_touch is its visitor's) gets its
    // own copy back and loses the flag when the canonical row holds a different snapshot — it inherits this one
    // below only when it has none.
    await tx.exec(
      `WITH moved AS (
         UPDATE events_v2 e SET visitor_id = $1,
                properties = CASE WHEN ${COPY_BACK} THEN e.properties || jsonb_build_object('first_touch', a.first_touch) ELSE e.properties END,
                first_touch_from_visitor = CASE WHEN ${COPY_BACK} THEN false ELSE e.first_touch_from_visitor END
           FROM visitors a, visitors c
          WHERE a.id = $3 AND c.id = $1 AND e.workspace_id = $2 AND e.visitor_id = $3 RETURNING e.received_at, e.occurred_at
       ),
       swapped AS (
         UPDATE rollup_hour t SET ids = (
             SELECT array_agg(h ORDER BY h) FROM (
               SELECT DISTINCT CASE WHEN h = hashtextextended($3::uuid::text, 0) THEN hashtextextended($1::uuid::text, 0) ELSE h END h
               FROM unnest(t.ids) h ORDER BY 1 LIMIT 4096) z) -- 4096: rollup-core-sql.mjs SKETCH_K
          WHERE t.workspace_id = $2 AND t.grain IN ('path', 'country', 'heat_el_visitors')
            AND t.hour IN (SELECT DISTINCT date_trunc('hour', occurred_at AT TIME ZONE 'UTC') FROM moved)
            AND hashtextextended($3::uuid::text, 0) = ANY(t.ids)
         RETURNING 1
       ),
       -- CVL-839 P1b (0601): the same swap in the day rows of the moved events' local days, for the PRUNED moved hours
       -- only: no row of the visitor-sketch grains is left for the hour (one probe of rollup_hour_key per hour). On a kept
       -- day the hour's rows are there and swapped rewrites them, so 0572's trigger forgets the day's rows (every grain);
       -- an hour no sketch holds (internal-only events) has nothing to swap. An hour newer than 2 days is never pruned
       -- (P5 prunes past 180 days) but may not be written yet (the writer runs 5 minutes behind), so it is left out too.
       -- With no pruned hour, the EXISTS gate (evaluated once, before the join) keeps rollup_local_day from being read at
       -- all (review). Found by (workspace_id, hour): a moved hour's day row starts at most 26 hours before it and ends
       -- after it in the row's own zone (rollup_local_day_forget's test).
       pruned_hours AS (
         SELECT mh FROM (SELECT DISTINCT date_trunc('hour', occurred_at AT TIME ZONE 'UTC') mh FROM moved) m
          WHERE m.mh < (now() AT TIME ZONE 'UTC') - interval '2 days'
            AND NOT EXISTS (SELECT 1 FROM rollup_hour r WHERE r.workspace_id = $2
                              AND r.grain IN ('path', 'country', 'heat_el_visitors') AND r.hour = m.mh)
       ),
       -- ponytail: day sketches have no cap, so a pruned day costs every row of its 1-2 local days read with its ids; the
       -- [removed when published: a note that named a real site or a private business detail]
       swapped_days AS (
         UPDATE rollup_local_day d SET ids = (
             SELECT array_agg(h ORDER BY h) FROM (
               SELECT DISTINCT CASE WHEN h = hashtextextended($3::uuid::text, 0) THEN hashtextextended($1::uuid::text, 0) ELSE h END h
               FROM unnest(d.ids) h) z)
           FROM pruned_hours c
          WHERE EXISTS (SELECT 1 FROM pruned_hours)
            AND d.workspace_id = $2 AND d.grain IN ('path', 'country', 'heat_el_visitors')
            AND d.hour <= c.mh AND d.hour > c.mh - interval '26 hours'
            AND c.mh < (((((d.hour AT TIME ZONE 'UTC') AT TIME ZONE d.zone)::date + 1)::timestamp AT TIME ZONE d.zone) AT TIME ZONE 'UTC')
            AND hashtextextended($3::uuid::text, 0) = ANY(d.ids)
         RETURNING 1
       )
       INSERT INTO rollup_daily_dirty (workspace_id, day)
       SELECT DISTINCT $2::uuid, (received_at AT TIME ZONE 'UTC')::date FROM moved
       WHERE received_at < (now() AT TIME ZONE 'UTC')::date::timestamp AT TIME ZONE 'UTC'
       ON CONFLICT (workspace_id, day) DO UPDATE SET marked_at = clock_timestamp()`,
      [canonicalId, workspaceId, anonymousRowId],
    );
    // S3: the earlier identity's first_touch is authoritative — the canonical
    // row only inherits the merged row's snapshot when it has none of its own.
    await tx.exec(
      `UPDATE visitors c SET first_touch = a.first_touch
       FROM visitors a
       WHERE c.id = $1 AND a.id = $2 AND c.first_touch IS NULL AND a.first_touch IS NOT NULL`,
      [canonicalId, anonymousRowId],
    );
    await tx.exec('UPDATE visitors SET merged_into = $1 WHERE id = $2', [
      canonicalId,
      anonymousRowId,
    ]);
  });
  return canonicalId;
}

/**
 * Identity stitching (S6): merge an anonymous visitor row into the
 * canonical identified row for canonicalEmail. Idempotent; follows
 * merged_into; latest identify wins the pointer. Returns the canonical id.
 */
export async function mergeVisitor(
  driver: PgDriver,
  workspaceId: string,
  anonymousRowId: string,
  canonicalEmail: string,
): Promise<string> {
  const canonicalId = await findOrCreateVisitorByEmail(driver, workspaceId, canonicalEmail);
  return mergeInto(driver, workspaceId, anonymousRowId, canonicalId);
}

/** S8: same stitching as mergeVisitor, keyed by external id. */
export async function mergeVisitorByExternalId(
  driver: PgDriver,
  workspaceId: string,
  anonymousRowId: string,
  externalId: string,
): Promise<string> {
  const canonicalId = await findOrCreateVisitorByExternalId(driver, workspaceId, externalId);
  return mergeInto(driver, workspaceId, anonymousRowId, canonicalId);
}

/** S8: shallow-merge traits into the visitor (latest wins per key). Caller
 *  caps the object; jsonb || keeps existing keys not present in the patch. */
export async function applyVisitorTraits(
  driver: PgDriver,
  visitorRowId: string,
  traits: Record<string, unknown>,
): Promise<void> {
  await driver.exec(
    `UPDATE visitors SET traits = COALESCE(traits, '{}'::jsonb) || $2::jsonb WHERE id = $1`,
    [visitorRowId, JSON.stringify(traits)],
  );
}
