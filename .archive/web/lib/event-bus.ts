import { getDb, type PgListener } from '@convertlyft/db';

export type { PgListener } from '@convertlyft/db';

/**
 * The event bus feeding the SSE live stream (CVL-132 / CVL-134).
 *
 * SPEED-SCALE-BUILD B3: ingest no longer publishes. A NOTIFY per accepted event
 * cost a round trip on the shared pool and queued every notifying commit behind
 * Postgres' global notify lock (evidence/scale.md §2a). The live stream now
 * reads what ingest already stored: while a viewer is connected, the poll
 * transport below reads that workspace's events by cursor and hands each one
 * to the viewer as the same full frame (`StreamEventPayload`). Nothing is
 * held open when nobody watches; ingest-only instances never poll.
 *
 * `createPgTransport` (LISTEN/NOTIFY) is no longer selected by any route; it
 * stays with its tests in 86-event-bus-transport until its removal is agreed.
 */

export interface StreamEventPayload {
  event_id: string;
  event_key: string;
  visitor_id: string;
  /** Null when the workspace has no stage-model funnel (the event is still stored). */
  funnel_id: string | null;
  stage_key: string | null;
  unmapped: boolean;
  occurred_at: string;
  received_at: string;
  properties: Record<string, unknown>;
}

export interface EventBusTransport {
  /** Never rejects in the default transports; failures are logged, not thrown. */
  publish(workspaceId: string, payload: StreamEventPayload): Promise<void>;
  subscribe(workspaceId: string, cb: (payload: StreamEventPayload) => void): () => void;
  /** ok=true only while the live channel works; error≠null = degraded loudly. A transport may scope it to a workspace. */
  health(workspaceId?: string): { ok: boolean; error: string | null };
}

export const NOTIFY_CHANNEL = 'cvl_events';

/**
 * Postgres rejects NOTIFY payloads at 8000 bytes ("payload string too long"
 * — spike-proven on pglite, same limit as real Postgres). Envelopes over
 * this threshold ship with `properties` replaced by `{"_trimmed": true}` and
 * every other field intact, so subscribers can tell trimmed from empty. The
 * poll backfill reads full properties from the database — a stated, deliberate
 * divergence (CVL-132 panel finding #2).
 */
const NOTIFY_LIMIT_BYTES = 7800;

const RECONNECT_CAP_MS = 30_000;

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// ---------------------------------------------------------------------------
// Postgres LISTEN/NOTIFY transport (no longer selected; see the header)
// ---------------------------------------------------------------------------

export interface PgTransportOptions {
  /** Sends one NOTIFY. */
  notify(json: string): Promise<void>;
  createListener(): PgListener;
  /** Base reconnect delay; doubles per consecutive failure, capped at 30s. */
  reconnectDelayMs?: number;
}

export function createPgTransport(opts: PgTransportOptions): EventBusTransport {
  const baseDelay = opts.reconnectDelayMs ?? 1000;
  const subs = new Map<string, Set<(payload: StreamEventPayload) => void>>();
  let subCount = 0;
  let listener: PgListener | null = null;
  let starting = false;
  let attempts = 0;
  // Bumped when the last subscriber leaves: orphans in-flight starts and timers.
  let generation = 0;
  // Idle/starting = {ok:false, error:null}; established = ok:true; failed = error set.
  let health: { ok: boolean; error: string | null } = { ok: false, error: null };

  function dispatch(raw: string): void {
    let envelope: { workspace_id?: unknown; payload?: unknown };
    try {
      envelope = JSON.parse(raw) as { workspace_id?: unknown; payload?: unknown };
    } catch {
      return; // Malformed frame on the channel — never a subscriber's problem.
    }
    if (typeof envelope.workspace_id !== 'string' || envelope.payload === undefined) return;
    const set = subs.get(envelope.workspace_id);
    if (!set) return;
    for (const cb of [...set]) cb(envelope.payload as StreamEventPayload);
  }

  function scheduleReconnect(gen: number): void {
    attempts += 1;
    const delay = Math.min(baseDelay * 2 ** (attempts - 1), RECONNECT_CAP_MS);
    const timer = setTimeout(() => {
      if (gen === generation && subCount > 0 && !listener) startListener(gen);
    }, delay);
    (timer as { unref?: () => void }).unref?.();
  }

  function onListenerDown(gen: number, err: unknown): void {
    if (gen !== generation) return;
    const dead = listener;
    listener = null;
    health = { ok: false, error: `LISTEN connection lost: ${errorMessage(err)}` };
    console.error('[event-bus] LISTEN connection lost — reconnecting:', errorMessage(err));
    if (dead) void dead.stop().catch(() => {});
    if (subCount > 0) scheduleReconnect(gen);
  }

  function startListener(gen: number): void {
    if (starting || listener) return;
    starting = true;
    void (async () => {
      try {
        const candidate = opts.createListener();
        await candidate.start(dispatch, (err) => onListenerDown(gen, err));
        if (gen !== generation) {
          void candidate.stop().catch(() => {});
          return;
        }
        listener = candidate;
        attempts = 0;
        health = { ok: true, error: null };
      } catch (err) {
        health = { ok: false, error: `LISTEN unavailable: ${errorMessage(err)}` };
        console.error(
          '[event-bus] LISTEN unavailable — live push degraded to poll backfill:',
          errorMessage(err),
        );
        if (gen === generation && subCount > 0) scheduleReconnect(gen);
      } finally {
        starting = false;
        // A teardown+resubscribe can land while a start is in flight: the
        // resubscribe's startListener() bails on the `starting` flag and the
        // resolved candidate gets orphaned by the generation bump. Whoever
        // is subscribed NOW still needs a listener — start one for them.
        if (!listener && gen !== generation && subCount > 0) {
          startListener(generation);
        }
      }
    })();
  }

  function teardown(): void {
    generation += 1;
    attempts = 0;
    const open = listener;
    listener = null;
    health = { ok: false, error: null };
    if (open) void open.stop().catch(() => {});
  }

  return {
    async publish(workspaceId, payload) {
      try {
        let envelope = JSON.stringify({ workspace_id: workspaceId, payload });
        if (Buffer.byteLength(envelope, 'utf8') > NOTIFY_LIMIT_BYTES) {
          envelope = JSON.stringify({
            workspace_id: workspaceId,
            payload: { ...payload, properties: { _trimmed: true } },
          });
        }
        await opts.notify(envelope);
      } catch (err) {
        // The event is already durably inserted; liveness degrades to the
        // poll backfill until the next event. Never the caller's failure.
        console.error(
          '[event-bus] publish failed — event stored, live push skipped:',
          errorMessage(err),
        );
      }
    },
    subscribe(workspaceId, cb) {
      let set = subs.get(workspaceId);
      if (!set) {
        set = new Set();
        subs.set(workspaceId, set);
      }
      set.add(cb);
      subCount += 1;
      // Lazy lifecycle: the LISTEN connection exists only while someone is
      // watching — ingest-only instances never hold one (CVL-132 finding #6).
      if (subCount === 1) startListener(generation);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        set.delete(cb);
        if (set.size === 0) subs.delete(workspaceId);
        subCount -= 1;
        if (subCount === 0) teardown();
      };
    },
    health: () => ({ ...health }),
  };
}

// ---------------------------------------------------------------------------
// Poll transport (B3): the stream reads the stored events by cursor.
// ---------------------------------------------------------------------------

/** One viewer's latency bound: a stored event reaches it within one interval plus its queries. */
export const POLL_INTERVAL_MS = 1000;
/**
 * received_at is stamped before ~15 queries and the event's commit, and a pool
 * wait (up to 3 s) or a slow query (timeout 10 s) can land the commit well
 * after the cursor has passed its stamp. Every poll therefore re-reads this
 * far back from the cursor and skips the ids it already sent; the sent-id set
 * only holds ids inside that window, so it is bounded by one window of events.
 *
 * The first poll looks back too (from the moment the viewer connected), so an
 * event stamped just before the connect but committed after it is not lost.
 * The cost is stated: a viewer may get up to this much history on connect.
 * Nothing stamped earlier than connect minus this window is ever sent.
 */
export const POLL_LOOKBACK_MS = 30_000;
/** Rows per read; a tick keeps reading while a read comes back full, up to POLL_MAX_PAGES. */
export const POLL_BATCH = 200;
const POLL_MAX_PAGES = 10;

export interface PollTransportOptions {
  /** Events received at or after `since`, oldest first, minus `exclude`, at most `limit`. */
  fetchSince(workspaceId: string, since: string, exclude: readonly string[], limit: number): Promise<StreamEventPayload[]>;
  intervalMs?: number;
  lookbackMs?: number;
  batch?: number;
}

type Health = { ok: boolean; error: string | null };

export function createPollTransport(opts: PollTransportOptions): EventBusTransport {
  const intervalMs = opts.intervalMs ?? POLL_INTERVAL_MS;
  const lookbackMs = opts.lookbackMs ?? POLL_LOOKBACK_MS;
  const batch = opts.batch ?? POLL_BATCH;
  // Per workspace: idle/unknown = {ok:false, error:null}; last poll ok = ok; last poll failed = error set.
  const health = new Map<string, Health>();
  const viewers = new Map<string, number>();

  return {
    // Ingest stores; viewers read. Nothing is published.
    async publish() {},
    subscribe(workspaceId, cb) {
      viewers.set(workspaceId, (viewers.get(workspaceId) ?? 0) + 1);
      let cursor = Date.now();
      const sent = new Map<string, number>();
      let active = true;
      let polling = false;

      const poll = async () => {
        if (polling || !active) return;
        polling = true;
        try {
          const since = cursor - lookbackMs;
          for (const [id, at] of sent) if (at < since) sent.delete(id);
          const sinceIso = new Date(since).toISOString();
          for (let page = 0; page < POLL_MAX_PAGES; page++) {
            const rows = await opts.fetchSince(workspaceId, sinceIso, [...sent.keys()], batch);
            health.set(workspaceId, { ok: true, error: null });
            for (const row of rows) {
              if (!active) return;
              if (sent.has(row.event_id)) continue;
              const at = Date.parse(row.received_at);
              sent.set(row.event_id, at);
              if (at > cursor) cursor = at;
              cb(row);
            }
            if (rows.length < batch) break;
          }
        } catch (err) {
          health.set(workspaceId, { ok: false, error: `live poll failed: ${errorMessage(err)}` });
          console.error('[event-bus] live poll failed — retrying next tick:', errorMessage(err));
        } finally {
          polling = false;
        }
      };

      const timer = setInterval(() => void poll(), intervalMs);
      // A poll must never hold the process open (Node timer; no-op elsewhere).
      (timer as { unref?: () => void }).unref?.();
      return () => {
        if (!active) return;
        active = false;
        clearInterval(timer);
        const left = (viewers.get(workspaceId) ?? 1) - 1;
        if (left > 0) viewers.set(workspaceId, left);
        else {
          viewers.delete(workspaceId);
          health.delete(workspaceId);
        }
      };
    },
    health: (workspaceId) => ({ ...(health.get(workspaceId ?? '') ?? { ok: false, error: null }) }),
  };
}

// ---------------------------------------------------------------------------
// Module seam used by the stream route.
// ---------------------------------------------------------------------------

interface TransportBag {
  override?: EventBusTransport | null;
  poll?: EventBusTransport;
}

const BAG_KEY = '__convertlyftEventBusTransports__';

function bag(): TransportBag {
  const g = globalThis as Record<string, unknown>;
  if (!g[BAG_KEY]) g[BAG_KEY] = {};
  return g[BAG_KEY] as TransportBag;
}

function activeTransport(): EventBusTransport {
  const transports = bag();
  if (transports.override) return transports.override;
  if (!transports.poll) {
    transports.poll = createPollTransport({
      fetchSince: async (workspaceId, since, exclude, limit) =>
        (await getDb()).recentEventsSince(workspaceId, since, exclude, limit),
    });
  }
  return transports.poll;
}

/** Feed one SSE viewer. Returns the unsubscribe. */
export function subscribeToWorkspace(
  workspaceId: string,
  cb: (payload: StreamEventPayload) => void,
): () => void {
  return activeTransport().subscribe(workspaceId, cb);
}

/** Surfaced on the SSE stream as a `: live-degraded` comment when error≠null. */
export function eventBusHealth(workspaceId?: string): { ok: boolean; error: string | null } {
  return activeTransport().health(workspaceId);
}

export function setEventBusForTesting(transport: EventBusTransport | null): void {
  bag().override = transport;
}
