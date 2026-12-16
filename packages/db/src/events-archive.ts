import { createReadStream, createWriteStream } from 'node:fs';
import { stat, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { PgDriver } from './driver';
import type { ReplayObjectStore } from './replay-store';

/**
 * 0269 — THE EVENTS ARCHIVE (pricing spec §8.4b, owner 2026-10-11 "all in
 * Supabase"): events stay in Postgres partitions for a hot window; once the
 * database passes a SIZE trigger (~200 GB — a size, not a date), the nightly
 * job moves each partition older than the window to the same Storage bucket
 * — ONE GZIP JSONL OBJECT PER DAY, `events/<partition>/<YYYY-MM-DD>.jsonl.gz`
 * — records it in `events_archive`, and drops the partition.
 * `restorePartition` brings one back for a question that needs it, and the
 * job leaves a restored partition alone for RESTORE_HOLD_DAYS.
 *
 * PARTMAN DROPS NOTHING. Its retention (24 months, 0269) runs with
 * retention_keep_table = true (0015), so at 24 months a partition is
 * DETACHED, not dropped, and pg_inherits no longer lists it. A detached
 * partition is a candidate here like any other: `listEventsPartitions` reads
 * pg_class, and a detached one is re-attached (cvl_events_partition_attach)
 * so its rows are read through `events_v2` by the job's own role.
 *
 * THE HOT WINDOW IS 13 MONTHS, NOT THE SPEC'S 3-MONTH [ASSUMPTION]. The
 * readers measured on 2026-10-12 go further back than three months: the
 * summary's custom range and the paths read go to 366 days, the rollup
 * writer re-derives from raw rows and the parity gate compares the two, and
 * a session lookup has no bound at all. A 3-month window would have those
 * answer with holes and the rollup parity go red. Thirteen months keeps
 * every 366-day read whole; the spec's assumption is corrected here, not
 * silently. Measured on prod the same day: 2.9 GB in all, the largest
 * partition 65 MB — the trigger is years away, and the job's nightly size
 * reading is the number the Admin Portal and the owner will watch.
 *
 * NEVER A WHOLE OBJECT IN MEMORY. At the trigger a partition is gigabytes.
 * Each day is paged by keyset inside its own `received_at` range (the BRIN
 * on received_at makes a day range cheap), the rows stream through a gzip
 * into a temp file, and the file streams to the bucket; the restore streams
 * each day object back through a gunzip, line by line, in batches.
 *
 * THE BUCKET IS CHECKED BEFORE THE PARTITION GOES: every day object's size,
 * as the bucket reports it, has to be the bytes written. A mismatch keeps the
 * partition and the earlier archive row, and names the object.
 */

/** Archive only once the database is this big. */
export const EVENTS_ARCHIVE_TRIGGER_BYTES = 200 * 1024 ** 3;
/** Partitions whose month ended inside this window stay in Postgres. */
export const EVENTS_HOT_MONTHS = 13;
/** A restored partition stays in Postgres this long before the job archives it again. */
export const RESTORE_HOLD_DAYS = 30;
/** Objects live in the `replays` bucket under this prefix: the spec's "same Storage bucket". */
export const EVENTS_ARCHIVE_PREFIX = 'events/';
/** Rows read per page while writing a day, and inserted per statement while restoring. */
const BATCH = 20_000;

const PARTITION_RE = /^events_v2_p(\d{4})(\d{2})01$/;

export interface EventsPartition {
  name: string;
  /** YYYY-MM-DD, inclusive. */
  lower: string;
  /** YYYY-MM-DD, exclusive. */
  upper: string;
  bytes: number;
  /** false once partman's retention has detached it from events_v2. */
  attached: boolean;
}

/** One day's object, as `events_archive.objects` lists it. */
export interface DayObject {
  day: string;
  path: string;
  rows: number;
  bytes: number;
}

/** The month a partition name covers, or null when the name is not one of partman's. */
export function partitionBounds(name: string): { lower: string; upper: string } | null {
  const m = PARTITION_RE.exec(name);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  return { lower: isoDay(new Date(Date.UTC(y, mo - 1, 1))), upper: isoDay(new Date(Date.UTC(y, mo, 1))) };
}

const isoDay = (d: Date): string => d.toISOString().slice(0, 10);
const nextDay = (day: string): string => isoDay(new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000));

export const dayObjectPath = (partition: string, day: string): string => `${EVENTS_ARCHIVE_PREFIX}${partition}/${day}.jsonl.gz`;

export async function dbSizeBytes(db: PgDriver): Promise<number> {
  const rows = await db.query<{ bytes: string }>('select pg_database_size(current_database())::text as bytes');
  return Number(rows[0]?.bytes ?? 0);
}

/** The monthly partitions, attached to events_v2 or detached by partman's retention, oldest first, with their on-disk size. */
export async function listEventsPartitions(db: PgDriver): Promise<EventsPartition[]> {
  const rows = await db.query<{ name: string; bytes: string; attached: boolean }>(
    `select c.relname as name, pg_total_relation_size(c.oid)::text as bytes,
            exists (select 1 from pg_inherits i where i.inhrelid = c.oid and i.inhparent = 'public.events_v2'::regclass) as attached
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname ~ '^events_v2_p[0-9]{8}$'
      order by c.relname`,
  );
  return rows.flatMap((r) => {
    const b = partitionBounds(r.name);
    return b ? [{ name: r.name, lower: b.lower, upper: b.upper, bytes: Number(r.bytes), attached: r.attached }] : [];
  });
}

/** One day's rows as JSONL text, a page at a time, keyset on (received_at, event_id) inside the day. */
async function* dayLines(db: PgDriver, day: string, counted: (n: number) => void): AsyncGenerator<string> {
  const from = `${day}T00:00:00Z`;
  const to = `${nextDay(day)}T00:00:00Z`;
  let after: { at: string; id: string } | null = null;
  for (;;) {
    const page: Array<{ at: string; id: string; row: string }> = await db.query<{ at: string; id: string; row: string }>(
      `select received_at::text as at, event_id::text as id, row_to_json(e)::text as row
         from events_v2 e
        where received_at >= $1::timestamptz and received_at < $2::timestamptz
          and ($3::text is null or (received_at, event_id) > ($3::timestamptz, $4::uuid))
        order by received_at, event_id
        limit ${BATCH}`,
      [from, to, after?.at ?? null, after?.id ?? null],
    );
    if (page.length === 0) return;
    counted(page.length);
    yield `${page.map((r) => r.row).join('\n')}\n`;
    if (page.length < BATCH) return;
    const last = page[page.length - 1]!;
    after = { at: last.at, id: last.id };
  }
}

/** Gzip one day into a temp file and stream it to the bucket; null when the day had no rows. */
async function archiveDay(db: PgDriver, store: ReplayObjectStore, partition: string, day: string): Promise<DayObject | null> {
  const tmp = join(tmpdir(), `cvl-events-${partition}-${day}-${process.pid}-${Math.random().toString(36).slice(2)}.jsonl.gz`);
  let rows = 0;
  try {
    await pipeline(Readable.from(dayLines(db, day, (n) => { rows += n; })), createGzip(), createWriteStream(tmp));
    if (rows === 0) return null;
    const bytes = (await stat(tmp)).size;
    const path = dayObjectPath(partition, day);
    await store.putStream(path, createReadStream(tmp), bytes, 'application/gzip');
    return { day, path, rows, bytes };
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/** Write one partition's rows to Storage as one gzip JSONL object per day, record it, and drop the partition. */
export async function archivePartition(
  db: PgDriver,
  store: ReplayObjectStore,
  name: string,
  now: Date = new Date(),
): Promise<{ rows: number; bytes: number; objects: number }> {
  const bounds = partitionBounds(name);
  if (!bounds) throw new Error(`${name} is not an events partition`);
  const partition = (await listEventsPartitions(db)).find((p) => p.name === name);
  if (!partition) throw new Error(`${name} is not in Postgres`);
  // Detached by partman's retention: back onto events_v2 so the rows are read through the
  // parent, which is the table the job's role may read (cvl_events_partition_attach, 0269).
  if (!partition.attached) await db.query('select cvl_events_partition_attach($1)', [name]);
  const objects: DayObject[] = [];
  for (let day = bounds.lower; day < bounds.upper; day = nextDay(day)) {
    const object = await archiveDay(db, store, name, day);
    if (object) objects.push(object);
  }
  // The bucket has to hold every day whole before a row leaves Postgres.
  for (const o of objects) {
    const size = await store.size(o.path);
    if (size !== o.bytes) throw new Error(`${o.path} is ${size ?? 'missing'} bytes in the bucket, ${o.bytes} were written; the partition stays`);
  }
  const rows = objects.reduce((n, o) => n + o.rows, 0);
  const bytes = objects.reduce((n, o) => n + o.bytes, 0);
  await db.exec(
    `insert into events_archive (partition, lower_bound, upper_bound, rows, bytes, objects, archived_at, restored_at)
     values ($1, $2::date, $3::date, $4, $5, $6::jsonb, $7::timestamptz, null)
     on conflict (partition) do update
       set rows = excluded.rows, bytes = excluded.bytes, objects = excluded.objects,
           archived_at = excluded.archived_at, restored_at = null`,
    [name, bounds.lower, bounds.upper, rows, bytes, JSON.stringify(objects), now.toISOString()],
  );
  await db.query('select cvl_events_partition_drop($1, $2::interval)', [name, `${EVENTS_HOT_MONTHS} months`]);
  return { rows, bytes, objects: objects.length };
}

/**
 * Recreate a partition from its day objects, in day order, and load the rows back.
 *
 * It fails if `events_v2_default` holds rows for that month: Postgres refuses to
 * attach a partition whose range the default partition already has rows in
 * ("updated partition constraint for default partition would be violated"), and
 * those rows would have to be moved out of the default partition first.
 */
export async function restorePartition(db: PgDriver, store: ReplayObjectStore, name: string, now: Date = new Date()): Promise<{ rows: number }> {
  const [rec] = await db.query<{ objects: DayObject[] }>('select objects from events_archive where partition = $1', [name]);
  if (!rec) throw new Error(`${name} was never archived`);
  const objects = [...rec.objects].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  await db.query('select cvl_events_partition_attach($1)', [name]);
  let rows = 0;
  const insert = async (lines: string[]) => {
    // A day object written before 0449 has no first_touch_from_visitor key: populate would read it NULL, which the
    // NOT NULL column refuses, so the column's default sits under each row's own keys (CVL-442 S3).
    await db.exec(
      `insert into events_v2 select x.* from jsonb_array_elements($1::jsonb) r,
         lateral jsonb_populate_record(null::events_v2, '{"first_touch_from_visitor": false}'::jsonb || r) x on conflict do nothing`,
      [`[${lines.join(',')}]`],
    );
    rows += lines.length;
  };
  for (const o of objects) {
    const body = await store.getStream(o.path);
    if (body === null) throw new Error(`${o.path} is not in the bucket`);
    let pending: string[] = [];
    // pipeline, not .pipe(): a read that fails part way reaches the loop below as an error instead of
    // leaving readline waiting or the process crashing on an unhandled stream error (review).
    const gunzip = createGunzip();
    const piped = pipeline(body, gunzip);
    piped.catch(() => undefined); // the same error surfaces through the loop; this only keeps it handled
    for await (const line of createInterface({ input: gunzip, crlfDelay: Infinity })) {
      if (line === '') continue;
      pending.push(line);
      if (pending.length >= BATCH) {
        await insert(pending);
        pending = [];
      }
    }
    if (pending.length > 0) await insert(pending);
    await piped;
  }
  await db.exec('update events_archive set restored_at = $2::timestamptz where partition = $1', [name, now.toISOString()]);
  return { rows };
}

export interface ArchiveRunResult {
  db_bytes: number;
  trigger_bytes: number;
  over_trigger: boolean;
  hot_months: number;
  /** Partitions older than the hot window and in Postgres, attached or detached. */
  candidates: string[];
  /** Candidates restored inside the last RESTORE_HOLD_DAYS: left in Postgres this run. */
  held: string[];
  archived: string[];
  rows: number;
  bytes: number;
  failed: string[];
}

/**
 * The nightly run: read the size; past the trigger, archive every partition
 * older than the hot window (oldest first), each one wholly or not at all,
 * leaving a recently restored one where it is. `sizeBytes` is for tests; the
 * job reads the database.
 */
export async function runEventsArchive(
  db: PgDriver,
  store: ReplayObjectStore | null,
  opts: { now?: Date; sizeBytes?: number; triggerBytes?: number } = {},
): Promise<ArchiveRunResult> {
  const now = opts.now ?? new Date();
  const trigger = opts.triggerBytes ?? EVENTS_ARCHIVE_TRIGGER_BYTES;
  const size = opts.sizeBytes ?? (await dbSizeBytes(db));
  const cold = isoDay(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - EVENTS_HOT_MONTHS, 1)));
  const partitions = await listEventsPartitions(db);
  const candidates = partitions.filter((p) => p.upper <= cold).map((p) => p.name);
  const holdSince = new Date(now.getTime() - RESTORE_HOLD_DAYS * 86_400_000).toISOString();
  const recentlyRestored = new Set(
    (await db.query<{ partition: string }>('select partition from events_archive where restored_at is not null and restored_at > $1::timestamptz', [holdSince]))
      .map((r) => r.partition),
  );
  const out: ArchiveRunResult = {
    db_bytes: size, trigger_bytes: trigger, over_trigger: size > trigger, hot_months: EVENTS_HOT_MONTHS,
    candidates, held: candidates.filter((name) => recentlyRestored.has(name)), archived: [], rows: 0, bytes: 0, failed: [],
  };
  if (!out.over_trigger) return out;
  if (!store) {
    out.failed.push('no store (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY unset); nothing archived');
    return out;
  }
  for (const name of candidates) {
    if (recentlyRestored.has(name)) continue;
    try {
      const done = await archivePartition(db, store, name, now);
      out.archived.push(name);
      out.rows += done.rows;
      out.bytes += done.bytes;
    } catch (error) {
      out.failed.push(`${name}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  }
  return out;
}
