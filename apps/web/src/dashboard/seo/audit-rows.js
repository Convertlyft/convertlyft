// S50 — THE ROOM READS A CRAWL'S ROWS FROM THE CRAWLER, ONE PAGE AT A TIME.
//
// A crawl stored from S50 on keeps its summary and findings in our database
// and writes `pages` NULL: its rows stay on the crawler, and the room asks for
// them through GET /seo/audit/rows, at most one page per request (the crawler
// filters, sorts and pages them where they are; seo-audit-rows.mjs is the
// server half). A crawl stored before S50 keeps its blob and is read from it,
// unchanged — so is a claimed free scan, which is copied across once.
//
// THE OWNER'S VIEW STILL READS A BOUNDED SET. Its cards, page table and link
// block were built over the rows they are handed, so for a crawl whose rows
// are on the crawler this reads them page by page up to ROOM_ROWS_MAX — the
// same bound the blob always had (MAX_STORED_ROWS on the server) — and says
// when the crawl holds more. The findings' own counts come from the crawler's
// [removed when published: a note that named a real site or a private business detail]
// page crawl is the expert grid's job, a page at a time, never this one's.

import * as React from 'react';

/** Rows the crawler hands over per request — its own ceiling. */
export const ROOM_ROWS_PAGE = 500;
/** Rows the owner's view reads in all; seo-spider-client.mjs MAX_STORED_ROWS. */
export const ROOM_ROWS_MAX = 5_000;

/** Whether this stored crawl's rows are on the crawler rather than with it. */
export function rowsOnCrawler(run) {
  return Boolean(run?.id) && run.provider === 'spider' && run.status === 'done' && run.pages == null;
}

/**
 * Read rows a page at a time, following the crawler's cursor, up to `max`.
 * `fetchPage(after)` answers one page `{ rows, next, total }` or throws.
 * Pure, so the loop is tested without a browser.
 */
export async function readRows(fetchPage, { max = ROOM_ROWS_MAX } = {}) {
  const rows = [];
  let total = 0;
  let after = null;
  for (;;) {
    const page = await fetchPage(after, Math.min(ROOM_ROWS_PAGE, max - rows.length));
    const batch = Array.isArray(page?.rows) ? page.rows : [];
    if (Number.isFinite(Number(page?.total))) total = Number(page.total);
    rows.push(...batch);
    after = typeof page?.next === 'string' && page.next !== '' ? page.next : null;
    if (!after || batch.length === 0 || rows.length >= max) break;
  }
  return { rows, total, truncated: total > rows.length };
}

/** One page of rows from the room's own route, or a thrown error. */
export async function fetchRowsPage(ws, runId, after, limit) {
  const qs = new URLSearchParams({ ws, run: runId, limit: String(limit) });
  if (after) qs.set('after', after);
  const res = await fetch(`/seo/audit/rows?${qs.toString()}`);
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

/**
 * What the Audit tab renders: the rows of the crawl IN VIEW (`shown`, the
 * newest that measured the site — S34), from its stored blob or as read from
 * the crawler; the newest run's own rows (`pages`, for its caption); and
 * whether "no per-page results" may be said — only of rows actually read.
 * `isNative` is audit-native's, passed in so this module stays dependency-free.
 */
export function rowsInView({ latest, shown, crawlerRows, isNative }) {
  const shownNative = isNative(shown?.summary);
  const shownPages = Array.isArray(shown?.pages)
    ? shown.pages.flatMap((r) => (shownNative ? [r] : r?.items ?? []))
    : (crawlerRows.rows ?? []);
  const native = isNative(latest?.summary);
  const pages = Array.isArray(latest?.pages)
    ? (native ? latest.pages : latest.pages.flatMap((r) => r?.items ?? []))
    : (native && shown === latest ? shownPages : []);
  return { shownNative, shownPages, pages, rowsSettled: crawlerRows.state === 'stored' || crawlerRows.state === 'ready' };
}

/**
 * The rows the owner's view renders for one stored crawl:
 *   { rows, state: 'stored' | 'loading' | 'ready' | 'error', truncated }.
 * 'stored' is a crawl with its blob (or none to read), read in place.
 */
export function useAuditRows(ws, run) {
  const onCrawler = rowsOnCrawler(run);
  const runId = run?.id ?? null;
  const [state, setState] = React.useState({ key: null, rows: null, state: 'loading', truncated: false });
  React.useEffect(() => {
    if (!onCrawler || !ws || !runId) return undefined;
    let cancelled = false;
    setState({ key: runId, rows: null, state: 'loading', truncated: false });
    readRows((after, limit) => fetchRowsPage(ws, runId, after, limit))
      .then((read) => {
        if (!cancelled) setState({ key: runId, rows: read.rows, state: 'ready', truncated: read.truncated });
      })
      .catch(() => {
        if (!cancelled) setState({ key: runId, rows: null, state: 'error', truncated: false });
      });
    return () => { cancelled = true; };
  }, [onCrawler, ws, runId]);
  if (!onCrawler) return { rows: null, state: 'stored', truncated: false };
  if (state.key !== runId) return { rows: null, state: 'loading', truncated: false };
  return { rows: state.rows, state: state.state, truncated: state.truncated };
}
