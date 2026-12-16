import type { getDb, IngestEventInput } from '@convertlyft/db';

/**
 * CVL-442 S11: the batched ingest's queue (INGEST_BATCHED=1; the rules for when it is written are
 * in app/api/ingest/route.ts). Kept out of the route file because a route may export only its
 * handlers, and the tests read queuedCount().
 */
type Db = Awaited<ReturnType<typeof getDb>>;

export interface Queued {
  input: IngestEventInput;
  after: (result: 'inserted' | 'duplicate') => Promise<void>;
}
export interface IngestBatch {
  queue: Queued[];
  /** findVisitorByAnonymousId's answers per workspace:anonymous id; an identify empties it (merges move rows). */
  visitors: Map<string, string>;
  /** setVisitorFirstTouch's answers per visitor row + snapshot (write-once, so a repeat answers the same). */
  firstTouch: Map<string, boolean>;
}

/** Events queued and not yet written, across this process's requests. */
let queued = 0;
export function queuedCount(): number {
  return queued;
}

export function newIngestBatch(): IngestBatch {
  return { queue: [], visitors: new Map(), firstTouch: new Map() };
}

export function enqueue(batch: IngestBatch, q: Queued): void {
  batch.queue.push(q);
  queued += 1;
}

/**
 * Write the queue: one transaction for all of it (db.insertEvents), then each event's side effects
 * in order with its own result. A rolled-back write stores nothing, so its events are redone one at
 * a time with insertEvent (the per-event path), and a failure there fails the request as today.
 */
export async function flushQueued(db: Db, batch: IngestBatch | undefined): Promise<void> {
  if (!batch?.queue.length) return;
  const group = batch.queue.splice(0);
  queued -= group.length;
  let results: Array<'inserted' | 'duplicate'> | null;
  try {
    results = await db.insertEvents(group.map((q) => q.input));
  } catch {
    results = null; // rolled back, nothing stored: redone per event below
  }
  for (const [i, q] of group.entries()) await q.after(results ? results[i]! : await db.insertEvent(q.input));
}
