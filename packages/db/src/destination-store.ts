/**
 * The Destinations rows: where findings may go, and every attempt to send one.
 *
 * Migration `0134_destinations.sql` is the schema and its header carries the
 * reasoning. This module is the only thing that writes either table.
 *
 * WHAT IT NARROWS, AND WHY. `DestinationStore` declares the two methods these
 * functions genuinely call rather than demanding a full `PgDriver` — the same
 * choice `alerts.ts` makes and for the same reason: `apps/connect-server` binds
 * a driver deliberately WITHOUT `close()`, because that service does not own
 * the pool lifecycle, and demanding one here would force either a pretence or a
 * cast at every call site.
 *
 * EVERY WRITE IS SCOPED BY `workspace_id` IN THE `where` CLAUSE, not by the
 * caller having checked first. The role gate in `apps/connect-server/lib/authz.ts`
 * is the authorization; this is the second lock, and it is the one that makes a
 * route bug a no-op instead of a cross-tenant write. Each of the three
 * mutations answers `null` when nothing matched, so a caller cannot mistake
 * "not yours" for "done".
 */

import type { SkipCode, Threshold } from './destination-rules';

export interface DestinationStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
}

export type DestinationKind = 'slack' | 'webhook' | 'telegram' | 'email';
export type DeliveryReason = 'finding' | 'test' | 'sent_by_hand';
export type DeliveryOutcome = 'delivered' | 'failed' | 'skipped';

/** One `destinations` row, exactly as the column names spell it. The keys are
 *  the stored names deliberately — the same rule `alerts.ts` follows, so a page
 *  that re-reads after a write cannot see one row in two spellings. */
export interface DestinationRow {
  id: string;
  workspace_id: string;
  kind: DestinationKind;
  label: string;
  config: Record<string, unknown>;
  target_key: string;
  severity_threshold: Threshold;
  enabled: boolean;
  /** NULL means never attempted, which is not the same as attempted and quiet. */
  last_attempt_at: string | null;
  created_at: string;
  updated_at: string;
}

const COLUMNS = `id, workspace_id, kind, label, config, target_key,
                 severity_threshold, enabled, last_attempt_at, created_at, updated_at`;

export async function listDestinations(
  db: DestinationStore,
  workspaceId: string,
): Promise<DestinationRow[]> {
  return db.query<DestinationRow>(
    `select ${COLUMNS} from destinations where workspace_id = $1 order by created_at`,
    [workspaceId],
  );
}

export interface UpsertDestination {
  workspaceId: string;
  kind: DestinationKind;
  label: string;
  config: Record<string, unknown>;
  /** The row's identity within its kind — see 0134. Derived, never typed. */
  targetKey: string;
  severityThreshold?: Threshold;
  createdBy?: string | null;
}

/**
 * Add a destination, or update the one that is already pointed at the same
 * place.
 *
 * UPSERT RATHER THAN INSERT, and it is not a convenience. Two rows for one
 * address would deliver every finding twice forever, with the no-double-send
 * index unable to notice because it is keyed per destination. The unique key
 * `(workspace_id, kind, target_key)` is what makes that impossible, and this
 * function is what makes re-adding an address feel like editing it.
 *
 * THE DEFAULT IS THE CAUTIOUS ONE. A new channel that starts on "everything" is
 * a channel muted in a week, which is the failure §10b's rules section exists
 * to prevent. The threshold is only overwritten when a caller asks.
 */
export async function upsertDestination(
  db: DestinationStore,
  args: UpsertDestination,
): Promise<DestinationRow> {
  const rows = await db.query<DestinationRow>(
    `insert into destinations
       (workspace_id, kind, label, config, target_key, severity_threshold, created_by)
     values ($1, $2, $3, $4::jsonb, $5, coalesce($6, 'high_impact'), $7)
     on conflict (workspace_id, kind, target_key) do update
       set label = excluded.label,
           config = excluded.config,
           severity_threshold = coalesce($6, destinations.severity_threshold),
           updated_at = now()
     returning ${COLUMNS}`,
    [
      args.workspaceId,
      args.kind,
      args.label,
      JSON.stringify(args.config),
      args.targetKey,
      args.severityThreshold ?? null,
      args.createdBy ?? null,
    ],
  );
  return rows[0]!;
}

/** `null` when the row is not this workspace's — never an exception, and never
 *  a silent success. */
export async function setDestinationEnabled(
  db: DestinationStore,
  workspaceId: string,
  id: string,
  enabled: boolean,
): Promise<DestinationRow | null> {
  const rows = await db.query<DestinationRow>(
    `update destinations set enabled = $3, updated_at = now()
      where id = $2 and workspace_id = $1 returning ${COLUMNS}`,
    [workspaceId, id, enabled],
  );
  return rows[0] ?? null;
}

export async function setDestinationThreshold(
  db: DestinationStore,
  workspaceId: string,
  id: string,
  threshold: Threshold,
): Promise<DestinationRow | null> {
  const rows = await db.query<DestinationRow>(
    `update destinations set severity_threshold = $3, updated_at = now()
      where id = $2 and workspace_id = $1 returning ${COLUMNS}`,
    [workspaceId, id, threshold],
  );
  return rows[0] ?? null;
}

/** Removing a destination removes its log with it — `on delete cascade` in
 *  0134. That is the right reading: the log is a record of what THIS
 *  destination did, and an orphan row would name a place that no longer
 *  exists. */
export async function removeDestination(
  db: DestinationStore,
  workspaceId: string,
  id: string,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    'delete from destinations where id = $2 and workspace_id = $1 returning id',
    [workspaceId, id],
  );
  return rows.length > 0;
}

/* ------------------------------------------------------------------------- *
 * the log
 * ------------------------------------------------------------------------- */

export interface RecordDelivery {
  workspaceId: string;
  destinationId: string;
  reason: DeliveryReason;
  outcome: DeliveryOutcome;
  /** THE SENTENCE. Always. `not null` with a length check in the schema. */
  because: string;
  findingId?: string | null;
  stableKey?: string | null;
  dedupeBucket?: string | null;
  detail?: string | null;
  /** NULL when there was no answer at all. Never 0. */
  statusCode?: number | null;
  payloadVersion?: number;
  /** Which rule skipped it (0219). Only ever stored on a skipped row. */
  skipCode?: SkipCode | null;
}

/**
 * Write one attempt.
 *
 * `already_sent` IS A NORMAL ANSWER, NOT AN ERROR. The partial unique index is
 * the no-double-send contract, and hitting it means somebody else got there
 * first — which is exactly the outcome we wanted. Reporting it as a failure
 * would put a red row in the trust surface for the mechanism working.
 *
 * `on conflict do nothing` rather than catching an exception: on a driver that
 * wraps statements in an implicit transaction, a raised unique violation can
 * poison the surrounding block, and this call sits inside a delivery loop.
 */
export async function recordDelivery(
  db: DestinationStore,
  args: RecordDelivery,
): Promise<'recorded' | 'already_sent'> {
  const rows = await db.query<{ id: string }>(
    `insert into destination_deliveries
       (workspace_id, destination_id, finding_id, stable_key, reason, outcome,
        because, detail, status_code, dedupe_bucket, payload_version, skip_code)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, coalesce($11, 1), $12)
     on conflict do nothing
     returning id`,
    [
      args.workspaceId,
      args.destinationId,
      args.findingId ?? null,
      args.stableKey ?? null,
      args.reason,
      args.outcome,
      args.because,
      args.detail ?? null,
      args.statusCode ?? null,
      args.dedupeBucket ?? null,
      args.payloadVersion ?? null,
      args.outcome === 'skipped' ? args.skipCode ?? null : null,
    ],
  );
  if (rows.length === 0) return 'already_sent';
  // The destination's own "last attempted" clock. Kept on the row so a list
  // read needs no join, and so "never attempted" is a NULL a reader can see.
  await db.exec('update destinations set last_attempt_at = now() where id = $1', [
    args.destinationId,
  ]);
  return 'recorded';
}

export interface DeliveryLogRow {
  id: string;
  destination_id: string;
  destination_label: string;
  destination_kind: DestinationKind;
  finding_id: string | null;
  stable_key: string | null;
  reason: DeliveryReason;
  outcome: DeliveryOutcome;
  because: string;
  detail: string | null;
  status_code: number | null;
  attempted_at: string;
}

/**
 * The trust surface, newest first.
 *
 * IT JOINS THE DESTINATION'S LABEL AND NOT ITS CONFIG. A webhook's config holds
 * the capability URL; the log names the place in the owner's own words and
 * never carries the address. 0134 gives `destination_deliveries` no url column
 * for the same reason.
 */
export async function deliveryLog(
  db: DestinationStore,
  workspaceId: string,
  limit: number,
): Promise<DeliveryLogRow[]> {
  return db.query<DeliveryLogRow>(
    `select d.id, d.destination_id, dest.label as destination_label, dest.kind as destination_kind,
            d.finding_id, d.stable_key, d.reason, d.outcome, d.because, d.detail,
            d.status_code, d.attempted_at
       from destination_deliveries d
       join destinations dest on dest.id = d.destination_id
      where d.workspace_id = $1
      order by d.attempted_at desc, d.id desc
      limit $2`,
    [workspaceId, Math.max(1, Math.min(limit, 200))],
  );
}

/** The rule's own question: has this destination already had this message? */
export async function hasBeenDelivered(
  db: DestinationStore,
  destinationId: string,
  stableKey: string,
  dedupeBucket: string,
): Promise<boolean> {
  const rows = await db.query<{ one: number }>(
    `select 1 as one from destination_deliveries
      where destination_id = $1 and stable_key = $2 and dedupe_bucket = $3
        and outcome = 'delivered' and reason = 'finding'
      limit 1`,
    [destinationId, stableKey, dedupeBucket],
  );
  return rows.length > 0;
}

/**
 * How many findings actually REACHED this destination in the last rolling day.
 *
 * Delivered only. A skip reached nobody and a failure reached nobody, and
 * counting either would let a broken destination spend its own ceiling failing
 * — so the day a webhook comes back, the backlog would be silently capped by
 * the attempts that never arrived.
 */
export async function countDeliveredToday(
  db: DestinationStore,
  destinationId: string,
): Promise<number> {
  const rows = await db.query<{ n: string | number }>(
    `select count(*) as n from destination_deliveries
      where destination_id = $1 and outcome = 'delivered' and reason = 'finding'
        and attempted_at > now() - interval '1 day'`,
    [destinationId],
  );
  return Number(rows[0]?.n ?? 0);
}

export interface DestinationActivity {
  destination_id: string;
  /** NULL means NEVER ATTEMPTED — by anything, a rehearsal included. Not zero,
   *  and not a date. */
  last_attempt_at: string | null;
  /** ---- FINDINGS ONLY. `reason <> 'test'`, so a real finding and a finding a
   *  person sent by hand both count and a rehearsal never does. ---- */
  attempts: number;
  delivered: number;
  failed: number;
  skipped: number;
  /** ---- "Send test" only. Its payload is `SAMPLE_FINDING_PAYLOAD`, whose own
   *  body says it is an example and not a reading of the site. ---- */
  test_attempts: number;
  test_delivered: number;
  test_failed: number;
}

/**
 * What each destination has actually done — the numbers the room's honest
 * sentence is built from.
 *
 * THE `left join` IS THE POINT OF THIS QUERY. An inner join would drop every
 * destination that has never been attempted, and a room reading the result
 * would then have no row for them and render them as zero — merging the two
 * facts this product spends most of its effort keeping apart.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * AND A REHEARSAL IS NOT A FINDING
 * ─────────────────────────────────────────────────────────────────────────────
 * This query counted every row regardless of `reason`, so one press of "Send
 * test" made the card read **working** and **"One finding has gone to
 * #alerts."** Nothing had: the payload is `SAMPLE_FINDING_PAYLOAD`, and its own
 * first line says "Everything below is an example, not a reading of your site."
 * The delivery log built from the very same table already says "a test you
 * asked for" — so the distinction was in the data and was thrown away by the
 * counting rather than by any decision.
 *
 * `sent_by_hand` COUNTS AS A FINDING, because it is one: that path reads a real
 * `insights` row and delivers it. Only `test` is a rehearsal.
 *
 * `skipped` IS RETURNED RATHER THAN DERIVED. A room that computes it as
 * `attempts - delivered - failed` prints a zero the moment an outcome exists
 * that it has no word for.
 */
export async function destinationActivity(
  db: DestinationStore,
  workspaceId: string,
): Promise<DestinationActivity[]> {
  const rows = await db.query<{
    destination_id: string;
    last_attempt_at: string | null;
    attempts: string | number;
    delivered: string | number;
    failed: string | number;
    skipped: string | number;
    test_attempts: string | number;
    test_delivered: string | number;
    test_failed: string | number;
  }>(
    `select dest.id as destination_id,
            dest.last_attempt_at,
            count(*) filter (where d.id is not null and d.reason <> 'test') as attempts,
            count(*) filter (where d.reason <> 'test' and d.outcome = 'delivered') as delivered,
            count(*) filter (where d.reason <> 'test' and d.outcome = 'failed')    as failed,
            count(*) filter (where d.reason <> 'test' and d.outcome = 'skipped')   as skipped,
            count(*) filter (where d.reason = 'test') as test_attempts,
            count(*) filter (where d.reason = 'test' and d.outcome = 'delivered') as test_delivered,
            count(*) filter (where d.reason = 'test' and d.outcome = 'failed')    as test_failed
       from destinations dest
       left join destination_deliveries d on d.destination_id = dest.id
      where dest.workspace_id = $1
      group by dest.id, dest.last_attempt_at
      order by dest.created_at`,
    [workspaceId],
  );
  return rows.map((row) => ({
    destination_id: row.destination_id,
    last_attempt_at: row.last_attempt_at,
    attempts: Number(row.attempts),
    delivered: Number(row.delivered),
    failed: Number(row.failed),
    skipped: Number(row.skipped),
    test_attempts: Number(row.test_attempts),
    test_delivered: Number(row.test_delivered),
    test_failed: Number(row.test_failed),
  }));
}
