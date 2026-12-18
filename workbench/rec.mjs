// Replays in the workbench: one visit's recording, read the way the product's /replay reads it (apps/web/server.mjs
// replay(), replay-object.mjs readRecObjects), for the player copied from the product (rec-player.html, rec-player.js).
//
// What it may read, and only on the server:
//   - the reader login says first whether the recording still plays (operator.recordings: playable, this site). A recording
//     past its 30 days or erased has no row, so it is never read from storage, whatever storage still holds.
//   - then the recording's own files in the private `replays` bucket: rec/<site>/<visit>/…, and the site's stored
//     stylesheets (assets/<site>/blob/<sha256>.css.br) the recording names. Nothing else, nothing written, nothing kept:
//     every answer is read fresh and sent with no-store.
// The storage key never leaves this process. It is CONVERTLYFT_SUPABASE_SERVICE_KEY with SUPABASE_URL (the names the
// product's own server reads); a key for one project is only ever sent to that project's address.
// Recordings are masked when they are made (the product's rec-scrub): typed text is never in them.
//
// The recorded page's own stylesheets, images and fonts reach the player through asset() (/api/replay/asset), as the
// product's proxy serves them (staging/api/replay/asset.mjs), by the product's own rules (replay-assets.mjs): public
// addresses only, pinned to the address checked, size and type bounded. A stylesheet the site stored is read from its
// stored copy; nothing is ever written. The token in the address is this workbench's own (a secret made when it starts).
import { randomBytes } from 'node:crypto';
import { gunzipSync, brotliDecompressSync } from 'node:zlib';
import { assetHeaders, fetchAsset, rewriteCss, sheetObjectPath, sheetPointerPath, signAssetToken, verifyAssetToken } from './replay-assets.mjs';
import { REC_BLOB_HASH, REC_UPLOAD_CAP, assembleRecUploads, recPackItems, restoreRecBlobs } from './rec-assemble.mjs';
import { isUuid, lit } from './db.js';

const PACK = 'pack.json.gz', PACK_BR = 'pack.json.br';
const MAX_BYTES = 256 * 1024 * 1024; // the product's REC_PACK_MAX_BYTES
const SESSION = /^[\w-]{1,100}$/;
const oops = (code, message) => Object.assign(new Error(message), { code });

/** Where the key may go: a project key (a JWT naming its project) only to https://<project>.supabase.co, any other key only over https. */
export function storageTarget(url, key) {
  if (!url || !key) return null;
  let u;
  try { u = new URL(url); } catch { return null; }
  let ref = null;
  try { ref = JSON.parse(Buffer.from(key.split('.')[1] ?? '', 'base64url').toString('utf8')).ref ?? null; } catch { ref = null; }
  if (ref) return u.protocol === 'https:' && u.host === `${ref}.supabase.co` ? u.origin : null;
  return u.protocol === 'https:' ? u.origin : null;
}

/**
 * @param {{ query: (sql: string, signal?: AbortSignal) => Promise<{ rows: any[] }> } | null} db the reader
 * @param {{ url?: string, key?: string, fetchImpl?: typeof fetch }} storage
 */
export function createRec(db, { url, key, fetchImpl = fetch, getAsset = fetchAsset } = {}) {
  const secret = randomBytes(32).toString('hex'); // the asset tokens' key: this process only, never written
  const origin = storageTarget(url, key);
  const headers = { Authorization: `Bearer ${key}`, apikey: key };
  const available = Boolean(db && origin);

  const call = async (path, init = {}, signal) => {
    const stop = AbortSignal.timeout(30000);
    return fetchImpl(`${origin}/storage/v1/${path}`, { ...init, headers: { ...headers, ...init.headers }, signal: signal ? AbortSignal.any([signal, stop]) : stop });
  };
  const bytes = async (path, signal) => {
    const r = await call(`object/replays/${path}`, {}, signal);
    // Storage says a missing object with 404, or 400 carrying statusCode 404 (the product's replay-store missing()).
    if (r.status === 404 || (r.status === 400 && /"statusCode"\s*:\s*"?404"?/.test(await r.clone().text()))) return null;
    if (!r.ok) throw new Error(`storage answered ${r.status}`);
    return Buffer.from(await r.arrayBuffer());
  };
  /** Every object under the visit's folder: list-v2, flat, 1,000 a call by cursor (the product's listEntries). */
  async function list(prefix, signal) {
    const out = [];
    for (let cursor; ;) {
      const r = await call('object/list-v2/replays', { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prefix, limit: 1000, with_delimiter: false, ...(cursor ? { cursor } : {}) }) }, signal);
      if (!r.ok) throw new Error(`storage listing answered ${r.status}`);
      const body = await r.json();
      // list-v2 matches the prefix with LIKE (`_` is a wildcard): only names that really start with it are another
      // visit's never.
      for (const o of body.objects ?? []) if (o.name?.startsWith(prefix)) out.push({ path: o.name, createdAt: o.created_at ?? null });
      if (!body.hasNext || !body.nextCursor) return out;
      cursor = body.nextCursor;
    }
  }

  /** One visit's recording as the player takes it: { format: 'rec1', uploads, meta }. */
  async function recording(ws, session, signal) {
    if (!db) throw oops(503, 'This machine has no database credential, so recordings cannot be read.');
    if (!origin) throw oops(503, 'This machine has no storage key for recordings (CONVERTLYFT_SUPABASE_SERVICE_KEY with SUPABASE_URL), so they open in the Convertlyft app instead.');
    if (!isUuid(ws) || !SESSION.test(String(session))) throw oops(422, 'A recording is a site id and a visit id.');
    const r = await db.query(`select started_at, last_at, truncated from operator.recordings
      where workspace_id = ${lit(ws)} and session_id = ${lit(session)} and playable`, signal);
    if (!r.rows.length) throw oops(404, 'This visit has no recording that plays: it was never recorded, is older than 30 days, or was erased.');
    const meta = { ...r.rows[0], session_id: session };
    const prefix = `rec/${ws}/${session}/`;
    const entries = await list(prefix, signal);
    let packName = null, items = null, packError = null;
    const names = new Set(entries.map((e) => e.path.slice(prefix.length)));
    packName = names.has(PACK) ? PACK : names.has(PACK_BR) ? PACK_BR : null;
    if (packName) {
      try {
        const raw = await bytes(prefix + packName, signal);
        if (raw) items = recPackItems(JSON.parse((packName === PACK_BR ? brotliDecompressSync(raw, { maxOutputLength: MAX_BYTES }) : gunzipSync(raw, { maxOutputLength: MAX_BYTES })).toString('utf8')));
        else packError = 'pack listed but missing';
      } catch (e) {
        packError = `pack unreadable: ${e.message}`;
      }
    }
    const loose = entries.map((e) => ({ name: e.path.slice(prefix.length), createdAt: e.createdAt }))
      .filter((e) => /^[^/]+\/[^/]+$/.test(e.name)).slice(0, REC_UPLOAD_CAP);
    const read = await Promise.all(loose.map(async (o) => {
      const gz = await bytes(prefix + o.name, signal);
      if (!gz) throw new Error(`object ${o.name} listed but missing`);
      return { name: o.name, created_at: o.createdAt ?? undefined, upload: () => JSON.parse(gunzipSync(gz, { maxOutputLength: MAX_BYTES }).toString('utf8')) };
    }));
    if (!items && !read.length) throw oops(404, 'This recording has no stored pages yet.');
    const out = assembleRecUploads(read, meta, { items, ...(packError ? { error: packError } : {}) });
    const css = await restoreRecBlobs(out.uploads, async (hash) => {
      if (!REC_BLOB_HASH.test(hash)) return null;
      const br = await bytes(`assets/${ws}/blob/${hash}.css.br`, signal).catch(() => null);
      return br ? brotliDecompressSync(br).toString('utf8') : null;
    });
    if (css.missing.length) out.meta.missing_stylesheets = css.missing.length; // said: the page may look unstyled
    return { ...out, assetToken: signAssetToken(ws, secret) };
  }

  /** A stylesheet the site stored (the product's proxy keeps one per address), or null. Read only. */
  async function storedSheet(ws, target) {
    const pointer = await bytes(sheetPointerPath(ws, target));
    if (!pointer) return null;
    const { hash } = JSON.parse(pointer.toString('utf8'));
    const sheet = typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) ? await bytes(sheetObjectPath(ws, hash)) : null;
    return sheet ? sheet.toString('utf8') : null;
  }

  /** /api/replay/asset?ws=&t=&u=: one image, stylesheet or font of a recorded page, for the player. { status, headers, body } */
  async function asset(ask) {
    const ws = ask.get('ws') ?? '', token = ask.get('t') ?? '', target = ask.get('u') ?? '';
    const no = (status) => ({ status, headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }, body: '' });
    if (!isUuid(ws) || !target || target.length > 2048) return no(400);
    if (!verifyAssetToken(ws, token, secret)) return no(403);
    const proxyOf = (absolute) => `/api/replay/asset?${new URLSearchParams({ ws, t: token, u: absolute })}`;
    const css = origin ? await storedSheet(ws, target).catch(() => null) : null;
    if (css != null) return { status: 200, headers: assetHeaders('text/css; charset=utf-8', false), body: rewriteCss(css, target, proxyOf) };
    const got = await getAsset(target);
    if (!got) return no(404);
    if (got.kind === 'stylesheet') return { status: 200, headers: assetHeaders(got.type, false), body: rewriteCss(new TextDecoder().decode(got.body), got.finalUrl, proxyOf) };
    return { status: 200, headers: assetHeaders(got.type, false), body: Buffer.from(got.body) };
  }

  return { available, recording, asset };
}
