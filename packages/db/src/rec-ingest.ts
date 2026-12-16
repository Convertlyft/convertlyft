import { createHash } from 'node:crypto';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { PgDriver } from './driver';
import { scrubSource, scrubSrc, scrubText } from './rec-scrub';
import { scrubStyle } from './rec-scrub-style';
import { s3Etag, type ReplayObjectStore } from './replay-store';
import { INGEST_BODY_MAX_BYTES } from './ingest-caps';
import { cssValueIndexes, extractRecBlobs, missingRecBlobs, recBlobRefs, storeRecBlobs } from './rec-blobs';
import { recordingsCapped } from './usage-counters';

/**
 * E4 (SPEED-SCALE-BUILD) — storing what our recorder fork (`/rec.js`, vendored
 * clarity-js 0.8.71) uploads.
 *
 * ONE OBJECT PER UPLOAD, NO PER-CHUNK TRANSACTION. Each upload is gunzipped
 * (bounded), re-scrubbed with the recorder's own rules, and written to the
 * private `replays` bucket at `rec/<workspace>/<session>/<page>/<seq>.json.gz`.
 * Postgres sees one upsert per PAGE (the upload with sequence 1), never one per
 * chunk and never under an advisory lock: the recording row says the session
 * exists, which recorder format it is in, where its objects live, and how many
 * pages it holds. Old recordings (`format = 'cvl'`) stay in `replay_chunks`
 * and the 0269 pack until they age out.
 */

export const REC_FORMAT = 'rec1';
/** The compressed upload's ceiling: the ingest lanes' one shared number (#554). */
export const REC_MAX_UPLOAD_BYTES = INGEST_BODY_MAX_BYTES;
/** Decompressed ceiling per upload. The recorder's own buffer cap is 2 MB raw
 *  and gzip of page JSON runs 5-10x, so a real upload is far below this. */
export const REC_MAX_DECOMPRESSED_BYTES = 10 * 1024 * 1024;
/** Pages one session may hold before the server answers END. */
export const REC_MAX_PAGES_PER_SESSION = 200;
/** Uploads one recording may hold, across all its pages (0301, audit N1). The
 *  recorder sends at most one upload in flight, 100 ms to 30 s apart. */
export const REC_MAX_UPLOADS_PER_RECORDING = 2000;

export function recSessionPrefix(workspaceId: string, sessionId: string): string {
  return `rec/${workspaceId}/${encodeURIComponent(sessionId)}/`;
}

export function recObjectPath(workspaceId: string, sessionId: string, pageId: string, seq: number): string {
  return `${recSessionPrefix(workspaceId, sessionId)}${encodeURIComponent(pageId)}/${String(seq).padStart(6, '0')}.json.gz`;
}

export interface RecUpload {
  /** The envelope: [version, sequence, start, duration, projectId, userId, sessionId, pageNum, upload, end, platform, url]. */
  e: unknown[];
  /** Analysis events (clicks, scroll, input, errors, ...). */
  a: unknown[];
  /** Playback events (DOM, mutations, styles); absent while a page is lean. */
  p?: unknown[];
}

export type DecodeResult =
  | { ok: true; upload: RecUpload; seq: number; pageId: string; last: boolean; version: string }
  // CVL-780: `zlib` is zlib's error code when gunzip refused it (Z_BUF_ERROR = cut short; Z_DATA_ERROR = not gzip or altered).
  | { ok: false; status: 400 | 413; error: string; zlib?: string };

/**
 * Re-run the recorder's text rules on every string the upload carries. The
 * page already scrubbed them; this is the second, server-side pass the plan
 * asks for, so a bug or an old recorder in a browser cannot store what the
 * rules would have removed. Numbers and structure are untouched.
 *
 * One exception: an SVG geometry attribute (`d=M12.75 15.75 9 9 3 3`, `cx=12`) is kept as it is.
 * Its digit runs look like phone numbers to the phone rule, and masking them broke every icon in
 * replays. The exception cannot carry a phone number a person would read: the attribute name must
 * be one of SVG_GEOMETRY below, and the value must fit that attribute's number grammar (digits,
 * spaces, `. , + - e E %`; path command letters only for `d`; the six transform functions only for
 * `transform`). Any other letter, word or attribute goes through scrubText as before, so tel: and
 * whatsapp: links, `title=Call 050 …` and page text stay masked. The browser recorder has already
 * run the same rules on every string before upload; this only skips the second pass for geometry.
 */
const SVG_GEOMETRY = /^(d|points|viewBox|cx|cy|r|rx|ry|x|y|x1|x2|y1|y2|width|height|transform|offset|stroke-width|stroke-dasharray|stroke-dashoffset)=(.*)$/s;
const NUMBER_LIST = /^[\d\s.,+\-eE%]*$/;
const PATH_DATA = /^[\d\s.,+\-eEMmLlHhVvCcSsQqTtAaZz]*$/;
const TRANSFORM_FN = /\b(?:matrix|translate|rotate|scale|skewX|skewY)\(([^()]*)\)/g;
/** A phone number hidden in geometry: 9+ digits in a row, or + then 7+. Real coordinates carry neither. CVL-753 (3 Nov):
 *  digits after a "." are a coordinate's precision (`-0.000610352`), never a phone, so a run starts at a digit that
 *  follows neither a digit nor a "." (since #2089 masks any 9+ run, such a path went to scrubText: a blank icon). */
const PHONE_IN_GEOMETRY = /(?<![\d.])\d{9,}|\+\d{7,}/;

function isSvgGeometry(text: string): boolean {
  const m = SVG_GEOMETRY.exec(text);
  if (!m) return false;
  const [, name, v] = m as unknown as [string, string, string];
  if (PHONE_IN_GEOMETRY.test(v)) return false;
  if (name === 'd') return PATH_DATA.test(v);
  if (name === 'transform') return NUMBER_LIST.test(v.replace(TRANSFORM_FN, ' $1 '));
  return NUMBER_LIST.test(v);
}

/**
 * CVL-386: each event rescrubbed, except the positions that hold CSS text (rec-blobs.ts cssValueIndexes): a 9-15
 * digit run there is a z-index or a line-height, never a phone number (prod 2026-10-31: `z-index: ••••••••••` in
 * stored recordings, dropped by the player as invalid CSS). CSS is the site's, not a shopper's (CVL-384 S3); page text
 * and attributes are scrubbed as before.
 */
function rescrubEvents(events: unknown[]): unknown[] {
  return events.map((event) => {
    if (!Array.isArray(event)) return rescrub(event);
    const css = new Set(cssValueIndexes(event));
    return event.map((v, i) => (css.has(i) && typeof v === 'string' ? v : rescrub(v)));
  });
}

/**
 * CVL-753 (owner, 3 Nov: "Re-scrub stored data"): a STORED upload under the rules ingest runs today, for the brotli→gzip
 * night (rec-pack.ts), which already reads every older recording. `changed` is false when the rules leave it as stored.
 */
export function rescrubUpload(upload: unknown): { upload: unknown; changed: boolean } {
  const u = upload as { a?: unknown; p?: unknown } | null;
  if (!u || typeof u !== 'object' || !Array.isArray(u.a)) return { upload, changed: false };
  const next = { ...u, a: rescrubEvents(u.a), ...(Array.isArray(u.p) ? { p: rescrubEvents(u.p) } : {}) };
  return JSON.stringify(next) === JSON.stringify(u) ? { upload, changed: false } : { upload: next, changed: true };
}

export function rescrub(value: unknown): unknown {
  if (typeof value === 'string') {
    if (isSvgGeometry(value)) return value;
    // The tag's own rule for a srcset and a src (rec-scrub.ts scrubSource): each candidate alone, its size kept, an asset
    // path's plain digit run kept (CVL-698).
    if (value.startsWith('srcset=')) return `srcset=${scrubSource(value.slice(7))}`;
    if (value.startsWith('src=')) return `src=${scrubSrc(value.slice(4))}`;
    // CVL-386 (a): a style attribute is CSS: its lone CSS numbers are kept (rec-scrub-style.ts says how far). The
    // recorder ships style as it is (clarity scrub.ts has no style hint), so this is its one scrub.
    if (value.startsWith('style=')) return `style=${scrubStyle(value.slice(6))}`;
    // CVL-762, owner Q109 ("Like image paths"): an id or a class name is the site's markup (a Shopify section id is
    // `template--<14 digits>`), so it follows the image-path rule (CVL-698, Q14/Q63): a plain digit run stays; an
    // email, a valid IBAN, a card-shaped run and a number written as a phone are still masked.
    const markup = /^(id|class)=/.exec(value);
    if (markup) return `${markup[1]}=${scrubText(value.slice(markup[0].length), true)}`;
    return scrubText(value);
  }
  if (Array.isArray(value)) return value.map(rescrub);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = rescrub(v);
    return out;
  }
  return value;
}

/** Gunzip (bounded), parse and check one upload. Never throws. */
export function decodeRecUpload(body: Uint8Array): DecodeResult {
  let text: string;
  try {
    text = gunzipSync(body, { maxOutputLength: REC_MAX_DECOMPRESSED_BYTES }).toString('utf8');
  } catch (error) {
    const tooBig = (error as { code?: string })?.code === 'ERR_BUFFER_TOO_LARGE' || /maxOutputLength|too large/i.test(String(error));
    if (tooBig) return { ok: false, status: 413, error: 'upload too large' };
    const code = (error as { code?: unknown })?.code;
    return { ok: false, status: 400, error: 'not a gzip upload', zlib: typeof code === 'string' && /^Z_[A-Z_]{1,30}$/.test(code) ? code : 'other' };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, error: 'invalid JSON' };
  }
  const u = parsed as Partial<RecUpload> | null;
  if (!u || typeof u !== 'object' || !Array.isArray(u.e) || !Array.isArray(u.a) || (u.p !== undefined && !Array.isArray(u.p))) {
    return { ok: false, status: 400, error: 'not a recorder upload' };
  }
  const [version, seq, , , , , session, pageNum, , end] = u.e;
  if (typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1 || typeof session !== 'string' || typeof pageNum !== 'number') {
    return { ok: false, status: 400, error: 'bad envelope' };
  }
  return {
    ok: true,
    upload: { e: u.e, a: rescrubEvents(u.a), ...(u.p ? { p: rescrubEvents(u.p) } : {}) },
    seq,
    // The recorder's own page identity: a random id per page load plus its page number.
    pageId: `${session.slice(0, 40)}-${pageNum}`,
    last: end === 1,
    version: typeof version === 'string' ? version : '',
  };
}

export type StoreResult =
  // CVL-499 S4: `css`, the sheets this upload stored or named (at most REC_BLOB_ACK_MAX), for the tag to name next time.
  | { stored: true; path: string; css?: string[] }
  // CVL-499 S4: `missing`, the named sheets this workspace does not hold (/api/replay/rec answers 409; the tag resends in full).
  | { stored: false; reason: string; end: boolean; missing?: string[] };

/**
 * CVL-1002 (b): the upload's own put passed its attempt limit (TimeoutError), so Storage may still have finished the
 * write. Carries what a check needs (the key, the size and the S3 etag of the bytes sent) and the answer a stored
 * upload gets; /api/replay/rec asks Storage once before it answers 503 (staging/api/replay/rec.mjs).
 */
export class RecPutTimedOut extends Error {
  override readonly name = 'RecPutTimedOut';
  constructor(
    override readonly cause: unknown,
    readonly path: string,
    readonly size: number,
    readonly etag: string,
    readonly result: Extract<StoreResult, { stored: true }>,
  ) {
    super(`storage upload passed its time limit: ${path}`);
  }
}

/** CVL-499 S4: the most sheets one answer acknowledges. */
export const REC_BLOB_ACK_MAX = 30;

/**
 * Admit, register and store one decoded upload.
 *
 * A NEW recording passes the per-site daily safety net and, CVL-447, the pause
 * past twice the plan's visits (`opts.paused`, the server's own admission); a
 * refused session is told END and records nothing more on that page. Each page's first upload
 * upserts the recording row in one statement. Every later upload needs that
 * rec1 row (audit N1: sequence >= 2 used to skip the row, the admission and any
 * cap, and landed objects no sweep or erase would find) and counts itself on it
 * in the same single-row update, up to REC_MAX_UPLOADS_PER_RECORDING (0301).
 * Both statements also set packed_at back to null (CVL-582 S2): an upload after
 * the pack reopens the recording, and rec-pack.ts folds it into the pack once it
 * cools again. The reader finds the pack by listing, so playback never waits.
 * CVL-518 (0530): an upload counts by its page's highest sequence (page_seqs), so a
 * retried (page, sequence) is stored again but never counted again, and a retry of
 * an upload already admitted is stored even at the caps.
 */
export async function storeRecUpload(
  driver: PgDriver,
  store: ReplayObjectStore,
  workspaceId: string,
  sessionId: string,
  decoded: Extract<DecodeResult, { ok: true }>,
  /** `paused`: asked only for a NEW recording (rec.mjs: the site's replay admission, memoised a minute). */
  opts: { enforce?: boolean; now?: Date; dayCap?: number; paused?: () => Promise<boolean> } = {},
): Promise<StoreResult> {
  const now = opts.now ?? new Date();
  // CVL-499 S4: every sheet named by its marker must be one of this workspace's, before anything is counted or stored.
  const refs = recBlobRefs(decoded.upload);
  const missing = refs === null ? [] : await missingRecBlobs(driver, workspaceId, refs, now);
  if (refs === null || missing.length > 0) {
    return { stored: false, reason: 'a stylesheet it names is not on file', end: false, missing };
  }
  // Review of #1867: no page can hold more uploads than its recording's cap, so a higher sequence is not a real upload
  // (and it would not fit the int the count is kept in).
  if (decoded.seq > REC_MAX_UPLOADS_PER_RECORDING) {
    return { stored: false, reason: 'no recording reaches this upload sequence', end: true };
  }
  const page = pageKey(decoded.pageId);
  if (decoded.seq === 1) {
    const existing = (
      await driver.query<{ chunk_count: number; format: string; upload_count: number; seen: boolean }>(
        `select chunk_count, format, upload_count, page_seqs ? $3 as seen from replay_recordings where workspace_id = $1 and session_id = $2`,
        [workspaceId, sessionId, page],
      )
    )[0];
    if (existing && existing.format !== REC_FORMAT) {
      // A session the old recorder started on another page stays that recording.
      return { stored: false, reason: 'this session is recorded by the previous recorder', end: true };
    }
    if (existing && !existing.seen && (existing.chunk_count >= REC_MAX_PAGES_PER_SESSION || existing.upload_count >= REC_MAX_UPLOADS_PER_RECORDING)) {
      return { stored: false, reason: 'session ceiling reached, or not a rec1 recording', end: true };
    }
    // CVL-447 (owner 2026-10-22): past twice the plan's visits a NEW recording is refused until the 1st, whatever the
    // tag sent. Uploads that continue a recording are still stored (the tag itself stops at the visit's next page, once
    // its config answer says paused).
    if (!existing && opts.paused && await opts.paused()) {
      return { stored: false, reason: 'recording paused: this account passed twice its plan’s visits this month', end: true };
    }
    // Owner 2026-10-20: the per-site daily safety net (an abuse limit, not a plan limit).
    if (!existing && await recordingsCapped(driver, workspaceId, now, opts.dayCap)) {
      return { stored: false, reason: 'daily safety net: this site started the most recordings a site may start in one day', end: true };
    }
    // The caps are checked IN the upsert, not only by the read above: uploads
    // arriving together all read "below the cap", and the row is what decides.
    // CVL-518: a page already marked is a retry: stored again, never counted again, and never refused by a cap.
    const counted = await driver.query(
      `insert into replay_recordings (workspace_id, session_id, started_at, last_at, chunk_count, bytes, truncated, format, object_path, upload_count, page_seqs)
       values ($1, $2, $3, $3, 1, 0, false, $4, $5, 1, jsonb_build_object($8::text, 1))
       on conflict (workspace_id, session_id) do update
         set last_at = greatest(replay_recordings.last_at, excluded.last_at),
             chunk_count = replay_recordings.chunk_count + case when replay_recordings.page_seqs ? $8 then 0 else 1 end,
             upload_count = replay_recordings.upload_count + case when replay_recordings.page_seqs ? $8 then 0 else 1 end,
             page_seqs = case when replay_recordings.page_seqs ? $8 then replay_recordings.page_seqs else replay_recordings.page_seqs || excluded.page_seqs end,
             packed_at = null
         where replay_recordings.format = $4
           and (replay_recordings.page_seqs ? $8
                or (replay_recordings.chunk_count < $6 and replay_recordings.upload_count < $7))
       returning chunk_count`,
      [workspaceId, sessionId, now.toISOString(), REC_FORMAT, recSessionPrefix(workspaceId, sessionId), REC_MAX_PAGES_PER_SESSION, REC_MAX_UPLOADS_PER_RECORDING, page],
    );
    if (counted.length === 0) {
      return { stored: false, reason: 'session ceiling reached, or not a rec1 recording', end: true };
    }
  } else {
    // ONE update per upload, two jobs: the recording ends where its last upload
    // landed, not where its last page began (#606: a visit that stayed 80 s on
    // one page read as 0 s long, prod 2026-10-13), and the upload is counted
    // against the cap. The previous recorder's row, or the cap reached: nothing
    // is stored (audit N1). No row yet: this upload opens it (CVL-740, below).
    // CVL-518: counted up to the page's highest sequence; at or below the mark it is a retry, stored and not counted,
    // past the cap included. Above the mark the whole count it adds must fit under the cap, so a jump the cap has no
    // room for raises no mark (review of #1867).
    // A page seen first above its seq 1 (prod 1 Nov: 2, 1, 3 counted 4) is a new page: counted as one page, held to the
    // page cap, counted as `seq` uploads (1..seq, as a marked page's jump is) and marked at `seq`, so its later lower
    // sequences, seq 1 included, are retries. upload_count is then the sum of the pages' highest sequences, in any
    // order. A row from before 0530 (no mark on any page) keeps the old rule: each upload once, never marked.
    // One statement on the row's own columns, never a snapshot read first: two uploads landing together are counted
    // against the row as the first left it (a waiting upsert re-reads its row).
    // CVL-740: the first upload of a recording to ARRIVE may be a later sequence (its seq 1 still in flight, or lost). It
    // found no row and answered end:true, and the tag stopped recording the visit from its start. It now opens the
    // recording as seq 1 does: one page, `seq` uploads, marked at `seq`, under the same daily safety net.
    const opened = (await driver.query(`select 1 from replay_recordings where workspace_id = $1 and session_id = $2`, [workspaceId, sessionId]))[0];
    if (!opened && await recordingsCapped(driver, workspaceId, now, opts.dayCap)) {
      return { stored: false, reason: 'daily safety net: this site started the most recordings a site may start in one day', end: true };
    }
    const adds = `case when r.page_seqs ? $6 then greatest(0, $7::int - (r.page_seqs ->> $6)::int)
                       when r.page_seqs = '{}'::jsonb then 1 else $7::int end`;
    const counted = await driver.query(
      `insert into replay_recordings as r (workspace_id, session_id, started_at, last_at, chunk_count, bytes, truncated, format, object_path, upload_count, page_seqs)
       values ($1, $2, $5, $5, 1, 0, false, $3, $9, $7::int, jsonb_build_object($6::text, $7::int))
       on conflict (workspace_id, session_id) do update
          set upload_count = r.upload_count + ${adds},
              chunk_count = r.chunk_count + case when r.page_seqs ? $6 or r.page_seqs = '{}'::jsonb then 0 else 1 end,
              page_seqs = case when not r.page_seqs ? $6 and r.page_seqs = '{}'::jsonb then r.page_seqs
                               else jsonb_set(r.page_seqs, array[$6::text], to_jsonb(greatest($7::int, coalesce((r.page_seqs ->> $6)::int, 0)))) end,
              last_at = greatest(r.last_at, excluded.last_at), packed_at = null
        where r.format = $3
          and ($7::int <= coalesce((r.page_seqs ->> $6)::int, 0)
               or (r.upload_count + ${adds} <= $4 and (r.page_seqs ? $6 or r.page_seqs = '{}'::jsonb or r.chunk_count < $8)))
       returning upload_count`,
      [workspaceId, sessionId, REC_FORMAT, REC_MAX_UPLOADS_PER_RECORDING, now.toISOString(), page, decoded.seq, REC_MAX_PAGES_PER_SESSION, recSessionPrefix(workspaceId, sessionId)],
    );
    if (counted.length === 0) {
      return { stored: false, reason: 'this recording\'s upload ceiling is reached, or it is recorded by the previous recorder', end: true };
    }
  }
  const path = recObjectPath(workspaceId, sessionId, decoded.pageId, decoded.seq);
  // CVL-384 S3: big stylesheets are stored once per workspace, before the upload that names them.
  const { upload, blobs } = extractRecBlobs(decoded.upload);
  await storeRecBlobs(driver, store, workspaceId, blobs, now);
  const gz = new Uint8Array(gzipSync(JSON.stringify(upload)));
  const css = [...new Set([...refs, ...blobs.keys()])].slice(0, REC_BLOB_ACK_MAX);
  const result: Extract<StoreResult, { stored: true }> = css.length > 0 ? { stored: true, path, css } : { stored: true, path };
  try {
    await store.put(path, gz, 'application/gzip');
  } catch (error) {
    // CVL-1002 (b): only this put, never a stylesheet's: the upload is what the recorder sends again.
    if ((error as { name?: unknown } | null)?.name === 'TimeoutError') throw new RecPutTimedOut(error, path, gz.length, s3Etag(gz), result);
    throw error;
  }
  return result;
}

/**
 * CVL-388 (every visit recorded): whether a visitor is in a site's sample at `rate`, the SAME test the tag runs
 * (packages/tracker/src/site-config.ts sampled; held equal by tests/rec-early-admission.test.ts), so /api/replay/rec
 * can refuse an upload the tag sent before its config answer for a visitor outside the sample.
 */
export function visitorSampled(visitorId: string, rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  let h = 2166136261;
  for (let i = 0; i < visitorId.length; i++) {
    h ^= visitorId.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10000) / 10000 < rate;
}

/**
 * CVL-518: a page's key in replay_recordings.page_seqs (0530): the first 10 base64url characters of its page id's
 * SHA-256 (60 bits). The sender chooses the page id, so the key must be one it cannot match on purpose: a 32-bit hash
 * was forged in review of #1867, letting a new page pass as a marked one's retry.
 */
export function pageKey(pageId: string): string {
  return createHash('sha256').update(pageId).digest('base64url').slice(0, 10);
}
