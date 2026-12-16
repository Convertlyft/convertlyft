import { isNative } from './audit-native';
import { isRecheck, runningLabel } from './run-kind';
import { reportZone, zoneIso } from '../internals/reportZone.js';
import { indexPixelPaths, pixelPathOf } from './page-impact';
import { CRAWL_DEFAULT } from '../../../seo-crawl-defaults.mjs';

/**
 * R3 — THE SITE AUDIT'S AREA HEADER, AS SENTENCES (SEO-WAVE2, 05-grow/seo-pages).
 *
 * open-seo's audit opens on the site, a status chip and one line naming the
 * crawl ("Site audit · Started Oct 4"). Ours says the same once, for every
 * Site audit view (Findings, All pages, Crawl history), and replaces the three
 * restatements the room used to print ("Crawl done · … · 20 page(s) read, 21
 * row(s) stored", "What the crawl found: 20 pages read, 21 rows stored").
 *
 * EVERY FIGURE IS THE CRAWL'S OWN: the dates are the stored run's, the counts
 * are the crawler's `documents` and `rowsStored`, the visits are what our own
 * tracker counted. Nothing is estimated here, and a figure the crawl did not
 * record is left out of the sentence rather than printed as 0.
 */

/** How many pages "Crawl the site" asks the crawler for when the site has chosen none (CVL-872: CRAWL_DEFAULT, 5,000). */
export const CRAWL_PAGES = CRAWL_DEFAULT.maxPages;

/** After this many days the header says the crawl may be out of date. A
 *  product constant (brief.json decision 7), not a measurement. */
export const STALE_AFTER_DAYS = 14;

// "7 Oct 2026" — the SEO room's one date format (fixed names: en-GB would print "Sept").
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY = { format: (d) => `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}` };

/** `{ day: '4 Oct 2026', time: '04:56' }` in UTC, or null for a value that is not a date. */
export function when(iso) {
  if (!iso) return null;
  const d = new Date(String(iso).length === 10 ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return null;
  if (String(iso).length === 10) return { day: DAY.format(d), time: '00:00' };
  // CVL-388 S2-1: the site's clock and day (its report zone).
  const w = zoneIso(d.getTime(), reportZone());
  return { day: DAY.format(new Date(`${w.slice(0, 10)}T00:00:00Z`)), time: w.slice(11, 16) };
}

const plural = (n, one, many) => (n === 1 ? one : many);
const count = (n) => Number(n).toLocaleString('en-US');

/** The crawl's own counters: pages it read, and every address it stored. */
function counters(summary) {
  if (isNative(summary)) {
    const documents = Number.isFinite(Number(summary?.documents)) && summary?.documents != null ? Number(summary.documents) : null;
    const stored = summary?.rowsStored ?? summary?.rows;
    const rows = Number.isFinite(Number(stored)) && stored != null ? Number(stored) : null;
    return { documents, other: documents != null && rows != null && rows > documents ? rows - documents : 0 };
  }
  const crawled = summary?.crawl_status?.pages_crawled;
  return { documents: Number.isFinite(Number(crawled)) && crawled != null ? Number(crawled) : null, other: 0 };
}

/**
 * The one line naming the crawl in view: when it ran, on the site's clock (S2-1), and what it read.
 * Null with no crawl.
 */
export function crawlLine(run) {
  if (!run) return null;
  const start = when(run.startedAt);
  if (run.status === 'posted' || run.status === 'running') {
    const doing = isRecheck(run) ? runningLabel(run).replace(/…$/, '') : 'Crawling'; // CVL-388: a re-check is not a crawl
    return start ? `${doing} since ${start.day}, ${start.time}.` : `${doing} now.`;
  }
  if (run.status === 'failed') {
    return `The crawl of ${start?.day ?? 'this site'} did not finish, so it measured nothing.`;
  }
  const end = when(run.finishedAt);
  let head = 'Crawled';
  if (start && end && start.day === end.day) head = `Crawled ${start.day}, ${start.time}–${end.time}`;
  else if (start && end) head = `Crawled ${start.day}, ${start.time} – ${end.day}, ${end.time}`;
  else if (start) head = `Crawled ${start.day}, ${start.time}`;
  const { documents, other } = counters(run.summary);
  if (documents == null) return `${head}. It did not record how many pages it read.`;
  const extra = other > 0
    ? `, plus ${count(other)} other ${plural(other, 'address that was not a page', 'addresses that were not pages')}`
    : '';
  return `${head} · ${count(documents)} ${plural(documents, 'page', 'pages')} read${extra}.`;
}

/** "Sep 7 – Oct 4": the tracker's window, as the join was read. */
export function visitWindow(pixel) {
  const from = when(pixel?.from);
  const to = when(pixel?.to);
  return from && to ? `${from.day} – ${to.day}` : null;
}

/**
 * WHAT THE PAGE LIMIT COST, beside the crawl that hit it (brief A3).
 *
 * Shown only when the crawler raised its own `crawl-truncated` finding. When
 * the crawl before this one read a page this one did not, and our tracker
 * counted visits on it, the most visited such page is named — the page the
 * owner would miss. The next crawl's size is the press's own (CRAWL_PAGES),
 * and promised only when it is bigger than the limit this crawl hit.
 * CVL-872 S6: a crawl the crawler stopped at its time limit (timeLimited) says
 * so, and any stop says how many addresses it had found and not read (the
 * crawler's own queue count when it stopped).
 */
export function limitLine(latest, previous, rows, pixel) {
  const summary = latest?.summary;
  const truncated = (summary?.issues ?? []).some((i) => (i?.issueId ?? i?.id) === 'crawl-truncated');
  if (!truncated) return null;
  const max = Number(summary?.run?.config?.maxPages);
  const limit = Number.isFinite(max) && max > 0 ? max : null;
  const secs = Number(summary?.run?.config?.maxSeconds);
  const span = !(secs > 0) ? '' : Number.isInteger(secs / 3600) ? `${count(secs / 3600)}-hour ` : `${count(Math.round(secs / 60))}-minute `;
  const parts = [summary?.timeLimited === true
    ? `This crawl stopped at its ${span}time limit, so part of the site was not read.`
    : limit
    ? `This crawl stopped at its ${count(limit)}-page limit, so part of the site was not read.`
    : 'This crawl stopped before it covered the site, so part of it was not read.'];
  const left = Number(summary?.run?.pagesInQueue);
  if (Number.isInteger(left) && left > 0) parts.push(`It found ${count(left)} more ${plural(left, 'address', 'addresses')} it did not read.`);
  const read = new Set((Array.isArray(rows) ? rows : []).map((r) => pixelPathOf(r?.url)).filter(Boolean));
  if (read.size > 0 && Array.isArray(previous?.pages)) {
    const byPath = indexPixelPaths(pixel?.paths);
    const missed = [...new Set(previous.pages.map((r) => pixelPathOf(r?.url)).filter((p) => p && !read.has(p)))];
    const visited = missed
      .map((path) => ({ path, sessions: Number(byPath.get(path)?.sessions ?? 0) }))
      .filter((m) => m.sessions > 0)
      .sort((a, b) => b.sessions - a.sessions || a.path.localeCompare(b.path));
    const first = visited[0];
    if (first) {
      const window = visitWindow(pixel);
      const rest = missed.length - 1;
      parts.push(`It missed ${first.path}${rest > 0 ? ` and ${count(rest)} more ${plural(rest, 'page', 'pages')}` : ''}. `
        + `The crawl of ${when(previous.startedAt)?.day ?? 'before'} read ${first.path}, and the tracker counted `
        + `${count(first.sessions)} ${plural(first.sessions, 'visit', 'visits')} on it${window ? `, ${window}` : ''}.`);
    }
  }
  if (limit && limit < CRAWL_PAGES) parts.push(`The next crawl reads up to ${count(CRAWL_PAGES)} pages.`);
  return parts.join(' ');
}

/** The amber line for a crawl older than STALE_AFTER_DAYS, or null. */
export function ageLine(startedAt, now = new Date()) {
  const started = new Date(startedAt ?? '');
  if (Number.isNaN(started.getTime())) return null;
  const days = Math.floor((now.getTime() - started.getTime()) / 86_400_000);
  if (days <= STALE_AFTER_DAYS) return null;
  return `This crawl is ${days} days old. The pages may have changed since; crawl the site to check them as they are now.`;
}

/**
 * S24 — the door that builds "Download this crawl (XLSX)" for the crawl in
 * view, or null when there is nothing to export: a crawl still running, one
 * that did not finish, or one stored in the words of the crawler before ours.
 */
export function exportQuery(ws, run) {
  if (!ws || !run?.id || run.status !== 'done' || !isNative(run.summary)) return null;
  return `/seo/audit/export?ws=${encodeURIComponent(ws)}&run=${encodeURIComponent(run.id)}`;
}
