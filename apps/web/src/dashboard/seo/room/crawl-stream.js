// THE CRAWL, LIVE — the pure half. (Restored into the room 2026-10-08: S18 deleted
// the screen that used it, and the room showed nothing while a crawl ran.)
//
// The spider streams a crawl as SSE frames (open, page, progress, summary,
// [removed when published: a note that named a real site or a private business detail]
// proxies them under the workspace tenant (`/seo/crawl/stream`). This module
// turns bytes into frames and frames into the state a table renders. It holds
// no fetch and no React, so the reducer is tested on frames alone.
//
// EVERY FIGURE HERE IS THE SPIDER'S OWN. `progress` counters are copied,
// pages are keyed by url and replaced when the spider re-sends one (a
// reconnect replays from the start), and the summary is stored whole. Nothing
// is derived except the percent, which names its denominator.

/** Parse a chunk of SSE text into frames; returns the frames and the tail
 *  that was not yet a whole frame. */
export function parseSse(buffer) {
  const frames = [];
  let rest = buffer;
  for (;;) {
    const cut = rest.indexOf('\n\n');
    if (cut === -1) break;
    const block = rest.slice(0, cut);
    rest = rest.slice(cut + 2);
    let event = 'message';
    const data = [];
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trim());
      // comments (`: keepalive`) and other fields are ignored on purpose
    }
    if (data.length === 0) continue;
    let payload = null;
    try { payload = JSON.parse(data.join('\n')); } catch { continue; }
    frames.push({ event, data: payload });
  }
  return { frames, rest };
}

export const EMPTY_CRAWL = Object.freeze({
  runId: null,
  startUrl: null,
  status: null,
  maxPages: null,
  crawled: null,
  queued: null,
  pages: [],
  summary: null,
  done: false,
  endReason: null,
  restarts: 0,
  /** CVL-461 S16: the crawler's queue state (waiting / started), when it sends one; and the servers' clock offset. */
  queue: null,
  skewMs: 0,
});

/** CVL-461 S16: the crawler's queue state, or null for anything else. */
function queueOf(q) {
  if (!q || (q.state !== 'waiting' && q.state !== 'started') || !Number.isFinite(q.queuedAt)) return null;
  return { state: q.state, queuedAt: q.queuedAt, ahead: Number.isInteger(q.ahead) ? q.ahead : null };
}

/** CVL-461 S16 — the counter line before the first page: waiting for a slot (how long, behind how many), or starting.
 *  Null when the crawler sent no queue state (the line stays as before). `now` is this browser's clock. */
export function queueLine(state, now = Date.now()) {
  const q = state?.queue;
  if (!q || state.crawled != null) return null;
  if (q.state === 'started') return 'Starting…';
  const s = Math.max(0, Math.round((now + (state.skewMs ?? 0) - q.queuedAt) / 1000));
  const ahead = q.ahead ? `, ${q.ahead} ahead` : '';
  return `Waiting for a crawler slot (${s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`}${ahead})`;
}

/** Fold one frame into the live state. Pure, but for the open frame noting this browser's clock offset (CVL-461 S16). */
export function applyFrame(state, { event, data }) {
  switch (event) {
    case 'open':
      return { ...state, runId: data.runId ?? state.runId, startUrl: data.startUrl ?? null, status: data.status ?? null, maxPages: data.maxPages ?? null, restarts: Number.isInteger(data.restarts) ? data.restarts : state.restarts,
        queue: queueOf(data.queue) ?? state.queue, skewMs: Number.isFinite(data.serverNow) ? data.serverNow - Date.now() : state.skewMs };
    case 'queue':
      return { ...state, queue: queueOf(data) ?? state.queue };
    // CRAWLER S11 — the crawl lost its process (an update or a crash) and began
    // again from zero under this same run: the rows shown so far belong to the
    // attempt that stopped, so they go, and the counters with them.
    case 'restarted':
      return { ...state, pages: [], crawled: 0, queued: null, summary: null, restarts: Number.isInteger(data.count) ? data.count : state.restarts + 1 };
    case 'page': {
      const row = {
        url: data.url,
        status: data.statusCode ?? null,
        title: data.title ?? null,
        depth: data.depth ?? null,
        bytes: data.bytes ?? null,
        ms: data.totalMs ?? null,
        redirectHops: data.redirectHops ?? 0,
        bodyAudited: data.bodyAudited !== false,
        issueIds: Array.isArray(data.issueIds) ? data.issueIds : [],
        // CVL-461 S15: each problem's severity and catalogue title, as the crawler sends them (the "So far" card).
        issues: Array.isArray(data.issues) ? data.issues.filter((x) => x && typeof x.id === 'string' && typeof x.title === 'string').map((x) => ({ id: x.id, severity: String(x.severity ?? ''), title: x.title.slice(0, 200) })) : [],
      };
      const i = state.pages.findIndex((p) => p.url === row.url);
      const pages = i === -1 ? [...state.pages, row] : state.pages.map((p, j) => (j === i ? row : p));
      return { ...state, pages };
    }
    case 'progress':
      return { ...state, crawled: data.crawled ?? state.crawled, queued: data.queued ?? state.queued, maxPages: data.maxPages ?? state.maxPages, status: data.status ?? state.status };
    case 'summary':
      return { ...state, summary: data };
    case 'done':
      return { ...state, done: true, status: data.status ?? state.status, endReason: data.reason ?? null };
    default:
      return state;
  }
}

/** Percent of the page budget crawled, or null when the spider has not said. */
export function crawlPercent(state) {
  if (state.crawled == null || !state.maxPages) return null;
  return Math.max(0, Math.min(100, Math.round((state.crawled / state.maxPages) * 100)));
}

/** True when the stream ended without the crawl ending — the proxy's ceiling
 *  or a dropped socket — so the client should reconnect. */
export function shouldReconnect(state) {
  if (!state.done) return true;
  return state.endReason != null && !['done', 'failed', 'cancelled', 'interrupted'].includes(state.status ?? '');
}

const SEVERITY_ORDER = { critical: 0, warning: 1, notice: 2, info: 3 };
/**
 * CVL-461 S15 — THE NAMED PROBLEMS SO FAR, while the crawl runs: each problem once, with the pages it is on, the worst
 * severity first and then the most pages (the crawl's own catalogue titles; the finished audit's order may differ).
 */
export function soFarProblems(state, limit = 5) {
  const by = new Map();
  for (const p of state?.pages ?? []) {
    for (const i of p.issues ?? []) {
      const e = by.get(i.id) ?? { id: i.id, title: i.title, severity: i.severity, pages: 0 };
      e.pages += 1;
      by.set(i.id, e);
    }
  }
  const rank = (s) => SEVERITY_ORDER[s] ?? 9;
  const all = [...by.values()].sort((a, b) => rank(a.severity) - rank(b.severity) || b.pages - a.pages || a.title.localeCompare(b.title));
  return { top: all.slice(0, limit), more: Math.max(0, all.length - limit) };
}
