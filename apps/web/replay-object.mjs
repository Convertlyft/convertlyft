// 0269 — a legacy cvl recording packed into Supabase Storage (the retired cvl packer, CVL-582 S11),
// played back through the SAME shape the SQL path serves (REPLAY_CHUNKS_SQL in
// replay-sql.mjs): `chunks` as the payload strings in playback order, `meta` as
// the recording's row. Plain .mjs, vendored to staging with server.mjs.
import { createHmac } from 'node:crypto';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { REC_UPLOAD_CAP, assembleRecUploads, packedChunksToResponse, recPackItems } from './rec-assemble.mjs';

// CVL-582 S18: the transforms live in rec-assemble.mjs, shared with the dashboard's signed-link player.
export { PLAYBACK_CHUNK_CAP, REC_BLOB_MARKER, REC_UPLOAD_CAP, restoreRecBlobs } from './rec-assemble.mjs';

/**
 * @param {Uint8Array | Buffer} gz the object's bytes
 * @param {Record<string, unknown>} meta the recording row the SQL path already read
 * @param {string[]} rows payloads of chunks that arrived AFTER the pack and are still rows
 *   (the SQL answer's `chunks`, in chunk order); they play after the object's chunks until
 *   the nightly pack folds them in.
 */
export function packedReplayToResponse(gz, meta, rows = []) {
  return packedChunksToResponse(JSON.parse(gunzipSync(Buffer.from(gz)).toString('utf8')), meta, rows);
}

/**
 * The SQL answer served because the object could not be used, said to be that:
 * `from_storage: false` and the reason, so a player showing fewer chunks than
 * `chunk_count` is explained in the response rather than guessed at in a log.
 * @param {{ chunks?: string[]; meta?: Record<string, unknown> }} parsed the SQL answer
 * @param {string} reason
 */
/**
 * E4 (SPEED-SCALE-BUILD) — a recording made by /rec.js (`format = 'rec1'`): one
 * gzip object per upload under the session's prefix, named
 * `<page>/<seq>.json.gz`. Served as `uploads` (decoded, page by page, in
 * sequence order) for the player that reads this format (E6); `chunks` is empty,
 * so the previous player says it cannot read it rather than guessing.
 * @param {Array<{ name: string; gz: Uint8Array }>} objects
 * @param {Record<string, unknown>} meta
 */
/**
 * E12: the token that lets the sandboxed player (no cookies) fetch this workspace's recorded
 * assets through /api/replay/asset for an hour. The same HMAC packages/db/src/replay-assets.ts
 * verifies (a test holds the two together). Null with no secret: the player then loads assets
 * directly, as before.
 * @param {string} ws
 * @param {string | undefined} secret
 */
export function assetTokenFor(ws, secret, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!secret) return null;
  const exp = nowSeconds + 3600;
  const mac = createHmac('sha256', secret).update(`replay-asset.${ws}.${exp}`).digest('base64url');
  return `${exp}.${mac}`;
}

/** CVL-384 S2a: a finished rec1 recording packed into ONE object in its session folder (replay-sweep). CVL-582 S18
 *  (owner 1a): written gzip, so a browser can read it through a signed link; the brotli packs written before are read
 *  here (and served as bytes) until the night re-pack rewrites them. Both may sit in a folder for a moment (a re-pack
 *  that wrote its gzip and died before the delete); the gzip one holds everything the other did. */
export const REC_PACK_NAME = 'pack.json.gz';
export const REC_PACK_BR_NAME = 'pack.json.br';
/** The pack's own decoded ceiling: the largest recording measured was 140 MB raw (10-17). */
export const REC_PACK_MAX_BYTES = 256 * 1024 * 1024;

/**
 * E4 + CVL-582 S4: every upload object of a /rec.js recording, read through the ReplayObjectStore every other
 * reader uses (packages/db/src/replay-store.ts): its prefix holds one folder per page, each holding
 * `<seq>.json.gz`, plus the pack once one is made. Each object comes with its storage time (recUploadsToResponse
 * orders the pages by when they started, CVL-473). The store pages its listing, so a page with more than 1,000
 * uploads is read whole (the old reader asked for 1,000 and stopped); REC_UPLOAD_CAP still bounds the reads.
 * A pack that will not read leaves the loose files (packFailed, never tagged); a listed file that will not read
 * fails the whole read.
 * @param {Pick<import('../../packages/db/src/replay-store').ReplayObjectStore, 'get' | 'listEntries'>} store
 * @param {string} prefix the session folder, ending in `/`
 */
export async function readRecObjects(store, prefix) {
  const names = [];
  /** @type {Map<string, string | undefined>} */
  const createdAt = new Map();
  /** @type {Set<string>} */
  const packs = new Set();
  for (const entry of await store.listEntries(prefix)) {
    // Review #1760: never another recording's object, whatever the store answers (list-v2 prefixes are LIKE patterns).
    if (!entry.path.startsWith(prefix)) continue;
    const name = entry.path.slice(prefix.length);
    if (name === REC_PACK_NAME || name === REC_PACK_BR_NAME) packs.add(name);
    else if (/^[^/]+\/[^/]+$/.test(name)) {
      names.push(name);
      createdAt.set(name, entry.createdAt ?? undefined);
    }
  }
  const packName = packs.has(REC_PACK_NAME) ? REC_PACK_NAME : packs.has(REC_PACK_BR_NAME) ? REC_PACK_BR_NAME : null;
  const [pack, objects] = await Promise.all([
    packName
      ? store.get(prefix + packName).catch((/** @type {unknown} */ err) => {
        console.error(`/replay: pack ${prefix}${packName} unreadable (${err instanceof Error ? err.message : String(err)}); serving its loose chunks`);
        return null;
      })
      : null,
    Promise.all(
      names.slice(0, REC_UPLOAD_CAP).map(async (name) => {
        const gz = await store.get(prefix + name);
        if (!gz) throw new Error(`object ${name} listed but missing`);
        return { name, gz, created_at: createdAt.get(name) };
      }),
    ),
  ]);
  // CVL-442 S12: a listed pack that could not be read leaves only what the sweep did not delete; said, so it is never tagged.
  return { objects, pack, packName, packFailed: packName !== null && pack === null };
}

/** CVL-582 S18 (owner 2026-10-30): a signed replay link lives 15 minutes (replay-store.ts SIGNED_URL_MAX_SECONDS). */
export const REPLAY_LINK_SECONDS = 900;

/**
 * CVL-582 S18: links, not bytes, to one rec1 recording's objects: the same listing and prefix guard as readRecObjects,
 * then ONE batch sign. Null (the caller serves the bytes as today) when the recording's only pack is brotli (no browser
 * reads it until the night re-pack; next to a gzip pack it is ignored, as readRecObjects does), when the store cannot
 * sign, or when Storage would not sign every object.
 * @param {Pick<import('../../packages/db/src/replay-store').ReplayObjectStore, 'listEntries' | 'sign'>} store
 * @param {string} prefix the session folder, ending in `/`
 * @returns {Promise<{ pack: string | null; objects: Array<{ name: string; url: string; created_at?: string }>; expiresAt: string } | null>}
 */
export async function signRecObjects(store, prefix, nowMs = Date.now()) {
  if (!store.sign) return null;
  /** @type {Array<{ name: string; created_at?: string }>} */
  const loose = [];
  let pack = false;
  let br = false;
  for (const entry of await store.listEntries(prefix)) {
    if (!entry.path.startsWith(prefix)) continue;
    const name = entry.path.slice(prefix.length);
    if (name === REC_PACK_BR_NAME) br = true;
    else if (name === REC_PACK_NAME) pack = true;
    else if (/^[^/]+\/[^/]+$/.test(name)) loose.push({ name, created_at: entry.createdAt ?? undefined });
  }
  if (br && !pack) return null;
  const names = loose.slice(0, REC_UPLOAD_CAP);
  const paths = [...(pack ? [prefix + REC_PACK_NAME] : []), ...names.map((o) => prefix + o.name)];
  if (paths.length === 0) return null;
  const signed = await store.sign(paths, REPLAY_LINK_SECONDS);
  if (signed.length !== paths.length || signed.some((s, i) => !s.url || s.path !== paths[i])) return null;
  const at = pack ? 1 : 0;
  return {
    pack: pack ? /** @type {string} */ (signed[0]?.url) : null,
    objects: names.map((o, i) => ({ ...o, url: /** @type {string} */ (signed[i + at]?.url) })),
    expiresAt: new Date(nowMs + REPLAY_LINK_SECONDS * 1000).toISOString(),
  };
}

/**
 * @param {Uint8Array | Buffer} bytes the pack: `[{ name, upload }]`, names as the chunk files had
 * @param {string} name which pack it is: gzip (REC_PACK_NAME) or the brotli ones written before
 */
function readRecPack(bytes, name) {
  const raw = name === REC_PACK_BR_NAME
    ? brotliDecompressSync(Buffer.from(bytes), { maxOutputLength: REC_PACK_MAX_BYTES })
    : gunzipSync(Buffer.from(bytes), { maxOutputLength: REC_PACK_MAX_BYTES });
  return recPackItems(JSON.parse(raw.toString('utf8')));
}

/**
 * @param {Array<{ name: string; gz: Uint8Array; created_at?: string }>} objects the loose chunk files
 *   (`created_at` is the storage list's, the start of a page whose first upload is missing)
 * @param {Record<string, unknown>} meta
 * @param {Uint8Array | Buffer | null} [pack] the session's pack, when there is one (rec-assemble.mjs assembleRecUploads
 *   says how it and the loose chunks combine). A pack that cannot be read is skipped and said in `meta.pack_error`.
 * @param {string | null} [packName] which pack it is (readRecObjects says); the gzip one when not said
 */
export function recUploadsToResponse(objects, meta, pack = null, packName = null) {
  /** @type {{ items?: Array<{ name: string; upload: unknown }>; error?: string }} */
  const read = {};
  if (pack) {
    try {
      read.items = readRecPack(pack, packName ?? REC_PACK_NAME);
    } catch (err) {
      read.error = `pack unreadable: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  const loose = objects.map((o) => ({ name: o.name, created_at: o.created_at, upload: () => JSON.parse(gunzipSync(Buffer.from(o.gz)).toString('utf8')) }));
  return assembleRecUploads(loose, meta, read);
}

export function sqlAnswer(parsed, reason) {
  return { ...(parsed ?? {}), meta: { ...(parsed?.meta ?? {}), from_storage: false, reason } };
}

/**
 * F9: the fallback photo's cache headers. The ETag is the stored object and its capture time; a
 * versioned request (the URL carries the photo's version) may be kept a year, an unversioned one five
 * minutes. Private: a workspace's page photo is never stored by a shared cache.
 */
export function shotHeaders(storagePath, version, versioned) {
  const tag = createHmac('sha256', 'cvl-shot').update(`${storagePath}@${version}`).digest('base64url').slice(0, 22);
  return {
    ETag: `"${tag}"`,
    'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'private, max-age=300',
  };
}
