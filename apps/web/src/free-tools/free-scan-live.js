// CVL-604 S4 core (owner Q12=A, 29 Oct; Orch rulings 8 Nov): THE FREE SCAN'S REPORT WHILE IT RUNS, from the crawler's
// own stream frames. Pure: no DOM, no request. The live root (free-scan-report-hydrate.jsx) feeds it the frames and
// renders FreeScanReport with what it returns; at done the same root takes the finished native-1 (GET /api/scan/report).
import { SCAN_SO_FAR as W } from '../../../../packages/db/src/owner-words';

const count = (v) => (Number.isInteger(v) && v >= 0 ? v : null);

/** Before the first frame: nothing fetched, no N yet. */
export const NO_COUNT = Object.freeze({ n: 0, N: null, plain: true, pages: 0 });

/**
 * The "so far" line's two counts, one frame at a time.
 * - n: pages the crawl fetched (a progress frame's `crawled`, or the page frames seen if that is more).
 * - N: min(crawled + queued, maxPages), the pages the crawl has found. Never goes down, and n <= N always.
 * - A progress frame with no `queued` says "n pages read" for that frame: no denominator is guessed (SEO v2 Lead,
 *   Orch). maxPages alone is never N: it is a cap, a number the crawl never claimed.
 * Both count FETCHED urls (404s and walls among them), not the audited pages the finished report counts, so the line
 * goes away at done and never sits beside an audited number.
 */
export function nextCount(prev, frame) {
  const pagesBefore = prev.pages ?? 0;
  // The scan's own cap (a progress frame's maxPages): neither count passes it. A redirect's row is a page frame too, so a
  // scan's line read one page past its cap (SEO v2 Lead, live check of #2389).
  const capped = (v, cap) => (cap ? Math.min(v, cap) : v);
  if (frame?.pageFrame === true) {
    const pages = pagesBefore + 1;
    const n = capped(Math.max(prev.n, pages), prev.cap);
    // A page found and fetched since the last progress frame raises N too, once there is an N (SEO v2 Lead): n <= N.
    return { ...prev, pages, n, N: prev.N == null ? prev.N : Math.max(prev.N, n) };
  }
  const crawled = count(frame?.crawled);
  const queued = count(frame?.queued);
  const cap = count(frame?.maxPages) || prev.cap || null;
  const n = capped(Math.max(prev.n, crawled ?? 0, pagesBefore), cap);
  if (crawled === null || queued === null) return { ...prev, cap, n, plain: true };
  const found = capped(crawled + queued, cap);
  return { ...prev, cap, n, N: Math.max(prev.N ?? 0, found, n), plain: false };
}

/** The line itself, or null before anything was fetched. */
export function soFarLabel(c) {
  if (!c || !c.n) return null;
  if (c.plain || c.N == null) return c.n === 1 ? W.readOne : W.read.replace('{n}', String(c.n));
  return c.N === 1 && c.n === 1 ? W.foundOne : W.found.replace('{n}', String(c.n)).replace('{N}', String(c.N));
}

/** A page the finished report counts: its body was audited, and it answered 2xx (a 404 or a wall is not audited). */
export function audited(frame) {
  return frame?.bodyAudited === true && Number.isInteger(frame.statusCode) && frame.statusCode >= 200 && frame.statusCode < 300;
}

/**
 * THE PARTIAL native-1: the to-dos the audited pages' frames carried so far, in the finished report's own shape
 * (seo-native-summary.mjs), so the SAME report components render it. A subset of the finished report: only audited
 * pages count (SEO v2 Lead), so a number never drops at done; it can only rise (a 4xx page's to-do arrives with the
 * finished report). No score, no crawler verdicts, no link graph: nothing is made up before the crawler says it.
 */
export function partialSummary(frames) {
  const list = Array.isArray(frames) ? frames : [];
  const byId = new Map();
  let documents = 0;
  for (const f of list) {
    if (!audited(f)) continue;
    documents++;
    for (const i of Array.isArray(f.issues) ? f.issues : []) {
      if (!i || typeof i.id !== 'string') continue;
      let e = byId.get(i.id);
      if (!e) { e = { issueId: i.id, severity: i.severity, title: i.title, pageCount: 0, samples: [] }; byId.set(i.id, e); }
      e.pageCount++;
      if (e.samples.length < 10 && typeof f.url === 'string') e.samples.push(f.url);
    }
  }
  return {
    contract: 'native-1', run: null, documents, rows: list.length, issues: [...byId.values()], links: null, templates: null,
    crawler: null, login: null, notAssessed: null, score: null, pace: null, unchanged: null, duplicates: null,
  };
}

/**
 * THE LIVE CONTROLLER: the crawler's frames in, the report's props out ({ native1, soFar }). The visible line follows
 * every frame; its screen-reader copy (announce) changes at most once every `every` ms, so a screen reader hears how
 * far the crawl got, not every page (SEO v2 Lead). At done the finished native-1 alone: no line, no partial.
 */
export function liveController({ now = () => Date.now(), every = 5000 } = {}) {
  let frames = [];
  let count = NO_COUNT;
  let final = null;
  let announced = null;
  let at = -Infinity;
  const announce = () => {
    const label = soFarLabel(count);
    const t = now();
    if (label && label !== announced && (announced === null || t - at >= every)) { announced = label; at = t; }
  };
  return {
    page(frame) { frames.push(frame); count = nextCount(count, { pageFrame: true }); announce(); },
    progress(frame) { count = nextCount(count, frame); announce(); },
    finish(native1) { final = native1; },
    // A new run: everything over.
    reset() { frames = []; count = NO_COUNT; final = null; announced = null; at = -Infinity; },
    // A reconnect replays the run from its first frame (SEO v2 Lead): the tally starts over, so the replay is never
    // counted twice and the partial stays a subset of the final.
    restart() { frames = []; count = NO_COUNT; announced = null; at = -Infinity; },
    view() {
      if (final) return { native1: final, soFar: null };
      const label = soFarLabel(count);
      return { native1: partialSummary(frames), soFar: label ? { label, announce: announced ?? label } : null };
    },
  };
}
