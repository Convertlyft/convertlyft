import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';

/**
 * 0269 — the object store replay recordings are packed into: the private
 * `replays` bucket in Supabase Storage, through the same raw REST calls the
 * screenshot capture already makes (scripts/heatmap-capture.ts) — no SDK, so
 * the one thing that authenticates the write is a header this file sets.
 *
 * The store is an interface so the pack job, the sweep and the events archive
 * are tested against `memoryReplayStore` without a bucket. Every failure is
 * thrown, never swallowed: the caller decides what a failed put or delete
 * means for the row (replay-pack.ts, replay.ts, events-archive.ts) — nothing
 * here can lose a recording quietly.
 *
 * `size` is how a caller checks the bucket holds an object WHOLE before the
 * rows or the partition behind it go: a HEAD, compared to the bytes written.
 */

export const REPLAYS_BUCKET = 'replays';

export interface ReplayObjectStore {
  put(path: string, body: Uint8Array, contentType: string): Promise<void>;
  /** A body streamed from disk — never held whole — with its length known up front. */
  putStream(path: string, body: Readable, bytes: number, contentType: string): Promise<void>;
  /** null when there is no such object. */
  get(path: string): Promise<Uint8Array | null>;
  /**
   * CVL-753: the object as the bucket holds it NOW, null when there is none. A plain `get` may be answered by Supabase's
   * CDN, which serves the copy from before an overwrite for up to 60 s (prod 4 Nov: a HIT dated 3 Nov for a pack
   * rewritten that night). For an object replaced in place: the pack a rewrite is built on, and the read-back of a write.
   */
  getFresh(path: string): Promise<Uint8Array | null>;
  /**
   * CVL-753 r2: what the bucket's own records say it holds (size and S3 etag), null when there is no object. Origin
   * metadata, never the CDN: on prod (4 Nov) a GET, and even a freshly signed link, came back a CDN HIT with the bytes
   * from before a rewrite, while this answered cf DYNAMIC with the new etag. How a write is checked (rec-pack-write.ts).
   */
  info(path: string): Promise<ObjectInfo | null>;
  /** The object as a stream, or null when there is no such object. */
  getStream(path: string): Promise<Readable | null>;
  /** The object's size as the bucket reports it, or null when there is no such object. */
  size(path: string): Promise<number | null>;
  /** A missing object is already removed, not an error. */
  remove(path: string): Promise<void>;
  /** Many objects in one call (Storage's bulk DELETE); a missing one is already removed. */
  removeMany(paths: string[]): Promise<void>;
  /** E5: every object under a prefix, at any depth, as full paths. */
  list(prefix: string): Promise<string[]>;
  /** CVL-582 S4: the same listing with each object's storage time (the /replay reader orders pages by it, CVL-473). */
  listEntries(prefix: string): Promise<ReplayObjectEntry[]>;
  /**
   * CVL-582 S18: short-lived links to these objects, one batch call per 1,000 (Storage's POST /object/sign/{bucket}).
   * Minted only AFTER the caller's own access check and only for that one recording's objects; `expiresIn` is at most
   * SIGNED_URL_MAX_SECONDS (owner: 15 minutes). One answer per path, in order; a path Storage would not sign carries
   * its error and no url. Optional: a store that cannot sign leaves the caller serving bytes as today.
   */
  sign?(paths: string[], expiresIn: number): Promise<SignedObject[]>;
}

/** CVL-582 S18: the owner's TTL for a signed replay link (2026-10-30): 15 minutes. */
export const SIGNED_URL_MAX_SECONDS = 900;
export interface SignedObject { path: string; url: string | null; error: string | null }
const signable = (expiresIn: number) => {
  if (!Number.isInteger(expiresIn) || expiresIn < 1 || expiresIn > SIGNED_URL_MAX_SECONDS) {
    throw new RangeError(`a signed link lives 1..${SIGNED_URL_MAX_SECONDS} s, not ${expiresIn}`);
  }
};

export interface ReplayObjectEntry { path: string; createdAt: string | null }
export interface ObjectInfo { size: number; etag: string }

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * other size. ponytail: if Storage changes it, every check over 16 MiB fails safe (put back, not stamped) until this moves.
 */
export const S3_PART_BYTES = 16 * 1024 * 1024;
/** The etag S3 gives `bytes` uploaded by Storage: its md5, or md5 of the parts' md5s + "-<parts>" past one part. */
export function s3Etag(bytes: Uint8Array): string {
  const md5 = (b: Uint8Array) => createHash('md5').update(b).digest();
  if (bytes.length <= S3_PART_BYTES) return md5(bytes).toString('hex');
  const parts: Buffer[] = [];
  for (let at = 0; at < bytes.length; at += S3_PART_BYTES) parts.push(md5(bytes.subarray(at, at + S3_PART_BYTES)));
  return `${md5(Buffer.concat(parts)).toString('hex')}-${parts.length}`;
}

export const STORAGE_TIMEOUT_MS = 120_000;

/**
 * CVL-1000: the reasons undici gives (in `cause.code`) when a request got no (complete) HTTP answer. The socket codes
 * are HTTP/1's; CVL-1000 follow-up (25 Nov, the first run with #2699's causes): production runs Node 26 (undici 8.12.4),
 * whose fetch speaks HTTP/2 to Storage, and every failure was an HTTP/2 stream reset (ERR_HTTP2_STREAM_ERROR, node's
 * http2) or an InformationalError (UND_ERR_INFO: in undici 8.12.4 a graceful GOAWAY, client-h2.js:97–102, and on an
 * ordinary request a stream closed or reset before or during the answer, client-h2.js:915, :1606, :1722).
 */
const CONNECTION_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_CLOSED', 'ERR_HTTP2_STREAM_ERROR', 'UND_ERR_INFO']);
/**
 * CVL-1000 (CVA-138, 24 Nov): a store call that got no answer — undici's TypeError "fetch failed" with one of those
 * codes in `cause` — while the storage gateway logged every request it received as 200. Tried once more inside the
 * run like a timeout, then deferred like a 502 or 504. Only a TypeError with such a cause: any other TypeError is a bug
 * of ours and fails at once. rec-pack.ts's BACK_OFF is not fed this: it reads messages and stops the whole run, and
 * one connection that got no answer is not the store struggling.
 */
export function isConnectionLevel(error: unknown): boolean {
  if (!(error instanceof TypeError)) return false;
  const code = (error as { cause?: { code?: unknown } | null }).cause?.code;
  return typeof code === 'string' && CONNECTION_CODES.has(code);
}

/** A gateway's answer, not the request's fault (CVL-490: Cloudflare's 520 in front of Storage, about 1 upload in 1,300). */
const GATEWAY = new Set([500, 502, 503, 504, 520, 521, 522, 523, 524]);

/** `bucket` is `replays` unless named: the same raw calls serve the private `reviews` bucket (CVL-519, 0489). */
export function supabaseReplayStore(opts: { url: string; serviceRoleKey: string; fetchImpl?: typeof fetch; retryDelaysMs?: number[]; timeoutMs?: number; bucket?: string }): ReplayObjectStore {
  const retryDelays = opts.retryDelaysMs ?? [1_000, 3_000];
  // CVL-513(c): a request lane sets its own, shorter bound (/api/replay/rec: every attempt and its retries inside the
  // function's limit); the crons keep the generous default.
  const timeoutMs = opts.timeoutMs ?? STORAGE_TIMEOUT_MS;
  // CVL-400: every Storage call ends by itself. Generous, because a pack upload or a stream read
  // runs inside it; the point is that a hung Storage never holds a cron or a request forever.
  const doFetch: typeof fetch = (input, init) => (opts.fetchImpl ?? fetch)(input, { signal: AbortSignal.timeout(timeoutMs), ...init });
  const bucketName = opts.bucket ?? REPLAYS_BUCKET;
  const bucket = `${opts.url.replace(/\/+$/, '')}/storage/v1/object/${bucketName}`;
  const base = `${bucket}/`;
  const auth = { apikey: opts.serviceRoleKey, authorization: `Bearer ${opts.serviceRoleKey}` };
  const said = async (res: Response): Promise<string> => `${res.status}: ${(await res.text()).slice(0, 200)}`;
  /**
   * "No such object" arrives two ways: a 404, or a 400 whose body is the
   * storage-api's not_found error, {"statusCode":"404","error":"not_found",...}.
   * The body is read off a clone so a caller can still quote it. A HEAD has no
   * body to read, so for it a 400 is taken as missing too — the direction that
   * refuses a delete (replay-pack.ts, events-archive.ts compare the size).
   */
  const missing = async (res: Response): Promise<boolean> => {
    if (res.status === 404) return true;
    if (res.status !== 400) return false;
    return /"statusCode"\s*:\s*"?404"?/.test(await res.clone().text());
  };
  const listEntries = async (prefix: string): Promise<ReplayObjectEntry[]> => {
    // CVL-582 S4: list-v2 without a delimiter is flat and recursive, 1,000 a call, paged by cursor: one call per
    // 1,000 objects, where the one-level list took one per folder. The request the GDPR erase makes
    // (gdpr-outside.ts listPrefix); prod 2026-10-29 answers full names and created_at.
    const listUrl = `${opts.url.replace(/\/+$/, '')}/storage/v1/object/list-v2/${bucketName}`;
    const p = prefix.endsWith('/') ? prefix : `${prefix}/`;
    const out: ReplayObjectEntry[] = [];
    for (let cursor: string | undefined; ;) {
      const res = await doFetch(listUrl, {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ prefix: p, limit: 1000, with_delimiter: false, ...(cursor ? { cursor } : {}) }),
      });
      if (!res.ok) throw new Error(`storage list ${await said(res)}`);
      const body = (await res.json()) as { objects?: Array<{ name?: string; created_at?: string | null }>; hasNext?: boolean; nextCursor?: string };
      // Review #1760: list-v2 matches the prefix with SQL LIKE, so `_` and `%` in it are wildcards (a rec1 session id may
      // hold `_`): `rec/w/s_b/` also answers `rec/w/sXb/…`. Only names that really start with the prefix are kept, or a
      // packer or the sweep would read and delete another recording's files.
      for (const o of body.objects ?? []) if (o.name?.startsWith(p)) out.push({ path: o.name, createdAt: o.created_at ?? null });
      if (!body.hasNext || !body.nextCursor) return out;
      cursor = body.nextCursor;
    }
  };
  return {
    async put(path, body, contentType) {
      // Same key, replaced in place: one object per recording. An upsert of a buffered body, so a gateway blip is sent
      // again (twice, after 1 s and 3 s); a 4xx is the request's own fault and throws at once.
      for (let attempt = 0; ; attempt += 1) {
        const res = await doFetch(base + path, { method: 'POST', headers: { ...auth, 'content-type': contentType, 'x-upsert': 'true' }, body });
        if (res.ok) return;
        if (!GATEWAY.has(res.status) || attempt >= retryDelays.length) throw new Error(`storage upload ${await said(res)}`);
        await res.body?.cancel();
        await new Promise((r) => setTimeout(r, retryDelays[attempt]));
      }
    },
    async putStream(path, body, bytes, contentType) {
      // undici streams the body as it is read; `duplex: 'half'` is what fetch requires for one.
      // (Cast: this file is compiled under the DOM lib too, whose RequestInit has no `duplex`.)
      const init = {
        method: 'POST',
        headers: { ...auth, 'content-type': contentType, 'content-length': String(bytes), 'x-upsert': 'true' },
        body: Readable.toWeb(body),
        duplex: 'half',
      } as unknown as RequestInit;
      // The body streams inside this call, so a flat timeout would cut a large upload (review): the
      // ceiling grows with the size — 120 s plus a second per 256 KB, a floor of 64 KB/s.
      const res = await doFetch(base + path, { ...init, signal: AbortSignal.timeout(timeoutMs + Math.ceil(bytes / 262_144) * 1000) });
      if (!res.ok) throw new Error(`storage upload ${await said(res)}`);
    },
    async get(path) {
      const res = await doFetch(base + path, { headers: auth });
      if (await missing(res)) return null;
      if (!res.ok) throw new Error(`storage read ${await said(res)}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async getFresh(path) {
      // A freshly signed link is a new cache key (Smart CDN keys each token apart), so the bucket itself answers it. On
      // prod (4 Nov) a plain GET, a nonce query and a no-cache header all stayed a CDN HIT; a new link was a MISS.
      const storage = `${opts.url.replace(/\/+$/, '')}/storage/v1`;
      const res = await doFetch(`${storage}/object/sign/${bucketName}/${path}`, {
        method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ expiresIn: 60 }),
      });
      if (await missing(res)) return null;
      if (!res.ok) throw new Error(`storage sign ${await said(res)}`);
      const { signedURL } = (await res.json()) as { signedURL?: string };
      if (!signedURL) throw new Error(`storage sign ${path}: no link`);
      // Answered unencoded, as the batch sign's (#1826 review).
      const got = await doFetch(encodeURI(`${storage}${signedURL}`));
      if (await missing(got)) return null;
      if (!got.ok) throw new Error(`storage read ${await said(got)}`);
      return new Uint8Array(await got.arrayBuffer());
    },
    async info(path) {
      // GET /object/info: the storage database's row, answered by Storage itself (cf DYNAMIC on prod, 4 Nov), service key only.
      const res = await doFetch(`${opts.url.replace(/\/+$/, '')}/storage/v1/object/info/${bucketName}/${path}`, { headers: auth });
      if (await missing(res)) return null;
      if (!res.ok) throw new Error(`storage info ${await said(res)}`);
      const row = (await res.json()) as { size?: unknown; etag?: unknown };
      const size = Number(row.size);
      const etag = typeof row.etag === 'string' ? row.etag.replace(/"/g, '') : '';
      if (!Number.isFinite(size) || !etag) throw new Error(`storage info ${path}: no size or etag`);
      return { size, etag };
    },
    async getStream(path) {
      // Only the wait for the answer is bounded: the caller reads the stream for as long as a whole day's
      // archive takes (events-archive restore), and a timeout on the body would cut it part way (review).
      const answered = new AbortController();
      const timer = setTimeout(() => answered.abort(new Error('storage read timed out before answering')), timeoutMs);
      const res = await (opts.fetchImpl ?? fetch)(base + path, { headers: auth, signal: answered.signal }).finally(() => clearTimeout(timer));
      if (await missing(res)) return null;
      if (!res.ok) throw new Error(`storage read ${await said(res)}`);
      return res.body ? Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream) : Readable.from([]);
    },
    async size(path) {
      const res = await doFetch(base + path, { method: 'HEAD', headers: auth });
      if (res.status === 404 || res.status === 400) return null;
      if (!res.ok) throw new Error(`storage head ${res.status}`);
      const n = Number(res.headers.get('content-length'));
      if (!Number.isFinite(n) || res.headers.get('content-length') === null) throw new Error(`storage head ${path}: no content-length`);
      return n;
    },
    async remove(path) {
      const res = await doFetch(base + path, { method: 'DELETE', headers: auth });
      if (!res.ok && !(await missing(res))) throw new Error(`storage delete ${await said(res)}`);
    },
    async removeMany(paths) {
      // DELETE /storage/v1/object/{bucket} with the object names, 1,000 a call (the API's ceiling).
      for (let i = 0; i < paths.length; i += 1000) {
        const res = await doFetch(bucket, { method: 'DELETE', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ prefixes: paths.slice(i, i + 1000) }) });
        if (!res.ok) throw new Error(`storage bulk delete ${await said(res)}`);
      }
    },
    list: async (prefix) => (await listEntries(prefix)).map((e) => e.path),
    listEntries,
    async sign(paths, expiresIn) {
      signable(expiresIn);
      const storage = `${opts.url.replace(/\/+$/, '')}/storage/v1`;
      const out: SignedObject[] = [];
      for (let i = 0; i < paths.length; i += 1000) {
        const batch = paths.slice(i, i + 1000);
        const res = await doFetch(`${storage}/object/sign/${bucketName}`, {
          method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify({ expiresIn, paths: batch }),
        });
        if (!res.ok) throw new Error(`storage sign ${await said(res)}`);
        const answers = (await res.json()) as Array<{ path?: string; signedURL?: string | null; error?: string | null }>;
        const byPath = new Map((Array.isArray(answers) ? answers : []).map((a) => [a.path, a]));
        for (const path of batch) {
          const a = byPath.get(path);
          // Storage answers the name unencoded (supabase-js encodeURI's it): a rec folder is encodeURIComponent(session), so
          // a raw `%2F` would be decoded on the fetch and the token would no longer match (#1826 review).
          out.push(a?.signedURL ? { path, url: encodeURI(`${storage}${a.signedURL}`), error: null } : { path, url: null, error: a?.error ?? 'not signed' });
        }
      }
      return out;
    },
  };
}

/** The store the Railway jobs build from their environment, or null when the two names are not set. */
export function replayStoreFromEnv(env: Record<string, string | undefined> = process.env, opts: { timeoutMs?: number } = {}): ReplayObjectStore | null {
  const url = env.SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? env.CONVERTLYFT_SUPABASE_SERVICE_KEY;
  return url && key ? supabaseReplayStore({ url, serviceRoleKey: key, timeoutMs: opts.timeoutMs }) : null;
}

/** In memory, for tests: the objects are readable so a test can open what was packed. */
export function memoryReplayStore(): ReplayObjectStore & { objects: Map<string, Uint8Array> } {
  const objects = new Map<string, Uint8Array>();
  const createdAt = new Map<string, string>();
  const stamp = (path: string) => { if (!createdAt.has(path)) createdAt.set(path, new Date().toISOString()); };
  return {
    objects,
    async put(path, body) { objects.set(path, body); stamp(path); },
    async putStream(path, body) {
      const parts: Buffer[] = [];
      for await (const part of body) parts.push(Buffer.isBuffer(part) ? part : Buffer.from(part as Uint8Array));
      objects.set(path, new Uint8Array(Buffer.concat(parts)));
      stamp(path);
    },
    async get(path) { return objects.get(path) ?? null; },
    async getFresh(path) { return objects.get(path) ?? null; },
    async info(path) { const b = objects.get(path); return b ? { size: b.length, etag: s3Etag(b) } : null; },
    async getStream(path) {
      const object = objects.get(path);
      return object ? Readable.from([Buffer.from(object)]) : null;
    },
    async size(path) { return objects.get(path)?.length ?? null; },
    async remove(path) { objects.delete(path); },
    async removeMany(paths) { for (const path of paths) objects.delete(path); },
    async list(prefix) { return [...objects.keys()].filter((k) => k.startsWith(prefix)); },
    async listEntries(prefix) { return [...objects.keys()].filter((k) => k.startsWith(prefix)).map((path) => ({ path, createdAt: createdAt.get(path) ?? null })); },
    async sign(paths, expiresIn) {
      signable(expiresIn);
      return paths.map((path) => (objects.has(path) ? { path, url: `memory://sign/${path}?expiresIn=${expiresIn}`, error: null } : { path, url: null, error: 'not_found' }));
    },
  };
}
