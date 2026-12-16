// CVL-482 1.11 (owner Q8, Q17) — A LONG ACTION THE OWNER CAN LEAVE. A brief made with one press is noted here; while it
// is being made the app's menu (MenuContent, mounted on every page) reads the stored brief every POLL_MS. When it is
// ready and the owner is not looking at it: a dot on SEO in the menu and a toast, "Brief ready for “…” · Open".
// Opening the brief clears both. The list is this viewer's own convenience (localStorage per workspace, as the
// Opportunities "seen" mark): it survives a reload, and with storage refused it lives for the page view only.
// Nothing here buys anything: GET /seo/brief reads the stored row.
import * as React from 'react';
import { showToast } from '../../internals/undoToasts';
import { SEO_ACTION as A } from '../../../../../../packages/db/src/owner-words';

export const POLL_MS = 15_000;
/** A brief not ready after this long is no longer watched (the sweep says why on the brief itself). */
const GIVE_UP_MS = 6 * 60 * 60_000;
const KEY = (ws) => `cvl_seo_long:${ws}`;
/** @type {LongJob[]} */
const NONE = /** @type {LongJob[]} */ (Object.freeze([])); // one empty list, so the store's snapshot is stable

/** @typedef {{ id: string, keyword: string, page: string | null, market: string | null, startedAt: number, state: 'running' | 'ready', seen: boolean, kind?: 'crawl', runId?: string }} LongJob */
/** @type {Record<string, LongJob[]>} */
let jobs = {};
const loaded = new Set();
const viewing = new Set(); // `${ws}|${id}` of briefs open on screen now
const listeners = new Set();
const emit = () => { for (const l of listeners) l(); };

export const CRAWL_ID = 'crawl';
export const jobId = (keyword, page) => (page ? `page:${page}` : `kw:${String(keyword ?? '').toLowerCase()}`);

function load(ws) {
  if (loaded.has(ws)) return;
  loaded.add(ws);
  try {
    const stored = JSON.parse(localStorage.getItem(KEY(ws)) ?? '[]');
    jobs = { ...jobs, [ws]: Array.isArray(stored) ? stored : NONE };
  } catch { jobs = { ...jobs, [ws]: jobs[ws] ?? NONE }; }
}
function save(ws, list) {
  jobs = { ...jobs, [ws]: list };
  try { localStorage.setItem(KEY(ws), JSON.stringify(list)); } catch { /* private window: this page view only */ }
  emit();
}
/** @param {string} ws @returns {LongJob[]} */
export function longJobs(ws) { load(ws); return jobs[ws] ?? NONE; }

/**
 * A brief started by one press (Make brief, Refresh this page).
 * @param {string} ws @param {{ keyword: string, page?: string | null, market?: string | null }} job @param {number} [now]
 */
export function startLongJob(ws, { keyword, page = null, market = null }, now = Date.now()) {
  const id = jobId(keyword, page);
  save(ws, [...longJobs(ws).filter((j) => j.id !== id), { id, keyword, page, market, startedAt: now, state: 'running', seen: false }]);
}

/**
 * CVL-482 3.6 (owner Q8): a crawl started by Run crawl now is a long action too: watched from the menu until its run
 * is no longer running (GET /seo/audit, a read), then a dot and "Crawl finished · Open". One crawl at a time.
 * @param {string} ws @param {string | null} runId @param {number} [now]
 */
export function startCrawlJob(ws, runId, now = Date.now()) {
  save(ws, [...longJobs(ws).filter((j) => j.id !== CRAWL_ID), { id: CRAWL_ID, kind: 'crawl', runId: runId ?? undefined, keyword: '', page: null, market: null, startedAt: now, state: 'running', seen: false }]);
}
/** Site audit is on screen: a crawl finished there needs no dot (the screen shows it). */
export function viewCrawlJob(ws) {
  viewing.add(`${ws}|${CRAWL_ID}`);
  return () => viewing.delete(`${ws}|${CRAWL_ID}`);
}

/**
 * The brief is on screen (BriefBody): no dot or toast for it; once it reads ready there, it is seen.
 * @param {string} ws @param {string} keyword @param {string | null | undefined} page @param {boolean} ready
 */
export function viewLongJob(ws, keyword, page, ready) {
  const id = jobId(keyword, page);
  viewing.add(`${ws}|${id}`);
  if (ready && longJobs(ws).some((j) => j.id === id)) save(ws, longJobs(ws).filter((j) => j.id !== id));
  return () => viewing.delete(`${ws}|${id}`);
}

/** Ready briefs the owner has not opened yet: the menu's dot. */
export const readyUnseen = (ws) => longJobs(ws).filter((j) => j.state === 'ready' && !j.seen);

/** A brief's stored row says it is ready (or has stopped: failed, too thin): it is no longer being made. */
const finished = (b) => !b || b.status === 'none' || b.status === 'failed' || b.status === 'not-enough-evidence'
  || (b.status === 'ready' && b.suggestionsStatus !== 'pending');

/**
 * Read each running brief once; mark the finished ones. `open(job)` takes the owner to it. Exported for the tests;
 * the menu calls it every POLL_MS through useLongJobWatch.
 */
/** @param {string} ws @param {(job: LongJob) => unknown} open @param {typeof fetch} [fetchImpl] @param {number} [now] */
export async function checkLongJobs(ws, open, fetchImpl = fetch, now = Date.now()) {
  const running = longJobs(ws).filter((j) => j.state === 'running');
  for (const j of running) {
    if (now - j.startedAt > GIVE_UP_MS) { save(ws, longJobs(ws).filter((x) => x.id !== j.id)); continue; }
    if (j.kind === 'crawl') { await checkCrawlJob(ws, j, open, fetchImpl); continue; }
    const qs = new URLSearchParams({ ws, keyword: j.keyword ?? '', ...(j.page ? { page: j.page } : {}), ...(j.market ? { market: j.market } : {}) });
    let b = null;
    try {
      const res = await fetchImpl(`/seo/brief?${qs}`);
      if (!res.ok) continue;
      b = await res.json();
    } catch { continue; }
    if (!finished(b)) continue;
    const looking = viewing.has(`${ws}|${j.id}`);
    // Stopped without a brief (failed, thin): the brief says why when opened; no "ready" is claimed.
    if (looking || b?.status !== 'ready') { save(ws, longJobs(ws).filter((x) => x.id !== j.id)); continue; }
    save(ws, longJobs(ws).map((x) => (x.id === j.id ? { ...x, state: 'ready' } : x)));
    const search = b.keyword ?? j.keyword;
    showToast({ long: true, scope: 'seo', message: A.briefReady.replace('{search}', search), action: { label: A.open, run: () => { markSeen(ws, j.id); open({ ...j, keyword: search }); } } });
  }
}

/** One crawl: still running (status posted) waits; finished while Site audit is not on screen, the dot and a toast. */
async function checkCrawlJob(ws, j, open, fetchImpl) {
  let latest = null;
  try {
    const res = await fetchImpl(`/seo/audit?ws=${encodeURIComponent(ws)}`);
    if (!res.ok) return;
    latest = (await res.json())?.latest ?? null;
  } catch { return; }
  if (latest?.status === 'posted') return;
  if (viewing.has(`${ws}|${j.id}`) || !latest) { save(ws, longJobs(ws).filter((x) => x.id !== j.id)); return; }
  save(ws, longJobs(ws).map((x) => (x.id === j.id ? { ...x, state: 'ready' } : x)));
  showToast({ long: true, scope: 'seo', message: latest.status === 'failed' ? A.crawlStopped : A.crawlFinished, action: { label: A.open, run: () => { markSeen(ws, j.id); open(j); } } });
}

/** The owner opened it (the toast's Open, or the brief itself). */
export function markSeen(ws, id) { save(ws, longJobs(ws).filter((j) => j.id !== id)); }

let watchers = 0;
let timer = null;
/** The menu's watch: one poll for the whole page however many menus are mounted; the dot's state. */
export function useLongJobWatch(ws, open) {
  const list = React.useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => (ws ? longJobs(ws) : NONE), () => NONE);
  const openRef = React.useRef(open);
  openRef.current = open;
  const anyRunning = list.some((j) => j.state === 'running');
  React.useEffect(() => {
    if (!ws || !anyRunning) return undefined;
    watchers += 1;
    if (watchers === 1) {
      timer = setInterval(() => { if (document.visibilityState !== 'hidden') void checkLongJobs(ws, (j) => openRef.current?.(j)); }, POLL_MS);
    }
    return () => { watchers -= 1; if (watchers === 0) { clearInterval(timer); timer = null; } };
  }, [ws, anyRunning]);
  // CVL-482 3.6: which kind is ready ('crawl' or 'brief') for the dot's words; false when none.
  const ready = list.find((j) => j.state === 'ready' && !j.seen);
  return ready ? (ready.kind === 'crawl' ? 'crawl' : 'brief') : false;
}

/** Tests: forget everything. */
export function resetLongJobs() { jobs = {}; loaded.clear(); viewing.clear(); emit(); }
