import { createHash, randomBytes } from 'node:crypto';
import type { PgDriver } from './driver';
import { EVENTS_HOT_MONTHS } from './events-archive';
import { dayPathOf, eraseColdDay, readColdDay, type ColdDayMeta, type ColdRow } from './events-cold';
import { partitionOf, readManifest } from './events-export';
import type { ReplayObjectStore } from './replay-store';
import { refuseArchived } from '../../../apps/web/kpi-sql.mjs';

/**
 * CVL-582 S17c GATE 7: the one sentence (rollup-core-sql.mjs archivedLine) when [from, to] (from null: all time)
 * reaches a dropped (archived) month of `ws`, else null. For the operator flags that pick a past day (digest-cron
 * --date, insight-cron --to): they check before computing anything, rather than count that month as nothing.
 */
const dayBefore = (day: string, n: number) => new Date(Date.parse(day.slice(0, 10)) - n * 86_400_000).toISOString().slice(0, 10);
/** digest-cron --date=D reads D, its 7-day baseline and the week before it (the weekly edition): [D − 14 days, D]. */
export const digestReach = (date: string): [string, string] => [dayBefore(date, 14), date];
/** insight-cron --to=D: the rules' last 28 days and the window before it, with room: [D − 150 days, D]. */
export const insightReach = (to: string): [string, string] => [dayBefore(to, 150), to];

export async function archivedReach(db: PgDriver, ws: string, from: string | null, to: string | null): Promise<string | null> {
  try {
    await refuseArchived((sql: string, p: unknown[]) => db.query<Record<string, unknown>>(sql, p), ws, from, to);
    return null;
  } catch (error) {
    if ((error as { code?: string }).code === 'archived') return (error as Error).message;
    throw error;
  }
}

/**
 * CVL-582 S17c (owner B2, 2026-10-31): a site's events wherever they are. A month still in Postgres is read there (its
 * monthly partition, or the default one inside the hot window); a month S17b dropped is read from the cold archive, only
 * the chunks whose time range (and, for a subject, whose bloom) can hold what is asked. A month past the hot window that
 * is in neither (no partition, no `dropped` registry row) throws ArchiveGap: never an empty answer for missing data.
 * Rows come in (received_at, event_id) order with received_at as UTC text with microseconds, as the archive keeps them.
 */
export class ArchiveGap extends Error {
  constructor(readonly site: string, readonly month: string) {
    super(`events of ${site} for ${month} are in neither Postgres nor the archive`);
    this.name = 'ArchiveGap';
  }
}

const PAGE = 10_000;
const monthOf = (iso: string) => iso.slice(0, 7);
const monthStart = (month: string) => `${month}-01T00:00:00.000Z`;
const nextMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 7);
};
const max = (a: string, b: string) => (Date.parse(a) >= Date.parse(b) ? a : b);
const min = (a: string, b: string) => (Date.parse(a) <= Date.parse(b) ? a : b);

/** A month's rows from Postgres in [from, to), keyset-paged; a subject's visitor or session ids when given. */
async function* sqlRows(db: PgDriver, site: string, from: string, to: string, subject: readonly string[] | null): AsyncGenerator<ColdRow> {
  let after: { at: string; id: string } | null = null;
  for (;;) {
    const page: Array<{ j: ColdRow; k_at: string; k_id: string }> = await db.query(
      `select to_jsonb(e) || jsonb_build_object('received_at', to_char(e.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) as j,
              e.received_at::text as k_at, e.event_id::text as k_id
         from events_v2 e
        where e.workspace_id = $1 and e.received_at >= $2::timestamptz and e.received_at < $3::timestamptz
          and ($4::timestamptz is null or (e.received_at, e.event_id::text) > ($4::timestamptz, $5::text))
          and ($6::text[] is null or e.visitor_id::text = any($6::text[]) or e.session_id = any($6::text[]))
        order by e.received_at, e.event_id::text
        limit ${PAGE}`,
      [site, from, to, after?.at ?? null, after?.id ?? null, subject]);
    for (const r of page) yield r.j;
    if (page.length < PAGE) return;
    after = { at: page[page.length - 1]!.k_at, id: page[page.length - 1]!.k_id };
  }
}

/**
 * @param from inclusive, to exclusive: ISO instants (received_at)
 * @param q.subject visitor or session ids: only their rows
 */
export async function* readEvents(
  db: PgDriver, store: ReplayObjectStore, site: string, from: string, to: string,
  q: { subject?: readonly string[]; now?: Date } = {},
): AsyncGenerator<ColdRow> {
  const now = q.now ?? new Date();
  const hot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - EVENTS_HOT_MONTHS, now.getUTCDate())).toISOString();
  const subject = q.subject?.length ? [...q.subject] : null;
  for (let month = monthOf(from); Date.parse(monthStart(month)) < Date.parse(to); month = nextMonth(month)) {
    const lo = max(from, monthStart(month));
    const hi = min(to, monthStart(nextMonth(month)));
    const [reg] = await db.query<{ state: string; manifest_path: string | null; manifest_sha256: string | null }>(
      `select state, manifest_path, manifest_sha256 from events_archive_months where workspace_id = $1 and month = $2::date`, [site, `${month}-01`]);
    if (reg?.state === 'dropped') {
      if (!reg.manifest_path) continue; // the site had no events that month (rows = 0)
      const manifest = await readManifest(store, reg.manifest_path, reg.manifest_sha256);
      for (const day of manifest.days) {
        if (`${day.day}T23:59:59.999999Z` < lo || `${day.day}T00:00:00.000000Z` >= hi) continue;
        // ponytail: the whole day object on the first chunk asked for; a byte-range GET when a day outgrows memory.
        let body: Buffer | null = null;
        const get = async (offset: number, length: number) => {
          if (!body) {
            const got = await store.get(dayPathOf(site, day));
            if (!got) throw new Error(`${dayPathOf(site, day)} is not in the bucket`);
            body = Buffer.from(got);
          }
          return body.subarray(offset, offset + length);
        };
        yield* readColdDay(get, day, { from: lo, to: hi, ...(subject ? { subject } : {}) });
      }
      continue;
    }
    if (Date.parse(monthStart(nextMonth(month))) <= Date.parse(hot)) {
      const [p] = await db.query<{ ok: boolean }>('select to_regclass($1) is not null as ok', [`public.${partitionOf(month)}`]);
      if (!p?.ok) throw new ArchiveGap(site, month);
    }
    yield* sqlRows(db, site, lo, hi, subject);
  }
}

/** Unnamed objects in a month's folder younger than this are left: they may be a concurrent erase's, not yet named. */
export const COLD_ORPHAN_GRACE_MS = 60 * 60_000;

/**
 * CVL-582 S17c (owner B2): a shopper's events erased from the cold archive too. Queued by the shopper erase as owed work
 * (erase_owed kind 'events_cold', shopify-shopper.ts eraseShopper) and run by erase-owed-sweep as cvl_cron (0525).
 * EVERY archived month of the site with a manifest, whatever its state (review #1836: an exported or verified month is
 * dropped later on a verify from before the erase, and a restored one can be dropped again): each day whose blooms can
 * hold one of `ids` (visitor or session ids) is rewritten without their rows (eraseColdDay) under a name of this run's
 * own, a new manifest names the month's days, and the registry moves to it (path, sha256, rows) only if it still names
 * the manifest this run read. Two runs at once (the hourly sweep and an operator's --audit run): the second's move
 * changes no row, so it throws and its item stays owed for a retry on the new month; its objects are orphans.
 * Deleted: what the move replaced, at once; and any object the registry's manifest does not name that is older than
 * COLD_ORPHAN_GRACE_MS (a dead or losing run's), never a younger one (another run's about to be named). Safe to re-run.
 */
export async function eraseColdSubject(
  db: PgDriver, store: ReplayObjectStore, site: string, ids: readonly string[],
  opts: { now?: Date; graceMs?: number } = {},
): Promise<{ removed: number; months: number }> {
  const now = opts.now ?? new Date();
  const grace = opts.graceMs ?? COLD_ORPHAN_GRACE_MS;
  const run = randomBytes(4).toString('hex');
  const months = await db.query<{ month: string; manifest_path: string | null; manifest_sha256: string | null }>(
    `select to_char(month, 'YYYY-MM') as month, manifest_path, manifest_sha256 from events_archive_months
      where workspace_id = $1 order by month`, [site]);
  let removed = 0;
  for (const reg of months) {
    if (reg.manifest_path && ids.length) {
      const m = await readManifest(store, reg.manifest_path, reg.manifest_sha256);
      const generation = (m.generation ?? 0) + 1;
      const days: ColdDayMeta[] = [];
      let gone = 0;
      /** This run's own new objects, and when it wrote the first: a run that cannot move the registry removes them. */
      const mine: string[] = [];
      let firstPut = 0;
      const putMine = async (path: string, body: Uint8Array, type: string) => {
        firstPut ||= Date.now();
        mine.push(path);
        await store.put(path, body, type);
      };
      // Review #1836 r3: ANY failure before the registry names this run's files (a day the winner already deleted, a
      // Storage error) removes them: they were made from a manifest that may still hold a subject another run erased.
      let named = false;
      try {
        for (const d of m.days) {
          const path = dayPathOf(site, d);
          let body: Buffer | null = null;
          const get = async (offset: number, length: number) => {
            if (!body) {
              const got = await store.get(path);
              if (!got) throw new Error(`${path} is not in the bucket`);
              body = Buffer.from(got);
            }
            return body.subarray(offset, offset + length);
          };
          const out = await eraseColdDay(get, d, ids);
          if (out.removed === 0) {
            days.push(d);
            continue;
          }
          gone += out.removed;
          if (!out.body || !out.meta) continue; // every row of the day was theirs: the day goes
          const next = `events/${site}/${m.month}/${d.day.slice(8, 10)}.e${generation}-${run}.jsonl.gz`;
          await putMine(next, new Uint8Array(out.body), 'application/gzip');
          days.push({ ...out.meta, path: next });
        }
        if (gone > 0) {
          const rows = m.rows - gone;
          let path: string | null = null;
          let digest: string | null = null;
          if (rows > 0) {
            const body = Buffer.from(JSON.stringify({ ...m, rows, days, generation, erased_at: now.toISOString() }));
            path = `events/${site}/${m.month}/manifest.e${generation}-${run}.json`;
            digest = createHash('sha256').update(body).digest('hex');
            await putMine(path, new Uint8Array(body), 'application/json');
          }
          // Review #1836 r2: past half the grace, another erase's orphan pass may already have taken this run's new objects
          // while the registry stayed put; moving to them now would point the month at nothing and delete the originals.
          if (firstPut && Date.now() - firstPut > grace / 2) {
            await store.removeMany(mine).catch(() => {});
            throw new Error(`events/${site}/${m.month}: this erase ran past half the orphan grace; left owed for a retry`);
          }
          // Review #1825 r2: the sha256 too. A re-export rewrites the same plain manifest.json; by path alone this move
          // would succeed onto a month the re-export changed (and whose days it may have removed).
          const moved = await db.query(`update events_archive_months set rows = $3, manifest_path = $4, manifest_sha256 = $5
                                          where workspace_id = $1 and month = $2::date and manifest_path = $6
                                            and manifest_sha256 is not distinct from $7 returning 1 as n`,
            [site, `${m.month}-01`, rows, path, digest, reg.manifest_path, reg.manifest_sha256]);
          if (moved.length !== 1) {
            // Review #1836 r2: this run's files were made from the manifest it read, which may still hold a subject the
            // winning run erased; they go now, not after the grace (a retry inside the hour would leave them for good).
            await store.removeMany(mine);
            throw new Error(`events/${site}/${m.month}: the month changed under this erase (another erase or an export); left owed for a retry`);
          }
          named = true;
          removed += gone;
          // What this move replaced is named by nothing now: it goes at once.
          const kept = new Set([...(path ? [path] : []), ...days.map((d) => dayPathOf(site, d))]);
          const replaced = [reg.manifest_path, ...m.days.map((d) => dayPathOf(site, d))].filter((x) => !kept.has(x));
          if (replaced.length) await store.removeMany(replaced);
        }
      } catch (error) {
        if (!named) await store.removeMany(mine).catch(() => {});
        throw error;
      }
    }
    // Orphans: what the registry's manifest (read again now) does not name and no run is still writing.
    const [cur] = await db.query<{ manifest_path: string | null; manifest_sha256: string | null }>(
      `select manifest_path, manifest_sha256 from events_archive_months where workspace_id = $1 and month = $2::date`, [site, `${reg.month}-01`]);
    if (!cur) continue; // the site's archive was erased meanwhile (workspace erase): nothing of it to keep
    const named = new Set<string>();
    if (cur.manifest_path) {
      named.add(cur.manifest_path);
      for (const d of (await readManifest(store, cur.manifest_path, cur.manifest_sha256)).days) named.add(dayPathOf(site, d));
    }
    const old = Date.now() - grace;
    const stale = (await store.listEntries(`events/${site}/${reg.month}/`))
      .filter((e) => e.path.startsWith(`events/${site}/${reg.month}/`) && !named.has(e.path) && Date.parse(e.createdAt ?? '') <= old)
      .map((e) => e.path);
    if (stale.length) await store.removeMany(stale);
  }
  return { removed, months: months.length };
}
