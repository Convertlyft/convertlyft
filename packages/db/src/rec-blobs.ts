import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import type { PgDriver } from './driver';
import { retentionCutoff } from './replay';
import type { ReplayObjectStore } from './replay-store';

/** CVL-627: off the event loop; a quality-9 pass on a new sheet must not stall the instance's other requests. */
const brotli = promisify(brotliCompress);

/**
 * CVL-627 review (#2002): a brotli call holds its encoder (~30 MB at quality 9) from the moment it is made, so memory
 * follows the calls in flight, not the 4 threadpool workers. After a site ships new CSS, every concurrent first upload
 * misses `known` for the same new hash. So one compress per workspace:hash per instance (the burst shares it), and at
 * most BROTLI_SLOTS at once; a freed slot passes straight to the next waiter, so the cap never slips.
 */
const BROTLI_SLOTS = 2;
let running = 0;
const waiting: Array<() => void> = [];
const inFlight = new Map<string, Promise<Buffer>>();
async function compressSheet(key: string, css: string): Promise<Buffer> {
  const shared = inFlight.get(key);
  if (shared) return shared;
  const work = (async () => {
    if (running < BROTLI_SLOTS) running += 1;
    else await new Promise<void>((take) => waiting.push(take));
    try {
      return await brotli(Buffer.from(css, 'utf8'), { params: { [constants.BROTLI_PARAM_QUALITY]: 9, [constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_TEXT } });
    } finally {
      const next = waiting.shift();
      if (next) next(); else running -= 1;
    }
  })().finally(() => inFlight.delete(key));
  inFlight.set(key, work);
  return work;
}

/**
 * CVL-384 S3 — STYLESHEETS STORED ONCE PER WORKSPACE.
 *
 * The recorder (vendored clarity-js) sends a page's inline `<style>` text, and
 * every StyleSheetUpdate's cssRules, in full on every page load: on an
 * inline-CSS-heavy site that is a quarter of the replay bytes. At ingest, after
 * the rescrub, each such string of REC_BLOB_MIN_CHARS or more is stored once at
 * `assets/<ws>/blob/<sha256>.css.br` and swapped for a marker STRING at the
 * same array position, so clarity's back-references (data/token.ts point at
 * positions) and the decoder's "STYLE value is the node's last token" rule are
 * untouched. The reader (apps/web/replay-object.mjs restoreRecBlobs) puts the
 * same string back before the player sees anything.
 *
 * ONLY CSS. Text nodes and attributes (iframe `srcdoc` can hold names and
 * addresses) are never touched. The server computes every hash; no client can
 * name a blob. Blobs are per workspace: workspace erase already deletes
 * `assets/<ws>/`, and the rows cascade with the workspace (0373). CSS holds
 * no shopper data, so shopper redact leaves them.
 */

export const REC_BLOB_MIN_CHARS = 512;
/** The swapped-in token: \u0001 never starts real CSS (the recorder trims it). Mirrored in replay-object.mjs. */
export const REC_BLOB_MARKER = '\u0001cvl-css:';
/** CVL-499 S4: the tag names a sheet the server holds by its marker; a reference is exactly this, nothing else. */
const REC_BLOB_REF = /^\u0001cvl-css:([0-9a-f]{64})$/;
/** CVL-499 S4: at most this many references in one upload (a page's sheets are a few dozen at most). */
export const REC_BLOB_REFS_MAX = 50;
/** last_ref_at is bumped at most once a day, so a popular sheet costs one write a day, not thousands. */
const BUMP_AFTER_MS = 86_400_000;
/** A blob outlives the newest recording that could reference it by this margin. */
const SWEEP_MARGIN_DAYS = 7;

const EVENT_DISCOVER = 5;
const EVENT_MUTATION = 6;
const EVENT_SNAPSHOT = 43;
const EVENT_STYLESHEET_UPDATE = 46;

export function recBlobPath(workspaceId: string, hash: string): string {
  return `assets/${workspaceId}/blob/${hash}.css.br`;
}

const sha256 = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex');

/**
 * One DOM event's tokens, grouped into nodes exactly as clarity-decode's layout
 * decoder does (a number after a non-number starts a node); for a STYLE node,
 * the index of its last token. A tag reached through a back-reference is read
 * through it. Only a raw string is ever a candidate.
 */
function styleValueIndexes(tokens: unknown[]): number[] {
  const out: number[] = [];
  let start = -1;
  let tagAt = -1;
  const close = (end: number) => {
    if (start < 0 || tagAt < 0 || end <= tagAt) return;
    const t = tokens[tagAt];
    const tag = typeof t === 'string' ? t : Array.isArray(t) && typeof t[0] === 'number' ? tokens[t[0]] : null;
    if (typeof tag === 'string' && tag.split('~')[0] === 'STYLE') out.push(end);
  };
  let lastWasNumber = false;
  for (let i = 2; i < tokens.length; i++) {
    const isNumber = typeof tokens[i] === 'number';
    if (isNumber && !lastWasNumber) {
      close(i - 1);
      start = i;
      tagAt = -1;
    } else if (!isNumber && lastWasNumber) {
      tagAt = i;
    }
    lastWasNumber = isNumber;
  }
  close(tokens.length - 1);
  return out;
}

/**
 * The positions of one event that hold CSS text: a StyleSheetUpdate's rules, and a STYLE node's text in a
 * Discover / Mutation / Snapshot. CVL-386: the rescrub leaves these alone (rec-ingest.ts); CVL-384 S3: the big ones
 * become blobs. Any other position is page text or an attribute.
 */
export function cssValueIndexes(event: unknown[]): number[] {
  const type = event[1];
  if (type === EVENT_STYLESHEET_UPDATE) return [4];
  if (type === EVENT_DISCOVER || type === EVENT_MUTATION || type === EVENT_SNAPSHOT) return styleValueIndexes(event);
  return [];
}

/**
 * CVL-499 S4: the blobs an upload names by marker at its CSS positions, or null when one is not a well-formed marker
 * or there are more than REC_BLOB_REFS_MAX (refused before any lookup). A marker anywhere else is page text.
 */
export function recBlobRefs(upload: { a: unknown[]; p?: unknown[] }): string[] | null {
  const refs = new Set<string>();
  let named = 0;
  for (const list of [upload.a, upload.p ?? []]) {
    for (const event of list) {
      if (!Array.isArray(event)) continue;
      for (const i of cssValueIndexes(event)) {
        const v = event[i];
        if (typeof v !== 'string' || !v.startsWith(REC_BLOB_MARKER)) continue;
        const m = REC_BLOB_REF.exec(v);
        if (!m || ++named > REC_BLOB_REFS_MAX) return null;
        refs.add(m[1]!);
      }
    }
  }
  return [...refs];
}

/**
 * CVL-499 S4: of `hashes`, the ones THIS workspace does not hold (never whether another does); the ones it holds have
 * their last_ref_at moved, as storeRecBlobs moves it, so a sheet still named is never swept.
 */
export async function missingRecBlobs(driver: PgDriver, workspaceId: string, hashes: string[], now: Date = new Date()): Promise<string[]> {
  if (hashes.length === 0) return [];
  const known = new Map(
    (await driver.query<{ hash: string; last_ref_at: string }>(
      'select hash, last_ref_at::text as last_ref_at from replay_blobs where workspace_id = $1 and hash = any($2::text[])',
      [workspaceId, hashes],
    )).map((r) => [r.hash, new Date(r.last_ref_at).getTime()]),
  );
  const stale = hashes.filter((h) => known.has(h) && now.getTime() - known.get(h)! > BUMP_AFTER_MS);
  if (stale.length > 0) {
    await driver.exec('update replay_blobs set last_ref_at = $3::timestamptz where workspace_id = $1 and hash = any($2::text[])', [workspaceId, stale, now.toISOString()]);
  }
  return hashes.filter((h) => !known.has(h));
}

/**
 * The upload with every big stylesheet swapped for its marker, and the sheets by hash.
 * The input is not changed.
 */
export function extractRecBlobs<U extends { a: unknown[]; p?: unknown[] }>(upload: U): { upload: U; blobs: Map<string, string> } {
  const blobs = new Map<string, string>();
  const swap = (event: unknown[], i: number): void => {
    const css = event[i];
    if (typeof css !== 'string' || css.length < REC_BLOB_MIN_CHARS || css.startsWith(REC_BLOB_MARKER)) return;
    const hash = sha256(css);
    blobs.set(hash, css);
    event[i] = REC_BLOB_MARKER + hash;
  };
  const events = (list: unknown[] | undefined) =>
    list?.map((raw) => {
      if (!Array.isArray(raw)) return raw;
      const at = cssValueIndexes(raw);
      if (at.length === 0) return raw;
      const event = [...raw];
      for (const i of at) swap(event, i);
      return event;
    });
  const out = { ...upload, a: events(upload.a)!, ...(upload.p ? { p: events(upload.p) } : {}) };
  return { upload: out, blobs };
}

/**
 * Every blob in the bucket and on record BEFORE the upload naming it is written: a reader never
 * meets a marker whose sheet was not stored. A row already there is not rewritten; its
 * last_ref_at moves at most once a day. Any failure throws, and the upload is not stored.
 */
export async function storeRecBlobs(driver: PgDriver, store: ReplayObjectStore, workspaceId: string, blobs: Map<string, string>, now: Date = new Date()): Promise<void> {
  if (blobs.size === 0) return;
  const hashes = [...blobs.keys()];
  const known = new Map(
    (await driver.query<{ hash: string; last_ref_at: string }>(
      'select hash, last_ref_at::text as last_ref_at from replay_blobs where workspace_id = $1 and hash = any($2::text[])',
      [workspaceId, hashes],
    )).map((r) => [r.hash, new Date(r.last_ref_at).getTime()]),
  );
  for (const hash of hashes) {
    if (known.has(hash)) continue;
    const css = blobs.get(hash)!;
    const body = await compressSheet(`${workspaceId}:${hash}`, css);
    await store.put(recBlobPath(workspaceId, hash), new Uint8Array(body), 'application/octet-stream');
    await driver.exec(
      `insert into replay_blobs (workspace_id, hash, bytes, last_ref_at) values ($1, $2, $3, $4::timestamptz)
       on conflict (workspace_id, hash) do update set last_ref_at = greatest(replay_blobs.last_ref_at, excluded.last_ref_at)`,
      [workspaceId, hash, Buffer.byteLength(css, 'utf8'), now.toISOString()],
    );
  }
  const stale = hashes.filter((h) => known.has(h) && now.getTime() - known.get(h)! > BUMP_AFTER_MS);
  if (stale.length > 0) {
    await driver.exec('update replay_blobs set last_ref_at = $3::timestamptz where workspace_id = $1 and hash = any($2::text[])', [workspaceId, stale, now.toISOString()]);
  }
}

/**
 * Blobs no recording inside retention can name: last referenced before the retention cutoff
 * minus SWEEP_MARGIN_DAYS. The object goes first, then the row (a row is what names the object).
 */
export async function sweepRecBlobs(driver: PgDriver, store: ReplayObjectStore, now: Date = new Date(), batch = 1000): Promise<number> {
  const cutoff = new Date(new Date(retentionCutoff(now)).getTime() - SWEEP_MARGIN_DAYS * 86_400_000).toISOString();
  let removed = 0;
  for (;;) {
    const rows = await driver.query<{ workspace_id: string; hash: string }>(
      'select workspace_id, hash from replay_blobs where last_ref_at < $1::timestamptz order by last_ref_at limit $2',
      [cutoff, batch],
    );
    if (rows.length === 0) return removed;
    await store.removeMany(rows.map((r) => recBlobPath(r.workspace_id, r.hash)));
    await driver.exec(
      `delete from replay_blobs b using unnest($1::uuid[], $2::text[]) as k(workspace_id, hash)
        where b.workspace_id = k.workspace_id and b.hash = k.hash and b.last_ref_at < $3::timestamptz`,
      [rows.map((r) => r.workspace_id), rows.map((r) => r.hash), cutoff],
    );
    removed += rows.length;
    if (rows.length < batch) return removed;
  }
}
