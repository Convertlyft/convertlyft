import type { PgDriver } from './driver';

/**
 * CVL-965 — THE WEEKLY SIZE CHECK (owner 17 Nov; the ops alerter's `db_size_weekly` rule). It reads the catalog and
 * changes nothing. A rebuild (REINDEX CONCURRENTLY) is the owner's go.
 *
 * 1. INDEXES THAT HAVE OUTGROWN THEIR TABLE. An index that is rewritten all day keeps the room its old entries had.
 *    The case that started this (17 Nov): rollup_hour's three indexes were 3,290 MiB together on a table of 2,555 MiB
 *    (1.28×), twelve days after a rebuild had taken the biggest from 1,570 to 962 MB. No one of them was over the
 *    line alone (the biggest was about the size of the table), so a table's indexes are judged TOGETHER.
 *    Listed: the tables whose indexes together are over BLOAT_FACTOR × the table, most index bytes first, each with
 *    its biggest index (the one a rebuild would start with).
 *      indexes  pg_relation_size of each index of the table, added up;
 *      table    pg_table_size of the table, so its TOAST counts. A partition's indexes are set against their own
 *               partition; the partitioned parents hold nothing and never reach the floor.
 *    A table whose indexes together are under BLOAT_MIN_INDEX_BYTES is left out: an empty table's 8 kB index is
 *    "over" by arithmetic alone. The pg_ schemas are left out; every other schema is read, the provider's own
 *    (storage) included. This is a ratio of sizes, not a measure of empty pages: a table with many indexes can be
 *    over the line with nothing to win back, and the message says only what the catalog says.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *    whole size (rows, TOAST, indexes) is kept on every alerter run marker (ops-alerter.ts, GROWTH_MARKER_KEY) and
 *    set against the marker of 7 days before. Over GROWTH_MAX_BYTES_A_WEEK, the line says so.
 *
 * Either one makes the message; it carries both. With neither, nothing is said that week.
 */
export const BLOAT_FACTOR = 1.25;
export const BLOAT_MIN_INDEX_BYTES = 64 * 2 ** 20;
export const BLOAT_TOP = 10;
export const GROWTH_TABLE = { schema: 'corpus', name: 'blobs' } as const;
export const GROWTH_MAX_BYTES_A_WEEK = 2 ** 30;
export const GROWTH_MARKER_KEY = 'corpus_blobs_bytes';
export const SIZE_CHECK_EVERY_MINUTES = 7 * 24 * 60;

/** One table and its indexes taken together. */
export interface TableIndexes {
  table: string;
  tableBytes: number;
  indexBytes: number;
  indexes: number;
  biggest: string;
  biggestBytes: number;
}

/** The watched table's size now, and what the alerter's marker of a week before said (null: no such marker yet). */
export interface Growth {
  bytes: number;
  base: { bytes: number; at: string } | null;
}

type Reader = Pick<PgDriver, 'query'>;

/** Every table whose indexes together are `minBytes` or more: its size, theirs added up, and the biggest one. */
export async function indexSizes(db: Reader, minBytes = BLOAT_MIN_INDEX_BYTES): Promise<TableIndexes[]> {
  return (await db.query<{ on_table: string; table_bytes: string; index_bytes: string; indexes: number; biggest: string; biggest_bytes: string }>(
    `select format('%I.%I', n.nspname, tc.relname) as on_table, pg_table_size(tc.oid)::bigint as table_bytes,
            sum(pg_relation_size(i.indexrelid))::bigint as index_bytes, count(*)::int as indexes,
            (array_agg(ic.relname::text order by pg_relation_size(i.indexrelid) desc, ic.relname))[1] as biggest,
            max(pg_relation_size(i.indexrelid))::bigint as biggest_bytes
       from pg_index i
       join pg_class ic on ic.oid = i.indexrelid
       join pg_class tc on tc.oid = i.indrelid
       join pg_namespace n on n.oid = tc.relnamespace
      where n.nspname !~ '^pg_'
      group by n.nspname, tc.relname, tc.oid
     having sum(pg_relation_size(i.indexrelid)) >= $1::bigint
      order by 1`, [minBytes])).map((r) => ({
    table: r.on_table, tableBytes: Number(r.table_bytes), indexBytes: Number(r.index_bytes), indexes: Number(r.indexes), biggest: r.biggest, biggestBytes: Number(r.biggest_bytes),
  }));
}

/** The ones over the line (indexes together more than BLOAT_FACTOR × the table), most index bytes first. */
export function bloated(sizes: TableIndexes[]): TableIndexes[] {
  return sizes.filter((s) => s.indexBytes > BLOAT_FACTOR * s.tableBytes).sort((a, b) => b.indexBytes - a.indexBytes || a.table.localeCompare(b.table));
}

const mib = (bytes: number) => `${Math.round(bytes / 2 ** 20).toLocaleString('en-US')} MiB`;

/** How many tables are over, then the BLOAT_TOP biggest, one a line. The ratio is rounded down. */
export function bloatText(over: TableIndexes[]): string {
  if (!over.length) return `No table has indexes over ${BLOAT_FACTOR}× its own size.`;
  const one = over.length === 1;
  return [
    `${one ? '1 table has' : `${over.length} tables have`} indexes over ${BLOAT_FACTOR}× ${one ? 'its' : 'their'} own size${over.length > BLOAT_TOP ? `; the ${BLOAT_TOP} biggest` : ''}:`,
    ...over.slice(0, BLOAT_TOP).map((s) => `${s.table}: ${s.indexes} index${s.indexes === 1 ? '' : 'es'}, ${mib(s.indexBytes)} together, ${s.tableBytes
      ? `${(Math.floor((s.indexBytes / s.tableBytes) * 100) / 100).toFixed(2)}× the table (${mib(s.tableBytes)})`
      : 'the table is empty'}. Biggest: ${s.biggest}, ${mib(s.biggestBytes)}`),
  ].join('\n');
}

/**
 * The watched table's whole size now; null when it is not there. Found by name in the catalog, never by a regclass
 * cast, so a role with no right on the schema still reads it.
 */
export async function watchedTableBytes(db: Reader): Promise<number | null> {
  const [r] = await db.query<{ bytes: string | null }>(
    `select pg_total_relation_size(c.oid)::bigint as bytes from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relname = $2`, [GROWTH_TABLE.schema, GROWTH_TABLE.name]);
  return r?.bytes == null ? null : Number(r.bytes);
}

export const grewTooMuch = (g: Growth | null) => Boolean(g?.base && g.bytes - g.base.bytes > GROWTH_MAX_BYTES_A_WEEK);

/** The table's line: its size, the change since the older marker, and whether that is over the weekly line. */
export function growthText(g: Growth): string {
  const name = `${GROWTH_TABLE.schema}.${GROWTH_TABLE.name}`;
  if (!g.base) return `${name}: ${mib(g.bytes)} (no size from a week ago yet).`;
  const grew = g.bytes - g.base.bytes;
  return `${name}: ${mib(g.bytes)}, ${grew < 0 ? '-' : '+'}${mib(Math.abs(grew))} since ${g.base.at.slice(0, 16).replace('T', ' ')}Z.${grewTooMuch(g) ? ` That is over ${mib(GROWTH_MAX_BYTES_A_WEEK)} in a week.` : ''}`;
}

/** The table's size now against the newest alerter marker that is at least a week old. */
export async function tableGrowth(db: Reader, now: Date): Promise<Growth | null> {
  const bytes = await watchedTableBytes(db);
  if (bytes === null) return null;
  const [base] = await db.query<{ ran_at: string | Date; bytes: string }>(
    `select ran_at, counts->>'${GROWTH_MARKER_KEY}' as bytes from job_runs
      where job = 'ops-alerter' and counts ? '${GROWTH_MARKER_KEY}' and ran_at <= $1 order by ran_at desc limit 1`,
    [new Date(now.getTime() - SIZE_CHECK_EVERY_MINUTES * 60_000).toISOString()]);
  return { bytes, base: base ? { bytes: Number(base.bytes), at: new Date(base.ran_at).toISOString() } : null };
}

/** One alert for the whole database, or none: its text is the sizes as they stand at this reading. */
export async function weeklySizeHits(db: Reader, now: Date, minBytes = BLOAT_MIN_INDEX_BYTES): Promise<Array<{ subject: string; text: string }>> {
  const over = bloated(await indexSizes(db, minBytes));
  const growth = await tableGrowth(db, now);
  if (!over.length && !grewTooMuch(growth)) return [];
  return [{ subject: 'database', text: [bloatText(over), ...(growth ? [growthText(growth)] : []), 'This check only reads: nothing is changed.'].join('\n') }];
}
