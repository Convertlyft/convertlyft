// CVL-582 S18: how a stored recording becomes what the players read, with no Node and no Storage in it, so the server
// (replay-object.mjs, bytes it read itself) and the dashboard (rec-signed.js, bytes it fetched through signed links)
// run the same code and play the same thing. Decoding stays with each caller: zlib on the server, DecompressionStream
// in the browser.

/** The SQL path serves at most this many chunks (`limit 300` in REPLAY_CHUNKS_SQL); the object path says the same. */
export const PLAYBACK_CHUNK_CAP = 300;
/** E4: at most this many /rec.js uploads are served for one recording. */
export const REC_UPLOAD_CAP = 2000;
/** CVL-384 S3: the marker ingest swaps a big stylesheet for (packages/db/src/rec-blobs.ts REC_BLOB_MARKER). */
export const REC_BLOB_MARKER = '\u0001cvl-css:';
export const REC_BLOB_HASH = /^[0-9a-f]{64}$/;

/**
 * 0269: a cvl-format recording's object, decoded, plus the chunks that arrived after the pack and are still rows
 * (the SQL answer's `chunks`, in chunk order); they play after the object's chunks until the nightly pack folds them in.
 * @param {unknown} packed the object's JSON
 * @param {Record<string, unknown>} meta the recording row the SQL path already read
 * @param {string[]} rows
 */
export function packedChunksToResponse(packed, meta, rows = []) {
  if (!packed || !Array.isArray(/** @type {any} */ (packed).chunks)) throw new Error('the object is not a packed recording');
  const all = /** @type {any} */ (packed).chunks.map((/** @type {any} */ c) => c.payload).concat(rows);
  const chunks = all.slice(0, PLAYBACK_CHUNK_CAP);
  // `chunk_limited` is said, not hidden: a silently shortened replay would be a lie about where the
  // visitor stopped. `from_storage` lets a reader tell the two paths apart in a log; `late_rows` says
  // how many chunks came from rows after the pack.
  return { chunks, meta: { ...(meta ?? {}), chunk_limited: all.length > PLAYBACK_CHUNK_CAP, from_storage: true, late_rows: rows.length } };
}

/** A rec1 pack's items, checked: `[{ name, upload }]`, names as the chunk files had. @param {unknown} items */
export function recPackItems(items) {
  if (!Array.isArray(items) || items.some((i) => typeof i?.name !== 'string' || !('upload' in i))) throw new Error('not a rec1 pack');
  return /** @type {Array<{ name: string; upload: unknown }>} */ (items);
}

/** @param {string} name */
const pageFolder = (name) => name.slice(0, name.lastIndexOf('/'));

/** @template T @param {() => T} f @returns {() => T} */
function once(f) {
  let done = false;
  /** @type {T} */
  let v;
  return () => {
    if (!done) {
      v = f();
      done = true;
    }
    return v;
  };
}

/**
 * CVL-473: the absolute time (ms) a page started, from the recorder's ClientTimestamp metric
 * (Clarity Metric.ClientTimestamp = 0) in a Metric event (type 0) `[time, 0, key, value, ...]`.
 * @param {any} upload
 * @returns {number | null}
 */
function clientTimestamp(upload) {
  for (const list of [upload?.a, upload?.p]) {
    if (!Array.isArray(list)) continue;
    for (const ev of list) {
      if (!Array.isArray(ev) || ev[1] !== 0) continue;
      for (let i = 2; i + 1 < ev.length; i += 2) if (ev[i] === 0 && typeof ev[i + 1] === 'number' && ev[i + 1] > 0) return ev[i + 1];
    }
  }
  return null;
}

/**
 * E4 (SPEED-SCALE-BUILD): a /rec.js recording (`format = 'rec1'`) as the player reads it: `uploads`, page by page in
 * the order the pages started, each page in sequence order; `chunks` is empty, so the previous player says it cannot
 * read it rather than guessing.
 * @param {Array<{ name: string; upload: () => unknown; created_at?: string }>} loose the loose chunk files, each decoded
 *   only when played (`created_at` is the storage list's, the start of a page whose first upload is missing)
 * @param {Record<string, unknown>} meta
 * @param {{ items?: Array<{ name: string; upload: unknown }> | null; error?: string }} [pack] the session's pack, read;
 *   chunks not in it (uploads after the pack) play too, each name once. `error`: a pack that could not be read, said in
 *   `meta.pack_error` while the loose chunks are served as before.
 */
export function assembleRecUploads(loose, meta, pack = {}) {
  /** @type {Map<string, () => any>} */
  const byName = new Map();
  for (const i of pack.items ?? []) byName.set(i.name, () => i.upload);
  /** @type {Map<string, number>} CVL-473: each page folder's earliest storage time, the fallback start. */
  const storedAt = new Map();
  for (const o of loose) {
    if (!byName.has(o.name)) byName.set(o.name, once(o.upload));
    const ms = Date.parse(o.created_at ?? '');
    const folder = pageFolder(o.name);
    if (Number.isFinite(ms) && ms < (storedAt.get(folder) ?? Infinity)) storedAt.set(folder, ms);
  }
  const byNameOrder = [...byName.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  // CVL-473: a folder is '<random page id>-<page number>' (a new random id per page load), so name
  // order is random. Pages play in the order they started: the ClientTimestamp metric in the page's
  // first upload, else its earliest storage time; a page with neither plays last, in name order.
  // Sequence names are zero-padded, so name order within a page is already sequence order.
  /** @type {Map<string, number>} */
  const startOf = new Map();
  for (const name of byNameOrder) {
    const folder = pageFolder(name);
    if (startOf.has(folder)) continue;
    const head = byName.get(`${folder}/000001.json.gz`);
    let start = null;
    try {
      start = head ? clientTimestamp(head()) : null;
    } catch {
      start = null;
    }
    startOf.set(folder, start ?? storedAt.get(folder) ?? Infinity);
  }
  const sorted = byNameOrder
    .map((name, i) => ({ name, i, start: /** @type {number} */ (startOf.get(pageFolder(name))) }))
    .sort((a, b) => (a.start === b.start ? a.i - b.i : a.start < b.start ? -1 : 1))
    .map((x) => x.name);
  const uploads = sorted.slice(0, REC_UPLOAD_CAP).map((name) => /** @type {() => any} */ (byName.get(name))());
  return {
    format: 'rec1',
    chunks: [],
    uploads,
    meta: {
      ...(meta ?? {}), from_storage: true, upload_limited: sorted.length > REC_UPLOAD_CAP,
      ...(pack.items ? { packed: true } : {}), ...(pack.error ? { pack_error: pack.error } : {}),
    },
  };
}

/** @param {Array<{ a?: unknown[]; p?: unknown[] }>} uploads @returns {Array<[unknown[], number, string]>} each marker: its event, index, hash */
function markerSpots(uploads) {
  /** @type {Array<[unknown[], number, string]>} */
  const spots = [];
  for (const u of uploads) {
    for (const list of [u?.a, u?.p]) {
      if (!Array.isArray(list)) continue;
      for (const event of list) {
        if (!Array.isArray(event)) continue;
        for (let i = 2; i < event.length; i++) {
          const t = event[i];
          if (typeof t === 'string' && t.startsWith(REC_BLOB_MARKER)) spots.push([event, i, t.slice(REC_BLOB_MARKER.length)]);
        }
      }
    }
  }
  return spots;
}

/** The stored stylesheets these uploads name, each once; changes nothing. @param {Array<{ a?: unknown[]; p?: unknown[] }>} uploads */
export const recBlobHashes = (uploads) => [...new Set(markerSpots(uploads).map((s) => s[2]))];

/**
 * Put every stored stylesheet back where ingest left its marker, in place, so the player gets the
 * uploads exactly as recorded. Markers sit only as strings inside `a`/`p` events. The sheets are
 * fetched in parallel through `fetchCss(hash)` (null when it is gone); a missing sheet becomes an
 * empty string and is counted, never left as a marker the page would render as text.
 * @param {Array<{ a?: unknown[]; p?: unknown[] }>} uploads
 * @param {(hash: string) => Promise<string | null>} fetchCss
 * @returns {Promise<{ restored: number; missing: string[] }>}
 */
export async function restoreRecBlobs(uploads, fetchCss) {
  const spots = markerSpots(uploads);
  if (spots.length === 0) return { restored: 0, missing: [] };
  const hashes = [...new Set(spots.map((s) => s[2]))];
  const css = new Map(await Promise.all(hashes.map(async (h) => /** @type {[string, string | null]} */ ([h, REC_BLOB_HASH.test(h) ? await fetchCss(h).catch(() => null) : null]))));
  const missing = hashes.filter((h) => css.get(h) == null);
  for (const [event, i, h] of spots) event[i] = css.get(h) ?? '';
  return { restored: spots.length, missing };
}
