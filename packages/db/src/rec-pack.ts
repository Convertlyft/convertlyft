import { promisify } from 'node:util';
import { brotliCompress, brotliDecompressSync, constants, gunzipSync, gzip } from 'node:zlib';
import { LOCK_QUERY_TIMEOUT_MS, PgNodeDriver, lockPool, type PgDriver } from './driver';
import { rescrubUpload } from './rec-ingest';
import { isConnectionLevel, s3Etag, type ReplayObjectStore } from './replay-store';
// CVL-753 (#2176 review): every pack write is read back by its bytes, and an in-place one can be undone.
import { TOO_BIG_TO_STORE, verifiedPut } from './rec-pack-write';

/**
 * CVL-384 S2b — PACKING FINISHED rec1 RECORDINGS INTO ONE OBJECT.
 *
 * A /rec.js recording is one gzip file per upload under its session folder
 * (rec-ingest.ts), ~25 per recording, and every file is a storage.objects row
 * in Postgres. Once a recording has cooled (no upload for REC_PACK_COOL_MS)
 * the hourly replay-pack (and the nightly sweep, its backstop) folds its files into ONE
 * gzip object, `pack.json.gz`, INSIDE the same folder: object_path stays
 * the folder, so retention, workspace erase and shopper redact are unchanged.
 * The pack is `[{ name, upload }]` in the reader's name order; the reader
 * (apps/web/replay-object.mjs, S2a) serves it plus any file not in it.
 *
 * THE ORDER IS: read every file, write the pack, check the bucket holds it
 * whole, delete only the files that were read, then stamp `packed_at` only if
 * `upload_count` is what it was before the read. A failed read skips the
 * recording (never a pack with a hole). A crash at any step leaves files the
 * pack also holds, or a pack the next run reads back and folds into: an
 * existing pack is always merged, never overwritten blind. An upload that
 * lands mid-pack moves `upload_count`, so the stamp misses and the next run
 * folds the new file in. (`upload_count` can exceed the files: a failed
 * object write still counts, so it is compared before/after, never to the
 * file count.)
 */

export const REC_PACK_FILE = 'pack.json.gz';
/**
 * CVL-582 S18 (owner 1a, 2026-10-30): packs were brotli until a browser had to read them through a signed link
 * (DecompressionStream reads gzip, not brotli). A recording that still has one is read here like any pack and folded
 * into the gzip one the next time it is packed; the brotli one is deleted with the files, after the gzip one is checked.
 */
export const REC_PACK_BR_FILE = 'pack.json.br';
/**
 * CVL-582 S2 (grill Q1): a recording cools one hour after it settles (apps/web/replay-sql.mjs
 * REPLAY_SETTLED_MINUTES, the bound on an upload counted but not yet stored), not after REPLAY_HOT_DAYS:
 * 3 days of loose files was most of storage.objects. An upload after the pack reopens the recording
 * (rec-ingest.ts sets packed_at back to null) and the next run folds it into the pack: in prod 5.6% of
 * recordings had an upload after a gap of more than an hour (1,000 sampled, 2026-10-29).
 */
export const REC_PACK_COOL_MS = (6 + 60) * 60_000;
/** The reader's decode cap (replay-object.mjs REC_PACK_MAX_BYTES): a bigger recording stays as files. */
export const REC_PACK_MAX_RAW_BYTES = 256 * 1024 * 1024;
/** Recordings packed at once: list and read dominate (~1.8 s each, measured 10-17), so I/O bound. */
export const REC_PACK_CONCURRENCY = 24;
/** A recording's chunk reads in flight at once (CVL-442 S1): one at a time was ~1.3 recordings a second in prod. */
export const REC_PACK_READS = 8;
/** CVL-1000 follow-up: the pause before a no-answer read is tried once more: 1 to 2 s, at random (like the store's own
 *  1 s / 3 s for gateway answers). An HTTP/2 stream reset leaves the connection open and the pool would hand the retry
 *  that same connection at once; the jitter keeps the reads a burst reset from all coming back in the same instant. */
export const REC_PACK_READ_RETRY_PAUSE_MS = 1_000;
/** Recordings read per candidate query. */
export const REC_PACK_BATCH = 500;
/**
 * Its own budget, separate from the cvl pack's, so neither starves the other. 5 minutes for the first
 * nights (CVL-383 asked: the backlog's storage.objects deletes are a write burst on a pool that ran dry
 * on 10-17); raised once a run's pool and error numbers are read. Reading one chunk at a time, prod ran ~1.3 a second at
 * 24 wide (CVL-442); a run's rate with REC_PACK_READS is read off its own numbers, not assumed here.
 */
export const REC_PACK_BUDGET_MS = 5 * 60_000;
/** CVL-1002: one paced removal call holds at most this many objects (Storage's bulk delete takes up to 1,000). */
export const REC_PACK_REMOVE_CALL_MAX = 250;
/** CVL-1002: how long, from the run's start, the paced lane keeps removing; what is left is finished next run. 40 min
 *  keeps an hourly run inside run-job's 60 min (scripts/run-job.ts) and clear of the next run at :25; replay-pack clamps
 *  it with recPackDayBudgetMs, so a late run stops removing at 02:00 and 04:40 as its packing does. */
export const REC_PACK_REMOVE_BUDGET_MS = 40 * 60_000;
/**
 * CVL-499 S1: raised. The nights of 10-24..26 packed ~4.4 recordings a second at 24 wide (1,321 in 5 min on 10-26) with
 * [removed when published: a note that named a real site or a private business detail]
 * and its upload files on the DB disk (storage.objects 5.7 GB). A run that starts inside the owner's 02–04 UTC write
 * window now STARTS no new recording after 03:40 — the same rate, for longer. What is in flight then finishes, the cvl
 * pass takes its own 5 minutes, and the retention deletes after it (sweepRecBlobs, sweepOldHeatmapPoints,
 * verifyAllLedgers) have no time limit of their own: the run is expected to end about 03:55, which job_runs
 * duration_ms will show after the first nights. A run started at any other hour (a manual run, the one Railway starts when a schedule changes) keeps REC_PACK_BUDGET_MS, so
 * nothing long ever runs outside the window. `cap` (the script's REC_PACK_NIGHT_BUDGET_MS env) only lowers it, no deploy.
 */
const NIGHT_FROM_UTC_MIN = 2 * 60;
const NIGHT_CUTOFF_UTC_MIN = 3 * 60 + 40;
/** The day packer starts nothing from here to 06:30 UTC, so a run ends before the owner's 04:45–06:30 busy window. */
const DAY_BUSY_FROM_UTC_MIN = 4 * 60 + 40;

/**
 * CVL-499 S1b: whether the hourly replay-pack may start a pack at `now`. Not from 02:00 to 04:00 UTC (the
 * night sweep's pack, above, and its tail) and not from 04:40 (DAY_BUSY_FROM_UTC_MIN) to 06:30, the owner's
 * 04:45–06:30 busy window; recPackDayBudgetMs ends a run started before 04:40 by 04:40 (CVL-582 S2: 15 minutes
 * by default). The lock (withRecPackLock) is what keeps two packers apart; this keeps the day runs out of the
 * night's way and out of the busy window.
 */
export function recPackDayRunAllowed(now: Date): boolean {
  const m = now.getUTCHours() * 60 + now.getUTCMinutes();
  return !(m >= NIGHT_FROM_UTC_MIN && m < 4 * 60) && !(m >= DAY_BUSY_FROM_UTC_MIN && m < 6 * 60 + 30);
}

/**
 * CVL-582 S2 (grill Q2): the hourly replay-pack's budget, 15 minutes (it was REC_PACK_BUDGET_MS, 5): packing an
 * hour after settle puts every new recording through the day runs. `want` is the REC_PACK_DAY_BUDGET_MS env in ms
 * (scripts/replay-pack.ts parses it; unset is the default), capped at 50 minutes so a run ends before the next :25,
 * and never past the next start recPackDayRunAllowed refuses (02:00, 04:40), so a late start cannot reach the night
 * or the busy window.
 */
export const REC_PACK_DAY_BUDGET_MS = 15 * 60_000;
const REC_PACK_DAY_BUDGET_MAX_MS = 50 * 60_000;

export function recPackDayBudgetMs(now: Date, want: number = REC_PACK_DAY_BUDGET_MS): number {
  const m = now.getUTCHours() * 60 + now.getUTCMinutes();
  const next = m < NIGHT_FROM_UTC_MIN ? NIGHT_FROM_UTC_MIN : m < DAY_BUSY_FROM_UTC_MIN ? DAY_BUSY_FROM_UTC_MIN : 24 * 60 + NIGHT_FROM_UTC_MIN;
  const left = (next - m) * 60_000 - now.getUTCSeconds() * 1000 - now.getUTCMilliseconds();
  return Math.max(0, Math.min(Math.trunc(want), REC_PACK_DAY_BUDGET_MAX_MS, left));
}

export function recPackBudgetMs(now: Date, cap?: number): number {
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const limit = cap ?? Infinity;
  if (now.getTime() < day + NIGHT_FROM_UTC_MIN * 60_000) return Math.min(limit, REC_PACK_BUDGET_MS);
  return Math.min(limit, Math.max(REC_PACK_BUDGET_MS, day + NIGHT_CUTOFF_UTC_MIN * 60_000 - now.getTime()));
}
/** Thrown by a recording whose reads were cut short by another recording's BACK_OFF: skipped, not named. */
const RUN_STOPPED = new Error('rec pack run stopped');
/** A failure that says the database or Storage is struggling: the run stops instead of pushing on. */
const BACK_OFF = /timeout|timed out|pool|too many clients|ECONNRESET|57014|53300|503|429/i;
/** CVL-499: a store call that hit its OWN timeout: replay-store's AbortSignal.timeout throws a DOMException named
 *  TimeoutError, unwrapped. Not an answer from the store (a 503 or a 429 still stops the run at once), and never an
 *  error of ours that only quotes one (review of #1938: the erased-recording guard's "remove it by hand" must stay in
 *  `failed`). Such a recording is tried once more inside the run. */
const storeTimedOut = (error: unknown) => (error as { name?: unknown } | null)?.name === 'TimeoutError';
/** CVL-760: a storage read the gateway answered 502 or 504 (cloudflare, 2 Nov 07:41, 17:33, 18:41Z): one object's
 *  blip, packed by the next run. Deferred, never a failure, unless BACK_OFF already reads it as the store struggling (a
 *  503, a timeout): that stop is unchanged. replay-pack fails a recording deferred three runs in a row. */
const TRANSIENT_READ = /^storage read 50[24]\b/;
/** CVL-1002: a paced removal answered by a gateway (replay-store removeMany): left for the next run. */
const REMOVAL_TRANSIENT = /^storage bulk delete 50[24]\b/;
/** A name or code shown as it is only when it is a plain identifier; anything else (an address, a token) is "?". */
const ident = (v: unknown): string => (typeof v === 'string' && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(v) ? v : '?');
/** A cause's code: upper case, digits and _, up to 64 (OpenSSL's run to 44, a SQLSTATE is digits); anything else "?". */
const codeIdent = (v: unknown): string => (typeof v === 'string' && /^[A-Z0-9][A-Z0-9_]{0,63}$/.test(v) ? v : '?');
/**
 * CVL-1000 follow-up (25 Nov 07:25Z: 11 recordings failed on "fetch failed", none tried again, the reason unseen): what a
 * failed recording's reason adds when its message alone does not say what failed, i.e. for anything but a plain Error of
 * ours with no cause. ` (<error name>; cause <cause name> <code>)`, `cause <name>, no code`, or `cause none`; a TypeError
 * from another realm (named so, not an instance of this one) says so, as isConnectionLevel would not see it. Names and
 * codes only, never a message (a cause's message can hold an address). `key` is what the run counts: the code, "no code",
 * "none" or "?".
 */
export function failureCause(error: unknown): { suffix: string; key: string } | null {
  const e = error as { name?: unknown; cause?: unknown } | null;
  if (e === null || typeof e !== 'object') return null;
  if (e.name === 'Error' && e.cause === undefined) return null;
  const name = ident(e.name) + (e.name === 'TypeError' && !(error instanceof TypeError) ? ', not an instance of TypeError' : '');
  const c = e.cause as { name?: unknown; code?: unknown; http2ErrorCode?: unknown } | null | undefined;
  if (c === null || c === undefined) return { suffix: ` (${name}; cause none)`, key: 'none' };
  const causeName = typeof c === 'object' ? ident(c.name) : '?';
  // An HTTP/2 stream reset carries the peer's RST_STREAM code (undici: cause.http2ErrorCode): "ERR_HTTP2_STREAM_ERROR rst 2".
  const rst = typeof c === 'object' && Number.isInteger(c.http2ErrorCode) && (c.http2ErrorCode as number) >= 0 && (c.http2ErrorCode as number) < 256 ? ` rst ${c.http2ErrorCode}` : '';
  const code = typeof c === 'object' && c.code !== undefined ? `${codeIdent(c.code)}${rst}` : null;
  return code === null ? { suffix: ` (${name}; cause ${causeName}, no code)`, key: 'no code' } : { suffix: ` (${name}; cause ${causeName} ${code})`, key: code };
}
/** CVL-760: Storage refusing an object over the bucket's size limit (`storage upload 400: {"statusCode":"413",
 *  "error":"EntityTooLarge"…}`, 8a9ba822 on 3 Nov). */
// (TOO_BIG_TO_STORE lives with verifiedPut, rec-pack-write.ts: a definite 413 is the only put error that wrote nothing.)

/** CVL-582 S18: gzip level 9. Brotli q9 was 0.53x the loose gzip files; gzip is bigger than that, and a run's own
 *  `bytes` says by how much (the owner took the size for links a browser can read, 1a). */
const compress = promisify(gzip);
/** CVL-753: a re-scrubbed brotli pack written back when its gzip is too big to store (quality 9, as rec-blobs). */
const compressBrotli = promisify(brotliCompress);

export interface RecPackResult {
  packed: number;
  /** Cooled recordings with no file at all (every write failed): stamped so they leave the candidate set. */
  empty: number;
  uploads: number;
  /** Brotli bytes written. */
  bytes: number;
  /** An upload landed while the recording was read: not stamped, folded in next run. */
  moved: number;
  /** CVL-499 S1b: the recording was erased or redacted away mid-pack: the pack just written was removed. */
  gone: number;
  /** Over REC_PACK_MAX_RAW_BYTES raw: left as files. */
  oversize: number;
  /** The budget ran out with candidates left. */
  more: boolean;
  /** A pool, timeout or rate-limit failure stopped the run early (BACK_OFF). */
  stopped: boolean;
  /** CVL-760: recordings left for the next run after a storage read answered 502 or 504 (TRANSIENT_READ), by session id. */
  deferred: string[];
  /** Recordings tried a second time after a store call timed out (storeTimedOut) or got no answer (isConnectionLevel);
   *  a second timeout is in `failed`, a second no-answer in `deferred`. */
  retried: number;
  /** CVL-1000: of `retried`, those after a store call that got no answer (isConnectionLevel). */
  connectionRetried: number;
  /** CVL-1000: of `deferred`, those whose retry got no answer either: left for the next run. CVL-1002: and those in a
   *  paced removal call that got no answer (not retried in the run: the next run finishes them from their pack). */
  connectionDeferred: number;
  /** CVL-753: recordings the brotli→gzip night re-scrubbed (today's rules changed what was stored) and wrote. */
  rescrubbed: number;
  /** CVL-753 review (#2120): re-scrubbed past REC_PACK_MAX_RAW_BYTES (a masked digit is 1 → 3 bytes): kept as stored, stamped. */
  rescrubOversize: number;
  /**
   * CVL-753 (#2176 review): which recordings STILL hold what the old rules kept, by session id (at most 200): re-scrubbed
   * past the cap, or re-scrubbed with both writes refused as too big (gzip 413, then the brotli write-back 413).
   */
  rescrubKept: string[];
  /** CVL-1002: loose objects removed this run. */
  removed: number;
  /** CVL-1002: recordings an earlier run packed whose removal this run finished from the pack alone (nothing read or
   *  written again). */
  removalsFinished: number;
  /** CVL-1002: recordings packed but not yet removed when the run ended (the removal time spent, or the lock lost):
   *  unstamped, so the next run finishes them from their pack. */
  removalsLeft: number;
  failed: string[];
  /** CVL-1000 follow-up: the failed recordings whose reason names a cause (failureCause), counted by its key. */
  failedCauses: Record<string, number>;
  /** CVL-1000 follow-up (HTTP/2): store reads (and lists) that got no HTTP answer and were tried once more. */
  readsRetried: number;
  /** Of those, the recordings whose reading then completed: each would have failed (or been retried whole) before. */
  readRetrySaved: number;
}

/** CVL-499 S1b: the one key every rec1 packer (the night sweep, the hourly replay-pack) runs under. */
export const REC_PACK_LOCK_KEY = 'cvl-rec1-pack';

/** How often the lock's connection is checked while a pack runs. */
export const REC_PACK_LOCK_BEAT_MS = 10_000;
/** The lock transaction's idle limit: six beats. A lock whose client is gone is released within it. */
export const REC_PACK_LOCK_IDLE_LIMIT_MS = 60_000;
/**
 * How long a packer that just took the lock waits before packing: twice one beat plus the beat's own query
 * limit, because a packer's own synchronous work (gunzip, brotli, JSON) can hold both timers back.
 */
export const REC_PACK_LOCK_SETTLE_MS = 2 * (REC_PACK_LOCK_BEAT_MS + LOCK_QUERY_TIMEOUT_MS);

/**
 * Runs `fn` only while no other rec1 packer is running, or answers null. Two packers on one recording
 * can delete an upload the other's pack does not hold. `lockDb` is a connection of its own
 * (driver.ts lockPool: one client with its own 'error' listener, so a drop never kills the job), held
 * in one open transaction for the whole pack; the pack's own queries go through the job's driver.
 * TRANSACTION-scoped, not a session lock: the Supabase pooler is transaction mode (scripts/run-job.ts
 * says why a session lock can be left held there). It holds no snapshot between statements; a crash
 * or a throw releases it.
 *
 * A LOST LOCK. If that connection dies mid-pack, Postgres releases the lock while the pack goes on
 * over other connections. A `select 1` every REC_PACK_LOCK_BEAT_MS finds that out and aborts `fn`'s
 * signal; packCooledRecRecordings then starts no new recording, and a recording in flight writes no pack
 * and deletes no file after it. A packer that has just taken the lock waits REC_PACK_LOCK_SETTLE_MS
 * first, so one that lost it has seen the loss and stopped by then.
 * ponytail: what is left is a packer whose event loop is held past the settle, or one Storage call already
 * under way when the abort lands and still running after it; a claim column per row would close that too.
 * A COMMIT that fails after `fn` finished (the same dead connection) returns `fn`'s result, so a
 * finished pack keeps its counts.
 */
export async function withRecPackLock<T>(
  lockDb: PgDriver,
  fn: (signal: AbortSignal) => Promise<T>,
  opts: { settleMs?: number } = {},
): Promise<T | null> {
  const lost = new AbortController();
  const ran: { result?: T } = {};
  try {
    return await lockDb.transaction(async (tx) => {
      const [row] = await tx.query<{ locked: boolean }>('select pg_try_advisory_xact_lock(hashtext($1)) as locked', [REC_PACK_LOCK_KEY]);
      if (row?.locked !== true) return null;
      // The server's safety net stays: a client the pooler dropped mid-transaction would otherwise hold the
      // lock for good and every later run would find it held. The heartbeat's select 1 every
      // REC_PACK_LOCK_BEAT_MS keeps a live pack well inside it.
      await tx.exec(`SET LOCAL idle_in_transaction_session_timeout = '${REC_PACK_LOCK_IDLE_LIMIT_MS}ms'`);
      const beat = setInterval(() => {
        tx.query('select 1').catch((error: unknown) => lost.abort(error));
      }, REC_PACK_LOCK_BEAT_MS);
      try {
        await new Promise((resolve) => setTimeout(resolve, opts.settleMs ?? REC_PACK_LOCK_SETTLE_MS));
        if (lost.signal.aborted) throw lost.signal.reason;
        ran.result = await fn(lost.signal);
      } finally {
        clearInterval(beat);
      }
      return ran.result;
    });
  } catch (error) {
    if ('result' in ran) return ran.result as T;
    throw error;
  }
}

/** CVL-499 S1c: the rec1 packer lock as a function, for a job that is not a packer (the GDPR erase's replay
 *  re-list, gdpr-relist.ts): runs `fn` under the same key, or answers null while a packer holds it. */
export type RecPackLock = <T>(fn: (signal: AbortSignal) => Promise<T>) => Promise<T | null>;

/** The lock on a connection of its own (driver.ts lockPool), opened on first use: a job that erases nothing
 *  opens nothing. `close` in the job's finally. */
export function openRecPackLock(url: string, who: string): { lock: RecPackLock; close: () => Promise<void> } {
  let lockDb: PgNodeDriver | null = null;
  return {
    lock: (fn) => withRecPackLock((lockDb ??= new PgNodeDriver(lockPool(url, who))), fn),
    close: async () => { await lockDb?.close().catch(() => {}); },
  };
}

/** `packed_was` (S18 part 3's brotli pass only): the packed_at the stamp must still find. */
interface Candidate { workspace_id: string; session_id: string; object_path: string; upload_count: number; started_at: string; packed_was?: string }

const NIL_UUID = '00000000-0000-0000-0000-000000000000';
// CVL-582 S3: found on started_at (0508 idx_replay_recordings_unpacked_started), the exact last_at check kept: started_at is
// never after last_at, so every cooled row is in the started_at range. Nothing here reads a last_at index, so 0509 can drop them.
const CANDIDATE_WHERE = `format = 'rec1' AND packed_at IS NULL AND object_path IS NOT NULL AND started_at < $1::timestamptz AND last_at < $1::timestamptz`;
const CANDIDATES_SQL = `SELECT workspace_id, session_id, object_path, upload_count,
       to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at
  FROM replay_recordings
 WHERE ${CANDIDATE_WHERE} AND started_at >= $2::timestamptz AND (started_at, workspace_id, session_id) > ($2::timestamptz, $3::uuid, $4)
 ORDER BY started_at, workspace_id, session_id LIMIT $5`;

/**
 * CVL-582 S18 part 3 (owner 1a): the brotli packs written before packs became gzip, converted over a few nights. The
 * night sweep runs the packer on recordings packed before the gzip writer ran everywhere (`brotliBefore`, REC_PACK_BR_BEFORE:
 * the later of the Railway replay-pack and replay-sweep redeploys on #1831's sha, not the Vercel deploy; an hourly run
 * on the old image in between still writes brotli),
 * oldest first: packOne folds a `pack.json.br` into `pack.json.gz` (deleting it after the gzip one is checked), and the
 * stamp moves packed_at to this run (matching the old one, `packed_was`), so each recording leaves the queue once,
 * converted or found already gzip. Paged by started_at, which idx_replay_recordings_started (0508) serves: packed_at has
 * no index, and started_at <= packed_at, so `started_at < cutoff` keeps every candidate (the same started_at keyset as
 * the cooled pass, CVL-582 S3). A row with no started_at is not reached.
 */
const BROTLI_WHERE = `format = 'rec1' AND packed_at IS NOT NULL AND packed_at < $1::timestamptz AND started_at < $1::timestamptz AND object_path IS NOT NULL`;
const BROTLI_CANDIDATES_SQL = `SELECT workspace_id, session_id, object_path, upload_count,
       to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started_at,
       to_char(packed_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS packed_was
  FROM replay_recordings
 WHERE ${BROTLI_WHERE} AND (started_at, workspace_id, session_id) > ($2::timestamptz, $3::uuid, $4)
 ORDER BY started_at, workspace_id, session_id LIMIT $5`;

/** How many rec1 recordings a run would pack: the dry run's number, from the same predicate. */
export async function countCooledRecRecordings(driver: PgDriver, now: Date = new Date()): Promise<number> {
  const cooled = new Date(now.getTime() - REC_PACK_COOL_MS).toISOString();
  const [row] = await driver.query<{ n: number }>(`SELECT count(*)::int AS n FROM replay_recordings WHERE ${CANDIDATE_WHERE}`, [cooled]);
  return row?.n ?? 0;
}

export async function packCooledRecRecordings(
  driver: PgDriver,
  store: ReplayObjectStore,
  now: Date = new Date(),
  opts: { batch?: number; budgetMs?: number; concurrency?: number; maxRawBytes?: number; reads?: number; signal?: AbortSignal; brotliBefore?: string;
    /** CVL-753: the brotli→gzip night also re-scrubs (REC_PACK_RESCRUB=1, default off; the Orch's switch and kill switch). */
    rescrub?: boolean;
    /** CVL-1002: removals through one paced lane, at most this many objects a second (unset: each recording removes its
     *  own files inline, as the night sweep does). */
    removePerSec?: number;
    /** CVL-1002: the paced lane's time from the run's start (default REC_PACK_REMOVE_BUDGET_MS). */
    removeBudgetMs?: number;
    /** Test seam: the lane's wait between calls. */
    sleep?: (ms: number) => Promise<void> } = {},
): Promise<RecPackResult> {
  // Review #1838: a cutoff after this run would bring every recording back each night (the stamp sets packed_at to
  // `now`, still before it): clamped to the run (replay-sweep skips the pass and says so first).
  const brotli = opts.brotliBefore ? new Date(Math.min(Date.parse(opts.brotliBefore), now.getTime())).toISOString() : null;
  const cooled = brotli ?? new Date(now.getTime() - REC_PACK_COOL_MS).toISOString();
  const batch = Math.max(1, Math.trunc(opts.batch ?? REC_PACK_BATCH));
  const deadline = Date.now() + (opts.budgetMs ?? REC_PACK_BUDGET_MS);
  const maxRaw = opts.maxRawBytes ?? REC_PACK_MAX_RAW_BYTES;
  const reads = Math.max(1, Math.trunc(opts.reads ?? REC_PACK_READS));
  const out: RecPackResult = { packed: 0, empty: 0, uploads: 0, bytes: 0, moved: 0, gone: 0, oversize: 0, more: false, stopped: false, deferred: [], retried: 0, connectionRetried: 0, connectionDeferred: 0, rescrubbed: 0, rescrubOversize: 0, rescrubKept: [], removed: 0, removalsFinished: 0, removalsLeft: 0, failed: [], failedCauses: {}, readsRetried: 0, readRetrySaved: 0 };

  /** A recording failed: its reason, with what failed (failureCause) when the message alone does not say, counted, and
   *  the UTC time it was caught (" at HH:MM:SSZ", CVL-1000 follow-up: where in the five-minute cycle failures fall). */
  const failRecording = (session: string, message: string, error: unknown): void => {
    const why = failureCause(error);
    out.failed.push(`${session}: ${message.slice(0, 160)}${why?.suffix ?? ''} at ${new Date().toISOString().slice(11, 19)}Z`);
    if (why) out.failedCauses[why.key] = (out.failedCauses[why.key] ?? 0) + 1;
  };

  const stamp = async (r: Candidate): Promise<boolean> =>
    (await driver.query<{ n: number }>(
      `UPDATE replay_recordings SET packed_at = $3::timestamptz
        WHERE workspace_id = $1 AND session_id = $2 AND upload_count = $4
          AND ${brotli ? 'packed_at = $5::timestamptz' : 'packed_at IS NULL'}
        RETURNING 1 AS n`,
      [r.workspace_id, r.session_id, now.toISOString(), r.upload_count, ...(brotli ? [r.packed_was] : [])],
    )).length > 0;
  const kept = (r: Candidate) => { if (out.rescrubKept.length < 200) out.rescrubKept.push(r.session_id); };
  const stillThere = async (r: Candidate): Promise<boolean> =>
    (await driver.query('SELECT 1 AS n FROM replay_recordings WHERE workspace_id = $1 AND session_id = $2', [r.workspace_id, r.session_id])).length > 0;

  // Set by the first BACK_OFF failure anywhere in the run; every recording's readers check it.
  let stopped = false;

  /**
   * CVL-1002 (CVA-158): THE REMOVAL LANE. With removePerSec, a recording whose pack is written and checked hands its
   * loose files here and its worker moves on, so packing runs as fast as before. One call at a time, up to
   * REC_PACK_REMOVE_CALL_MAX objects, at most removePerSec objects a second: Storage queues a job for every object it
   * [removed when published: a note that named a real site or a private business detail]
   * succeeds. A call that fails leaves its recordings packed and unstamped with their loose files (the reader serves
   * the pack plus any file not in it), deferred; the next run finishes each from its pack alone (packOne).
   */
  const pace = opts.removePerSec && opts.removePerSec > 0 ? opts.removePerSec : 0;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  /**
   * CVL-1000 follow-up (owner Q52, made true for HTTP/2): a store read or list that got no HTTP answer (isConnectionLevel:
   * a reset socket, an HTTP/2 stream reset or GOAWAY) is tried once more after a short jittered pause; a second failure
   * throws as before. A connection event fails every read in flight on it at once, so one failed read no longer fails
   * the recording. An answered error is never retried here. `tally.n` counts this recording's retries.
   */
  const onceMore = async <T>(call: () => Promise<T>, tally: { n: number }): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      if (!isConnectionLevel(error) || stopped || opts.signal?.aborted) throw error;
      await sleep(REC_PACK_READ_RETRY_PAUSE_MS + Math.floor(Math.random() * REC_PACK_READ_RETRY_PAUSE_MS));
      if (stopped || opts.signal?.aborted) throw error; // a stop or an abort during the pause: no second try
      tally.n += 1;
      out.readsRetried += 1;
      return await call();
    }
  };
  const removeUntil = Date.now() + (opts.removeBudgetMs ?? REC_PACK_REMOVE_BUDGET_MS);
  type Removal = { session: string; paths: string[]; settle: () => Promise<void> };
  const removals: Removal[] = [];
  let running = false;
  let lane: Promise<void> = Promise.resolve();
  async function drain(): Promise<void> {
    // `running` is cleared in the same turn as the check that ends the lane (or by anything it throws), so a removal
    // queued after it starts a new lane and endRemovals never waits on a finished one.
    try {
      for (;;) {
        if (removals.length === 0 || stopped || opts.signal?.aborted || Date.now() >= removeUntil) return;
        const take: Removal[] = [];
        let n = 0;
        while (removals.length > 0 && (take.length === 0 || n + removals[0]!.paths.length <= REC_PACK_REMOVE_CALL_MAX)) {
          const next = removals.shift()!;
          take.push(next);
          n += next.paths.length;
        }
        const started = Date.now();
        try {
          await store.removeMany(take.flatMap((x) => x.paths));
          out.removed += n;
          for (const x of take) {
            try {
              await x.settle();
            } catch (error) {
              failRecording(x.session, String((error as Error)?.message ?? error), error);
            }
          }
        } catch (error) {
          // The worker's rule for reads: a 502/504, a timeout or a call that got no answer (CVL-1000: isConnectionLevel)
          // is left for the next run, which finishes it from the pack; a back-off (503, 429) stops the run as a read's
          // does; anything else fails the recording. Either way nothing is stamped and the pack holds every loose file,
          // so playback is unchanged.
          const message = String((error as Error)?.message ?? error);
          const unanswered = isConnectionLevel(error);
          const transient = storeTimedOut(error) || unanswered || REMOVAL_TRANSIENT.test(message);
          if (!transient && BACK_OFF.test(message)) stopped = true;
          if (unanswered) out.connectionDeferred += take.length;
          for (const x of take) {
            if (transient) {
              out.deferred.push(x.session);
              console.warn(`rec pack: ${x.session} removal left for the next run after "${message.slice(0, 80)}"${failureCause(error)?.suffix ?? ''}`);
            } else failRecording(x.session, message, error);
          }
        }
        await sleep(Math.max(0, Math.ceil((n * 1000) / pace) - (Date.now() - started)));
      }
    } finally {
      running = false;
    }
  }

  const queueRemoval = (x: Removal) => {
    removals.push(x);
    if (!running) {
      running = true;
      lane = drain();
    }
  };
  /** Every answer of the run goes through here: the lane drained (or stopped), what it did not reach counted as left. */
  const endRun = async (): Promise<RecPackResult> => {
    while (running) await lane;
    out.removalsLeft = removals.length;
    // A back-off the lane met after packing ended stops the run all the same, and what it left is more to do.
    if (stopped) out.stopped = true;
    if (stopped || out.removalsLeft > 0) out.more = true;
    if (opts.signal?.aborted) {
      // CVL-499 S1b: the packer lock was lost (withRecPackLock): what was in flight finished, nothing new started; and
      // (CVL-1002) the lane started no call after it, wherever in the run it was lost.
      out.failed.push('rec1 pack lock lost mid-run: no new recording started');
      out.more = true;
      out.stopped = true;
    }
    return out;
  };

  /**
   * Every file, `reads` at a time, in `paths` order. The first failure here, or a BACK_OFF anywhere in
   * the run, starts no new read; the reads in flight finish, then a BACK_OFF failure is thrown ahead of
   * any other so the run stops. A recording halted only by the run's stop throws RUN_STOPPED (not named).
   * Memory: a recording's gz bytes are all held until it is parsed, so the peak is ~REC_PACK_CONCURRENCY
   * recordings' gz bytes plus their parsed uploads, as before this change (reads were sequential but kept).
   */
  async function readAll(paths: string[], tally: { n: number }): Promise<Uint8Array[]> {
    const got: Uint8Array[] = [];
    const errors: unknown[] = [];
    let next = 0;
    const reader = async (): Promise<void> => {
      while (!stopped && errors.length === 0 && next < paths.length) {
        const i = next++;
        try {
          const gz = await onceMore(() => store.get(paths[i]!), tally);
          if (!gz) throw new Error(`${paths[i]} listed but missing`);
          got[i] = gz;
        } catch (error) {
          errors.push(error);
          // A timed-out read stops only this recording's reads: the worker tries it once more (storeTimedOut).
          if (BACK_OFF.test(String((error as Error)?.message ?? error)) && !storeTimedOut(error)) stopped = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(reads, paths.length) }, reader));
    if (errors.length > 0) throw errors.find((e) => BACK_OFF.test(String((e as Error)?.message ?? e))) ?? errors[0];
    if (Object.keys(got).length < paths.length) throw RUN_STOPPED;
    return got;
  }

  /**
   * After a recording's removal (inline, or the lane's call): its stamp, only if no upload landed since the read.
   * CVL-1002: built here, not inside packOne, so a removal waiting in the lane holds these few values and not packOne's
   * scope (V8 keeps a function's captured variables in one context for all its closures: the loose files' bytes and
   * every parsed upload would stay in memory until the lane reached the recording, up to the whole run's worth).
   */
  const settleOf = (r: Candidate, s: { packPath: string; finishing: boolean; wrote: boolean; uploads: number; scrubbed: boolean; tooBig: boolean }) => async (): Promise<void> => {
    if (await stamp(r)) {
      if (s.finishing) {
        out.removalsFinished += 1;
        return;
      }
      out.packed += 1;
      out.uploads += s.uploads;
      if (s.scrubbed) out.rescrubbed += 1;
      if (s.tooBig) { out.rescrubOversize += 1; kept(r); }
    } else if (s.wrote && !(await stillThere(r))) {
      // CVL-499 S1b: erased (workspace erase, shopper redact) between the read and the write. The pack just
      // written holds that visitor's recording and no row points at it, so retention would never remove it.
      try {
        await store.removeMany([s.packPath]);
      } catch (error) {
        // Named in `failed` (the run's marker) so the path is not lost: nothing else will ever list it.
        throw new Error(`${s.packPath}: the pack of an erased recording was not removed (${String((error as Error)?.message ?? error).slice(0, 80)}); remove it by hand`);
      }
      out.gone += 1;
    } else {
      out.moved += 1;
    }
  };

  async function packOne(r: Candidate): Promise<void> {
    const prefix = r.object_path;
    const packPath = prefix + REC_PACK_FILE;
    const brPath = prefix + REC_PACK_BR_FILE;
    const tally = { n: 0 };
    const listed = await onceMore(() => store.list(prefix), tally);
    const files = listed.filter((p) => p !== packPath && p.endsWith('.json.gz'));
    const byName = new Map<string, unknown>();
    // The packs as read: an in-place rewrite that does not read back puts these back (verifiedPut).
    const originals = new Map<string, Uint8Array>();
    // A pack from a run that died before its stamp, or before its deletes, or a brotli one from before S18: what it
    // holds stays. The gzip one is read last: it holds everything the brotli one did.
    for (const path of [brPath, packPath].filter((p) => listed.includes(p))) {
      // CVL-753: fresh, never the CDN's copy from before the last rewrite: a pack built on that would drop what the
      // rewrite folded in, and then the loose files are removed.
      const body = await store.getFresh(path);
      if (!body) throw new Error(`${path} listed but not readable`);
      // CVL-753 r2: a fresh link can still be the CDN's older copy; built on, it drops what the last rewrite folded in.
      const meta = await store.info(path);
      if (!meta || meta.size !== body.length || meta.etag !== s3Etag(body)) throw new Error(`not stamped: ${path} read older than the bucket holds; next run`);
      originals.set(path, body);
      const raw = path === brPath ? brotliDecompressSync(Buffer.from(body), { maxOutputLength: maxRaw }) : gunzipSync(Buffer.from(body), { maxOutputLength: maxRaw });
      const items = JSON.parse(raw.toString('utf8')) as Array<{ name: string; upload: unknown }>;
      for (const i of items) byName.set(i.name, i.upload);
    }
    // CVL-1002: a loose file the pack already holds is not read: the pack's copy wins, as it always did. So a recording
    // a run packed but did not finish removing is finished from its pack alone: nothing read, nothing written again.
    const toRead = files.filter((path) => !byName.has(path.slice(prefix.length)));
    const gzs = await readAll(toRead, tally);
    if (tally.n > 0) out.readRetrySaved += 1;
    toRead.forEach((path, i) => byName.set(path.slice(prefix.length), JSON.parse(gunzipSync(Buffer.from(gzs[i]!)).toString('utf8'))));
    if (byName.size === 0) {
      if (await stamp(r)) out.empty += 1;
      else out.moved += 1;
      return;
    }
    // CVL-753 (owner, 3 Nov: "Re-scrub stored data"): the brotli→gzip night already reads every older recording, so
    // it runs today's ingest rules over each upload; a pack is written only when that changed something. The hourly
    // packer does not: what it packs was scrubbed at ingest.
    let scrubbed = false;
    let tooBig = false;
    // The reader's order: plain string order of `<page>/<seq>.json.gz` (replay-object.mjs).
    const itemsOf = () => [...byName.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((name) => ({ name, upload: byName.get(name) }));
    let raw: Buffer | null = null;
    if (brotli && opts.rescrub) {
      const stored = new Map(byName); // rescrubUpload never mutates an upload: these are the stored ones
      for (const [name, upload] of byName) {
        const next = rescrubUpload(upload);
        if (next.changed) { byName.set(name, next.upload); scrubbed = true; }
      }
      // CVL-753 review (#2120): a pack near the cap can grow past it once re-scrubbed (a masked digit is 1 → 3 bytes).
      // Then its uploads go back as stored and it takes the normal path: a brotli pack is still converted to gzip (a
      // browser cannot read brotli through a signed link), a gzip one is only marked checked; counted either way.
      if (scrubbed) {
        raw = Buffer.from(JSON.stringify(itemsOf()));
        if (raw.length > maxRaw) {
          for (const [name, upload] of stored) byName.set(name, upload);
          scrubbed = false;
          tooBig = true;
          raw = null;
        }
      }
    }
    // S18 part 3: a brotli pack is rewritten as gzip even with no loose file to fold in.
    const wrote = toRead.length > 0 || listed.includes(brPath) || scrubbed;
    // CVL-1002: packed by an earlier run whose removal did not finish: only the removal and the stamp are left.
    const finishing = !wrote && files.length > 0;
    if (wrote) {
      raw ??= Buffer.from(JSON.stringify(itemsOf()));
      if (raw.length > maxRaw) {
        out.oversize += 1;
        return;
      }
      const body = await compress(raw, { level: constants.Z_BEST_COMPRESSION });
      // CVL-499 S1b: no write and no delete once the packer lock is lost (withRecPackLock).
      if (opts.signal?.aborted) throw RUN_STOPPED;
      try {
        await verifiedPut(store, packPath, new Uint8Array(body), originals.get(packPath) ?? null);
      } catch (error) {
        if (!TOO_BIG_TO_STORE.test(String((error as Error)?.message ?? error))) throw error;
        // CVL-760: the gzip pack is over the bucket's size limit, as the raw limit above: nothing is deleted. A brotli
        // pack (the night's repack) still plays through the bytes path, so it is kept and the recording is stamped: it
        // leaves the campaign instead of failing every night. In the hourly pass the loose files stay, unstamped.
        // CVL-753 (agreed with CVL-760's author): re-scrubbed, that brotli pack is written back with the re-scrubbed
        // uploads (it fit as brotli before), so the recording does not keep what the old rules let through. A brotli
        // write refused as too big as well keeps the pack as it was.
        let wroteBack = false;
        if (brotli && scrubbed && listed.includes(brPath)) {
          const br = await compressBrotli(raw, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } });
          if (opts.signal?.aborted) throw RUN_STOPPED;
          try {
            await verifiedPut(store, brPath, new Uint8Array(br), originals.get(brPath) ?? null);
            wroteBack = true;
          } catch (again) {
            if (!TOO_BIG_TO_STORE.test(String((again as Error)?.message ?? again))) throw again;
          }
        }
        if (brotli && !(await stamp(r))) out.moved += 1;
        else {
          out.oversize += 1;
          if (wroteBack) out.rescrubbed += 1;
          else if (scrubbed) kept(r);
        }
        return;
      }
      out.bytes += body.length;
    }
    const settle = settleOf(r, { packPath, finishing, wrote, uploads: byName.size, scrubbed, tooBig });
    const removing = wrote && listed.includes(brPath) ? [...files, brPath] : files;
    if (removing.length === 0) return settle();
    if (opts.signal?.aborted) throw RUN_STOPPED;
    if (pace) {
      queueRemoval({ session: r.session_id, paths: removing, settle });
      return;
    }
    await store.removeMany(removing);
    out.removed += removing.length;
    await settle();
  }

  let after = { started_at: '-infinity', workspace_id: NIL_UUID, session_id: '' };
  for (;;) {
    const rows = await driver.query<Candidate>(brotli ? BROTLI_CANDIDATES_SQL : CANDIDATES_SQL, [cooled, after.started_at, after.workspace_id, after.session_id, batch]);
    let next = 0;
    // The deadline is checked per recording, not per batch: a batch of 500 is ~1 min of reads.
    const worker = async (): Promise<void> => {
      while (!stopped && !opts.signal?.aborted && next < rows.length && Date.now() < deadline) {
        const r = rows[next++]!;
        try {
          await packOne(r);
        } catch (error) {
          if (error === RUN_STOPPED) continue;
          let message = String((error as Error)?.message ?? error);
          let last: unknown = error;
          // CVL-499 (replay-sweep 2026-11-01): one store timeout failed the night and stopped it; packOne is safe to run
          // again (a pack already written is read back, the stamp is conditional), so the recording gets one more try.
          // CVL-1000: so does a store call that got no answer at all.
          const noAnswer = isConnectionLevel(error);
          if ((storeTimedOut(error) || noAnswer) && !stopped && !opts.signal?.aborted) {
            out.retried += 1;
            if (noAnswer) out.connectionRetried += 1;
            console.warn(`rec pack: ${r.session_id} tried again after "${message.slice(0, 80)}"`);
            try {
              await packOne(r);
              continue;
            } catch (again) {
              if (again === RUN_STOPPED) continue;
              message = String((again as Error)?.message ?? again);
              last = again;
            }
          }
          const unanswered = isConnectionLevel(last);
          if ((TRANSIENT_READ.test(message) && !BACK_OFF.test(message)) || unanswered) {
            // CVL-760: its packed_at stays NULL (or at the brotli stamp), so the next run tries it again.
            // CVL-1000: a second no-answer too; three runs in a row still fail the run (scripts/replay-pack.ts).
            out.deferred.push(r.session_id);
            if (unanswered) out.connectionDeferred += 1;
            console.warn(`rec pack: ${r.session_id} left for the next run after "${message.slice(0, 80)}"${failureCause(last)?.suffix ?? ''}`);
            continue;
          }
          failRecording(r.session_id, message, last);
          if (BACK_OFF.test(message)) stopped = true;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? REC_PACK_CONCURRENCY) }, worker));
    if (opts.signal?.aborted) return endRun();
    if (stopped || next < rows.length || (rows.length === batch && Date.now() >= deadline)) {
      out.more = true;
      out.stopped = stopped;
      return endRun();
    }
    if (rows.length < batch) return endRun();
    const last = rows[rows.length - 1]!;
    after = { started_at: last.started_at, workspace_id: last.workspace_id, session_id: last.session_id };
  }
}
