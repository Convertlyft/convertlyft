// CVL-461 S16/S8 (seo_queue_lanes, default off) — a brief's read of its ranking pages: how long it waited for a
// crawler slot and how long the read took, from the crawler's own record (GET /api/crawl/status: S6's stages and,
// with SPIDER_QUEUE_LANES, S16's queue). The brief's finish step keeps it on seo_briefs.read_crawl (0471); the
// Briefs step and cvl_seo_brief say it only while the flag is on. Nothing is estimated: a figure the crawler did not
// report is null.

export const BRIEF_READ_FLAG = 'seo_queue_lanes';

const secs = (ms) => Math.round(ms / 100) / 10;
const finite = (n) => typeof n === 'number' && Number.isFinite(n);

/** The crawler's status answer → { waiting: { queuedAt, ahead } | null, queuedSeconds, readSeconds }, or null when it says none of it. */
export function readTiming(status) {
  const st = status?.stages;
  const q = st?.queued;
  const queuedSeconds = q && finite(q.startedAt) && finite(q.endedAt) && q.endedAt >= q.startedAt ? secs(q.endedAt - q.startedAt) : null;
  // The read: first stage's start to last stage's end, once the job has left its last stage (the queue is not in it).
  const spans = Array.isArray(st?.stages) ? st.stages.filter((s) => finite(s?.startedAt)) : [];
  const done = st?.complete === true && spans.length > 0 && spans.every((s) => finite(s.endedAt));
  const readSeconds = done ? secs(Math.max(...spans.map((s) => s.endedAt)) - Math.min(...spans.map((s) => s.startedAt))) : null;
  const queue = status?.queue;
  const waiting = queue?.state === 'waiting' && finite(queue.queuedAt)
    ? { queuedAt: queue.queuedAt, ahead: Number.isInteger(queue.ahead) ? queue.ahead : null } : null;
  return queuedSeconds === null && readSeconds === null && !waiting ? null : { waiting, queuedSeconds, readSeconds };
}

/** What a brief says about its read, or null (none recorded, or recorded for an earlier build's crawl). `nowMs` is this
 *  server's clock; the crawler's queuedAt is its own. ponytail: two servers' clocks, a second or so apart at worst; the
 *  wait is floored at 0. */
export function readTimeView(stored, runId, nowMs = Date.now()) {
  if (!stored || typeof stored !== 'object' || !runId || stored.runId !== runId) return null;
  const w = stored.waiting;
  return {
    waitingSeconds: w && finite(w.queuedAt) ? Math.max(0, Math.round((nowMs - w.queuedAt) / 1000)) : null,
    ahead: w && Number.isInteger(w.ahead) ? w.ahead : null,
    queuedSeconds: finite(stored.queuedSeconds) ? stored.queuedSeconds : null,
    readSeconds: finite(stored.readSeconds) ? stored.readSeconds : null,
  };
}

/** One brief's stored read (by id, inside the workspace). */
export async function readBriefRead(db, ws, briefId) {
  if (!briefId) return null;
  const r = await db.query(`select read_crawl, crawl_job_id from seo_briefs where workspace_id = $1 and id = $2`, [ws, briefId]);
  const row = (Array.isArray(r) ? r : r?.rows ?? [])[0];
  return readTimeView(row?.read_crawl ?? null, row?.crawl_job_id ?? null);
}
