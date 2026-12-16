import type { PgDriver } from './driver';

/**
 * CVL-156 S9b — replay storage, retention and playback. The sweep that deletes
 * past retention is `replay-sweep.ts`. The legacy cvl pack that moved cooled chunks
 * into Storage (`replay-pack.ts`) is retired with the cvl lane (CVL-582 S11); the
 * objects it wrote are still read and deleted on the same clock.
 *
 * Owner lock (2026-08-14): 10% of sessions, 30 days, 1000 recordings per tenant
 * per retention period. Those are product settings, not safety nets — they came
 * from the owner and they are what the read enforces.
 */

export const REPLAY_SAMPLE_RATE = 1;
// The one definition lives in a leaf with no imports, so `'use client'` code
// can read it without the package barrel pulling `pg` into the browser
// bundle (CVL-204). Re-exported here so every server caller is unchanged.
export { REPLAY_RETENTION_DAYS } from './replay-retention';
import { REPLAY_RETENTION_DAYS } from './replay-retention';
import { STORED_CHANNEL, aliasOf } from '../../../apps/web/channel-sql.mjs';
import { PAID_PLANS_OPEN } from './paid-plans';
import { recordingsCapped, replayAdmission } from './usage-counters';
/**
 * 0 = no cap. Owner decision 2026-08-14: record every session for the full
 * retention window, however many there are.
 *
 * The count cap was sized for 10% sampling and would have become the real
 * limit rather than the rate — at ~83 sessions/day it bound after 12 days of a
 * 30-day window, silently refusing NEW recordings for the rest of it. Retention
 * is the bound now, which is the honest one: a recording exists for 30 days and
 * then it does not.
 *
 * Removing it does not leave the lane unbounded. Three limits remain and they
 * are the ones that actually stop abuse rather than ordinary traffic: the
 * per-session byte cap, the per-chunk size cap, and the per-workspace+sender
 * rate limit on the ingest route.
 */
export const REPLAY_MAX_RECORDINGS_PER_TENANT = 0;
/** Payload cap per session, the S10a-shaped safety net. */
export const REPLAY_MAX_BYTES_PER_SESSION = 2_000_000;

/**
 * How many chunks one playback will read.
 *
 * The byte ceiling above bounds a session's SIZE; nothing bounded its row
 * COUNT, so a session made of many small flushes still turned one GET into an
 * unbounded read, an unbounded `JSON.parse` inside the handler and an unbounded
 * response body. The house pattern is one directory over — `sessionTimeline`
 * fetches `LIMIT n + 1`, keeps `n`, and reports the overflow.
 *
 * 2,000 is far past anything the recorder produces: it flushes every 40 events
 * or 5 idle seconds, so a session would need over two hours of continuous
 * activity to reach it, and the byte ceiling stops it long before that. It is a
 * backstop, not a product setting.
 *
 * A recording that exceeds it is served as its first 2,000 chunks WITH
 * `chunk_limited: true`, which the route passes on and the player states. A
 * silently shortened replay would be a lie about where the visitor stopped —
 * the one thing a recording is opened to find out.
 */
export const REPLAY_MAX_CHUNKS_PER_PLAYBACK = 2_000;

export interface ReplayChunkInput {
  session_id: string;
  seq: number;
  /** BUG-15: per-page-load half of the dedup key (migration 0125). Old tags
   *  omit it; '' preserves their exact pre-fix collision behaviour. */
  page_id?: string;
  payload: string;
  occurred_at: string;
  truncated: boolean;
}

export async function replayEnabled(driver: PgDriver, workspaceId: string): Promise<boolean> {
  const rows = await driver.query<{ replay_enabled: boolean }>(
    `SELECT replay_enabled FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  return rows[0]?.replay_enabled === true;
}

/**
 * The visual replay opt-in — a SECOND gate on top of `replayEnabled`, default
 * off (0104). Visual payloads carry static page text with its words and the
 * page's readable stylesheets, so the ingest route refuses them outright while
 * this is off: a gate, not a server-side redaction, for the same reason the
 * lane never redacts — a rewriting step is a step that can drift. Typed values
 * are length-only in both modes; nothing about this flag changes that.
 */
export async function replayVisualEnabled(driver: PgDriver, workspaceId: string): Promise<boolean> {
  const rows = await driver.query<{ replay_visual_enabled: boolean }>(
    `SELECT replay_visual_enabled FROM workspaces WHERE id = $1`,
    [workspaceId],
  );
  return rows[0]?.replay_visual_enabled === true;
}

/**
 * Store one chunk.
 *
 * Counted and written under a per-tenant advisory lock in one transaction — the
 * same shape S10a's cap needed after review reproduced concurrent batches
 * walking past it. The recording cap is a tenant-wide count, so the lock is
 * keyed on the workspace.
 */
export async function storeReplayChunk(
  driver: PgDriver,
  workspaceId: string,
  chunk: ReplayChunkInput,
  /** `enforce`: the paid-phase switch for the pause (default PAID_PLANS_OPEN); `now` is the clock tests pass; `dayCap` the safety net's. */
  opts: { enforce?: boolean; now?: Date; dayCap?: number } = {},
): Promise<{ stored: boolean; reason: string; truncated: boolean }> {
  return driver.transaction(async (tx) => {
    await tx.exec(`SELECT pg_advisory_xact_lock(hashtext($1))`, [workspaceId]);

    const existing = (
      await tx.query<{ bytes: number; truncated: boolean }>(
        `SELECT bytes, truncated FROM replay_recordings WHERE workspace_id = $1 AND session_id = $2`,
        [workspaceId, chunk.session_id],
      )
    )[0];

    if (!existing) {
      // CVL-447 (owner 2026-10-22): past twice the plan's visits a NEW recording is refused until the 1st (this older
      // door until CVL-582 S11 retires it; storeRecUpload holds the same rule). Free's old hard stop stays gone.
      if ((await replayAdmission(tx, workspaceId, { enforce: opts.enforce ?? PAID_PLANS_OPEN, now: opts.now })).state === 'paused') {
        return { stored: false, reason: 'recording paused: this account passed twice its plan’s visits this month', truncated: false };
      }
      // Owner 2026-10-20: the per-site daily safety net.
      if (await recordingsCapped(tx, workspaceId, opts.now ?? new Date(), opts.dayCap)) {
        return { stored: false, reason: 'daily safety net: this site started the most recordings a site may start in one day', truncated: false };
      }
      // A NEW recording has to fit inside the tenant's recording cap. An
      // existing one is always allowed to continue: refusing mid-session would
      // leave a half-recording that plays as if the visitor stopped.
      // Only counted when a cap is actually in force — otherwise this is a
      // full scan per new session for a number nobody reads.
      const count = REPLAY_MAX_RECORDINGS_PER_TENANT > 0
        ? (
            await tx.query<{ n: number }>(
              `SELECT count(*)::int AS n FROM replay_recordings WHERE workspace_id = $1`,
              [workspaceId],
            )
          )[0]!.n
        : 0;
      if (REPLAY_MAX_RECORDINGS_PER_TENANT > 0 && count >= REPLAY_MAX_RECORDINGS_PER_TENANT) {
        return { stored: false, reason: 'recording cap reached for this period', truncated: false };
      }
      await tx.exec(
        `INSERT INTO replay_recordings (workspace_id, session_id, started_at, last_at, chunk_count, bytes, truncated)
         VALUES ($1,$2,$3,$3,0,0,false)`,
        [workspaceId, chunk.session_id, chunk.occurred_at],
      );
    }

    // The ceiling has to REFUSE, not just record. It used to compute
    // `truncated` and then store the chunk anyway, with nothing ever reading
    // `existing.truncated` to stop — so it bound only a tracker that chose to
    // be bound, and the tracker never even reads the response (`flush()` does
    // `void fetch(...).catch(() => {})`). No attacker is needed: the tracker's
    // 2 MB budget is per PAGE LOAD while the session id is cookie-backed and
    // survives navigation, so an ordinary visitor doing N full page loads
    // wrote N × 2 MB under one session_id.
    //
    // The chunk that CROSSES the ceiling still lands — refusing it would drop
    // payload the visitor already produced and cut the recording mid-flush —
    // so a session is bounded at the ceiling plus one chunk, and every chunk
    // after that is refused with the reason said out loud.
    if ((existing?.bytes ?? 0) >= REPLAY_MAX_BYTES_PER_SESSION) {
      return { stored: false, reason: 'session byte ceiling reached', truncated: true };
    }

    const bytes = (existing?.bytes ?? 0) + chunk.payload.length;
    // `>=`, matching the refusal above exactly. They used to disagree by one
    // byte: a session landing ON the ceiling was refused from the next chunk
    // onward while its row still read `truncated: false`, so the ceiling served
    // a CUT recording as a whole one. The flag has to be set by the same
    // comparison that stops the writing, or it describes a different rule than
    // the one being enforced — the failure `chunk_limited` exists to prevent on
    // the read side.
    const truncated = chunk.truncated || bytes >= REPLAY_MAX_BYTES_PER_SESSION;

    // RETURNING is what makes the accounting honest. The insert is
    // conflict-tolerant because a chunk can genuinely arrive twice: the flush
    // path falls back from sendBeacon to fetch when the 64 KB unload quota
    // refuses the payload, and both can land. Incrementing `chunk_count` and
    // rewriting `bytes` unconditionally after a DO NOTHING counted that retry as
    // new payload — observed in production as chunk_count 5 against 3 stored
    // chunks, with `bytes` inflated to match. Two consequences, both bad: the
    // per-session byte ceiling trips early and marks a whole recording
    // `truncated`, which tells the tracker to stop recording a session that was
    // nowhere near the cap.
    const landed = await tx.query<{ seq: number }>(
      `INSERT INTO replay_chunks (workspace_id, session_id, page_id, seq, payload, occurred_at)
       VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (workspace_id, session_id, page_id, seq) DO NOTHING
       RETURNING seq`,
      [workspaceId, chunk.session_id, chunk.page_id ?? '', chunk.seq, chunk.payload, chunk.occurred_at],
    );
    if (landed.length === 0) {
      // Already have this seq. Report the recording's CURRENT truncation state
      // rather than the one this duplicate would have implied, so a retry cannot
      // talk the tracker into stopping.
      return { stored: false, reason: 'duplicate chunk', truncated: existing?.truncated === true };
    }

    // Both bounds WIDEN and neither moves backwards. Chunks do not arrive in
    // the order they happened: `flush()` falls back from `sendBeacon` to
    // `fetch` when the shared 64 KB unload quota refuses the payload, so a
    // chunk stamped earlier can be persisted later — the reader already sorts
    // on `at` for exactly this reason. A plain `last_at = $3` let a late
    // early chunk REWIND the recording's end, and `last_at` is what admits a
    // recording to the 30-day window and orders the list; a plain `started_at`
    // left alone hid a retention cut, because `retention_cut` is
    // `started_at < cutoff`. `least`/`greatest` make both invariants true by
    // construction rather than by the writer happening to arrive in order.
    await tx.exec(
      `UPDATE replay_recordings
          SET started_at = least(started_at, $3),
              last_at = greatest(last_at, $3),
              chunk_count = chunk_count + 1,
              bytes = $4,
              truncated = $5
        WHERE workspace_id = $1 AND session_id = $2`,
      [workspaceId, chunk.session_id, chunk.occurred_at, bytes, truncated],
    );
    return { stored: true, reason: 'stored', truncated };
  });
}

export interface ReplayRecordingSummary {
  session_id: string;
  started_at: string;
  ended_at: string;
  duration_ms: number;
  chunk_count: number;
  bytes: number;
  truncated: boolean;
  /**
   * This recording began before the retention window and part of it can no
   * longer be served. See `replayPlayback` for why the two surfaces compute it
   * from the same column.
   */
  retention_cut: boolean;
  entry_path: string | null;
  entry_device: string | null;
  entry_channel: string | null;
  event_count: number | null;
  crashed: boolean | null;
}

/**
 * The recordings a human can actually open, most recently active first.
 *
 * ORDERED BY `last_at`, WHICH IS THE COLUMN RETENTION IS COMPUTED FROM, and
 * that agreement is the point. The filter keeps a recording for 30 days after
 * its LAST chunk, so the rows a long window keeps longest are the long-lived
 * ones — the kiosk tab, the polling widget, the cookie-backed session id that
 * survives navigation for weeks. Ordering by `started_at` sorted exactly those
 * under every recording begun since, so a session still being written to a
 * minute ago fell off the bottom of a capped page: the list hid the row
 * retention was working hardest to keep. `session_id` breaks ties so a page
 * boundary is deterministic rather than whatever the plan returns.
 *
 * The row still SHOWS `started_at` — when the visit began is what a reader is
 * looking for — so `apps/web/app/app/replays/page.tsx` names both timestamps
 * and the ordering on the row itself. An ordering nobody can see in the column
 * they are reading looks like a bug.
 *
 * Joined LEFT to `sessions` on purpose: a recording whose session row never
 * landed (the replay lane has its own endpoint and its own rate budget, so the
 * two can disagree) is still listed, with nulls, rather than hidden. A
 * recording you cannot see is indistinguishable from one that was never made.
 *
 * The same retention cutoff `replayPlayback` applies is applied here, so an
 * expired recording is never offered. That is NOT the same as "the player will
 * open everything listed here", which this comment used to claim: the playback
 * route also refuses a recording whose stored chunks parse into no usable
 * event, and no list query can know that without reading every payload. A
 * listed row can therefore still be refused, and the route says which of the
 * two happened so the player never has to guess — see the `reason` field in
 * `apps/web/app/api/sessions/[session_id]/replay/route.ts`.
 *
 * `retention_cut` is the third of those admissions. The row is admitted on
 * `last_at` while `replayPlayback` filters CHUNKS on their own `occurred_at`,
 * so a long-lived session reaches a state where the recording is inside the
 * window and its earliest chunks are not — and `last_at` ordering puts exactly
 * those rows at the top of this list. `started_at` is the first chunk's
 * `occurred_at`, so `started_at < cutoff` is the same predicate the playback
 * filter applies, on the same column retention is defined against; both
 * surfaces read it from here so they can never disagree about one recording.
 *
 * `duration_ms` deliberately STAYS the recording's full span. The alternative
 * — printing the span that can still be served — would need `min(occurred_at)`
 * over `replay_chunks` per row, and the cheap approximation (clamping the
 * start to the cutoff) prints a span whose earliest part may not exist either:
 * a second invented number to cover the first. So the number keeps meaning
 * what its query measured and the flag says what cannot be opened, which is
 * the limit stated in the same breath as the finding.
 *
 * This is a PAGE of the archive, capped at `limit` (500 hard). It is not the
 * count of what is kept; `countReplayRecordings` is.
 */
export async function listReplayRecordings(
  driver: PgDriver,
  workspaceId: string,
  limit = 100,
  now: Date = new Date(),
): Promise<ReplayRecordingSummary[]> {
  const cutoff = new Date(now.getTime() - REPLAY_RETENTION_DAYS * 86_400_000).toISOString();
  const capped = Math.min(Math.max(Math.trunc(limit), 1), 500);
  // `duration_ms` is float8, NOT int4. started_at is fixed at the first chunk
  // and only last_at advances, and a recording is keyed on (workspace,
  // session) alone — a tab held open on a polling widget keeps one session id
  // alive for weeks. Past 24.8 days the span stopped fitting in int4, and
  // Postgres evaluates the target list below the Sort, so ONE such row raised
  // `integer out of range` and took the entire list down with it, LIMIT 1
  // included. Clamping instead would have kept the list alive by printing a
  // duration that was not the recording's.
  return driver.query<ReplayRecordingSummary>(
    `SELECT r.session_id,
            to_char(r.started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
            to_char(r.last_at    AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS ended_at,
            greatest(0, round(extract(epoch from (r.last_at - r.started_at)) * 1000))::float8 AS duration_ms,
            r.chunk_count, r.bytes, r.truncated,
            (r.started_at < $2::timestamptz) AS retention_cut,
            s.entry_path, s.entry_device, ${aliasOf(STORED_CHANNEL, 's')} AS entry_channel, s.event_count, s.crashed
       FROM replay_recordings r
       LEFT JOIN sessions s
              ON s.workspace_id = r.workspace_id AND s.session_id = r.session_id
      WHERE r.workspace_id = $1 AND r.last_at >= $2::timestamptz
      ORDER BY r.last_at DESC, r.session_id DESC
      LIMIT ${capped}`,
    [workspaceId, cutoff],
  );
}

/**
 * How many recordings are inside retention — the number the list header claims.
 *
 * `rows.length` is the page size, and printing it next to "30-day retention"
 * told an owner with thousands of retained recordings that 100 were kept, so
 * the cut read as data deleted on schedule. A number shown to an owner has to
 * come from a query that counted it; this is that query.
 *
 * ponytail: there is still no pagination, so the rows past the page are counted
 * but not reachable. The screen says that in words now — "the other N cannot be
 * opened from here yet" — because a true total next to an unreachable tail
 * reads as "scroll for the rest". The upgrade path is a keyset cursor on
 * (last_at DESC, session_id DESC), matching the list's ORDER BY and the same
 * shape the timeline reader already uses — not an OFFSET.
 */
export async function countReplayRecordings(
  driver: PgDriver,
  workspaceId: string,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(now.getTime() - REPLAY_RETENTION_DAYS * 86_400_000).toISOString();
  const rows = await driver.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM replay_recordings
      WHERE workspace_id = $1 AND last_at >= $2::timestamptz`,
    [workspaceId, cutoff],
  );
  return rows[0]?.n ?? 0;
}

export interface ReplayPlayback {
  session_id: string;
  started_at: string;
  ended_at: string;
  truncated: boolean;
  /** The read stopped at `REPLAY_MAX_CHUNKS_PER_PLAYBACK`; there is more. */
  chunk_limited: boolean;
  /**
   * The recording began before the retention window, so the chunks that make
   * up its earliest part are not in this response and the playback starts
   * later than `started_at`.
   */
  retention_cut: boolean;
  chunks: Array<{ seq: number; payload: string }>;
}

/**
 * Read a recording for playback — or null when there is nothing playable.
 *
 * Retention is enforced HERE, on the read, not only by a sweep. A sweep that
 * has not run yet would otherwise serve a recording the owner was told is gone,
 * and "deleted after 30 days" has to be true at the moment someone asks.
 *
 * It is enforced on TWO timestamps that do not move together, and that is what
 * `retention_cut` reports. The recording is admitted on `last_at` — 30 days
 * after its LAST chunk — while the chunks below are filtered on their own
 * `occurred_at`. A cookie-backed session id survives navigation for weeks, so
 * a recording that began 40 days ago and was written to a minute ago is
 * admitted whole and served as its surviving chunks only: the player opens one
 * chunk of two and starts its clock there. Neither existing flag covers it —
 * `truncated` says the RECORDING stopped, `chunk_limited` says the READ
 * stopped, and this is the WINDOW moving underneath a recording that is still
 * being written. A third fact, so a third field; folding it into either would
 * make both mean "something is missing, work out what".
 *
 * The predicate is `started_at < cutoff` rather than a count of the chunks
 * this read filtered out. `started_at` is the first chunk's `occurred_at`, so
 * the two agree on every recording — and when the sweep has already deleted
 * the expired chunks the count would read zero while the earliest part of the
 * recording is just as gone. `listReplayRecordings` computes the same
 * predicate on the same column, so the row and the player never disagree.
 */
export async function replayPlayback(
  driver: PgDriver,
  workspaceId: string,
  sessionId: string,
  now: Date = new Date(),
): Promise<ReplayPlayback | null> {
  const cutoff = new Date(now.getTime() - REPLAY_RETENTION_DAYS * 86_400_000).toISOString();
  const rec = (
    await driver.query<{ started_at: string; last_at: string; truncated: boolean; retention_cut: boolean }>(
      `SELECT started_at, last_at, truncated, (started_at < $3::timestamptz) AS retention_cut
         FROM replay_recordings
        WHERE workspace_id = $1 AND session_id = $2 AND last_at >= $3::timestamptz`,
      [workspaceId, sessionId, cutoff],
    )
  )[0];
  if (!rec) return null;

  const rows = await driver.query<{ seq: number; payload: string }>(
    `SELECT seq, payload FROM replay_chunks
      WHERE workspace_id = $1 AND session_id = $2 AND occurred_at >= $3::timestamptz
      ORDER BY occurred_at ASC, page_id ASC, seq ASC
      LIMIT $4`,
    [workspaceId, sessionId, cutoff, REPLAY_MAX_CHUNKS_PER_PLAYBACK + 1],
  );
  if (rows.length === 0) return null;

  // One row over the bound is fetched purely to know whether there were more.
  const chunkLimited = rows.length > REPLAY_MAX_CHUNKS_PER_PLAYBACK;

  return {
    session_id: sessionId,
    started_at: rec.started_at,
    ended_at: rec.last_at,
    truncated: rec.truncated,
    chunk_limited: chunkLimited,
    retention_cut: rec.retention_cut,
    chunks: chunkLimited ? rows.slice(0, REPLAY_MAX_CHUNKS_PER_PLAYBACK) : rows,
  };
}

/** The one place the retention boundary is computed. */
export function retentionCutoff(now: Date = new Date()): string {
  return new Date(now.getTime() - REPLAY_RETENTION_DAYS * 86_400_000).toISOString();
}
