import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';

/**
 * [removed when published: a note that named a real site or a private business detail]
 * 54.6 MB gzip, 343 MB peak RSS). One site-day of events is JSONL in independently gzipped members of at most
 * COLD_CHUNK_ROWS rows; the members concatenated are still one valid gzip file, so any gunzip reads the whole day.
 * Each member has an index entry: its byte range, rows, first and last received_at, and a bloom filter of the visitor
 * and session ids in it. A read for a time range or a subject opens only the members that can hold it (one byte-range
 * GET each); an erase rewrites only the members that held the subject and keeps every other member byte for byte.
 *
 * Pure: the exporter (events-export.ts) does the reads and the writes; `get(offset, length)` is the byte range.
 * ponytail: a day is built in memory (≤ ~60 MB of gzip on the biggest measured day); stream members to a temp file if
 * a site-day ever passes a few hundred MB.
 */

export const COLD_CHUNK_ROWS = 10_000;
/** The bloom filter's false-positive rate: a non-subject chunk opened needlessly about once in a hundred. */
export const COLD_BLOOM_RATE = 0.01;

export interface ColdRow {
  event_id: string;
  received_at: string;
  visitor_id?: string | null;
  session_id?: string | null;
  [column: string]: unknown;
}
export interface Bloom { m: number; k: number; bits: string }
export interface ColdChunk { offset: number; length: number; rows: number; from: string; to: string; bloom: Bloom }
/** `path`: set once a shopper erase rewrote the day under a new name (S17c eraseColdSubject); else coldDayPath. */
export interface ColdDayMeta { day: string; rows: number; bytes: number; sha256: string; chunks: ColdChunk[]; path?: string }
export interface ColdDay { body: Buffer; meta: ColdDayMeta }
export type RangeGet = (offset: number, length: number) => Promise<Buffer>;

/** One site-day per object, under the site and its month: events/<site>/<YYYY-MM>/<DD>.jsonl.gz. */
export const coldDayPath = (site: string, day: string): string => `events/${site}/${day.slice(0, 7)}/${day.slice(8, 10)}.jsonl.gz`;
/** Where a manifest's day is: its own path after an erase rewrote it, else the day's name. */
export const dayPathOf = (site: string, meta: Pick<ColdDayMeta, 'day' | 'path'>): string => meta.path ?? coldDayPath(site, meta.day);

const positions = (b: { m: number; k: number }, id: string): number[] => {
  const h = createHash('sha256').update(id).digest();
  const h1 = h.readUInt32BE(0);
  const h2 = (h.readUInt32BE(4) | 1) >>> 0; // odd, and unsigned: `| 1` alone makes a signed 32-bit number
  return Array.from({ length: b.k }, (_, i) => (h1 + i * h2) % b.m);
};

/** A bloom filter sized for these ids at `rate`. */
export function bloomOf(ids: Iterable<string>, rate = COLD_BLOOM_RATE): Bloom {
  const set = new Set(ids);
  const n = Math.max(1, set.size);
  const m = Math.max(8, Math.ceil((-n * Math.log(rate)) / Math.LN2 ** 2));
  const k = Math.max(1, Math.round((m / n) * Math.LN2));
  const bits = new Uint8Array(Math.ceil(m / 8));
  for (const id of set) for (const p of positions({ m, k }, id)) bits[p >> 3]! |= 1 << (p & 7);
  return { m, k, bits: Buffer.from(bits).toString('base64') };
}

/** False only when the chunk certainly does not hold `id`. */
export function bloomHas(b: Bloom, id: string): boolean {
  const bits = Buffer.from(b.bits, 'base64');
  return positions(b, id).every((p) => (bits[p >> 3]! & (1 << (p & 7))) !== 0);
}

const idsOf = (rows: ColdRow[]) => rows.flatMap((r) => [r.visitor_id, r.session_id]).filter((x): x is string => typeof x === 'string' && x !== '');
const member = (rows: ColdRow[]) => gzipSync(`${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
const chunkOf = (rows: ColdRow[], offset: number, body: Buffer): ColdChunk => ({
  offset, length: body.length, rows: rows.length, from: rows[0]!.received_at, to: rows[rows.length - 1]!.received_at, bloom: bloomOf(idsOf(rows)),
});
const assemble = (day: string, parts: Array<{ rows: ColdRow[] | null; body: Buffer; chunk?: ColdChunk }>): ColdDay | null => {
  const chunks: ColdChunk[] = [];
  let offset = 0;
  let rows = 0;
  for (const p of parts) {
    chunks.push(p.chunk ? { ...p.chunk, offset } : chunkOf(p.rows!, offset, p.body));
    offset += p.body.length;
    rows += chunks[chunks.length - 1]!.rows;
  }
  if (!chunks.length) return null;
  const body = Buffer.concat(parts.map((p) => p.body));
  return { body, meta: { day, rows, bytes: body.length, sha256: createHash('sha256').update(body).digest('hex'), chunks } };
};

/** A site-day's rows (in received_at order) as one cold object and its index; null for a day with no rows. */
export async function encodeColdDay(rows: AsyncIterable<ColdRow>, day: string, chunkRows = COLD_CHUNK_ROWS): Promise<ColdDay | null> {
  const parts: Array<{ rows: ColdRow[]; body: Buffer }> = [];
  let open: ColdRow[] = [];
  for await (const r of rows) {
    open.push(r);
    if (open.length >= chunkRows) { parts.push({ rows: open, body: member(open) }); open = []; }
  }
  if (open.length) parts.push({ rows: open, body: member(open) });
  return assemble(day, parts);
}

const parse = (body: Buffer): ColdRow[] => gunzipSync(body).toString('utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as ColdRow);
const holds = (subject: ReadonlySet<string>, r: ColdRow) => (r.visitor_id != null && subject.has(r.visitor_id)) || (r.session_id != null && subject.has(r.session_id));

/**
 * The day's rows in order, filtered to [from, to) and to a subject's visitor or session ids when given; only the chunks
 * whose time range overlaps and whose bloom can hold the subject are fetched.
 */
export async function* readColdDay(get: RangeGet, meta: ColdDayMeta, q: { from?: string; to?: string; subject?: readonly string[] }): AsyncGenerator<ColdRow> {
  const subject = q.subject ? new Set(q.subject) : null;
  for (const c of meta.chunks) {
    if (q.from && c.to < q.from) continue;
    if (q.to && c.from >= q.to) continue;
    if (subject && ![...subject].some((id) => bloomHas(c.bloom, id))) continue;
    for (const r of parse(await get(c.offset, c.length))) {
      if (q.from && r.received_at < q.from) continue;
      if (q.to && r.received_at >= q.to) continue;
      if (subject && !holds(subject, r)) continue;
      yield r;
    }
  }
}

/**
 * The day without a subject's rows: only the chunks whose bloom can hold it are re-read and, when they did hold it,
 * re-encoded; every other chunk is kept byte for byte. Nothing removed: the day as it was. Everything removed: no object.
 */
export async function eraseColdDay(get: RangeGet, meta: ColdDayMeta, subjectIds: readonly string[]): Promise<{ removed: number; body: Buffer | null; meta: ColdDayMeta | null }> {
  const subject = new Set(subjectIds);
  const parts: Array<{ rows: ColdRow[] | null; body: Buffer; chunk?: ColdChunk }> = [];
  let removed = 0;
  for (const c of meta.chunks) {
    const body = await get(c.offset, c.length);
    if (![...subject].some((id) => bloomHas(c.bloom, id))) { parts.push({ rows: null, body, chunk: c }); continue; }
    const rows = parse(body);
    const kept = rows.filter((r) => !holds(subject, r));
    removed += rows.length - kept.length;
    if (kept.length === rows.length) parts.push({ rows: null, body, chunk: c });
    else if (kept.length) parts.push({ rows: kept, body: member(kept) });
  }
  if (removed === 0) return { removed, body: Buffer.concat(parts.map((p) => p.body)), meta };
  const out = assemble(meta.day, parts);
  return out ? { removed, body: out.body, meta: out.meta } : { removed, body: null, meta: null };
}
