import { copyFor, rendersInRoom } from './copy-table';
import { reportZone, zoneIso } from '../internals/reportZone.js';
import { scoreTrend } from './score-view';
import { GRID_PAGE } from './expert-rows';

/**
 * S23 — TWO CRAWLS OF THE SAME SITE, SIDE BY SIDE: what the room may say.
 *
 * EACH CRAWL'S OWN VALUES, NEVER A DIFFERENCE (epic bar 4, Q18). The table is
 * a finding per row and a crawl per column, and every cell is that crawl's
 * own stored figure. Nothing here subtracts one from the other, gives a
 * percentage, or says a change happened BECAUSE of anything: a reader who
 * wants the difference can see both numbers, and a number we computed would
 * be a claim about a fix nobody verified.
 *
 * A FINDING IS COMPARED ONLY WHEN IT MAY BE SHOWN ON BOTH CRAWLS — reviewed
 * words in the copy table, and proven by the build that ran EACH crawl (S27's
 * "verified in both runs' catalogue versions"). Anything else is counted.
 *
 * A FINDING MISSING FROM A CRAWL IS NOT "0". A crawl lists only what it
 * found, so absence is "not assessed" where the crawl's own score says the
 * check did not run, and "none listed" otherwise — never a pass this file
 * made up.
 *
 * WHICH PAGES CHANGED is the crawler's to answer (GET /seo/audit/compare with
 * a finding, one page at a time, under S27's rule), in crawl-state words only:
 * "no longer detected on the <date> crawl", "detected on the <date> crawl".
 */

/** One crawl's own figure for one finding. */
export function ownCell(crawl, id) {
  const hit = (crawl?.issues ?? []).find((i) => i?.issueId === id);
  if (hit && Number.isFinite(hit.pageCount)) return `${hit.pageCount.toLocaleString('en-US')} page${hit.pageCount === 1 ? '' : 's'}`;
  if (Array.isArray(crawl?.score?.notRun) && crawl.score.notRun.includes(id)) return 'not assessed';
  return 'none listed';
}

/** The side-by-side rows, and how many finding types are not compared. */
export function compareTable(earlier, later) {
  const ids = [...new Set([...(earlier?.issues ?? []), ...(later?.issues ?? [])].map((i) => String(i?.issueId ?? '')))].filter(Boolean);
  const rows = [];
  let withheld = 0;
  for (const id of ids) {
    if (!copyFor(id) || !rendersInRoom(id, earlier?.crawler) || !rendersInRoom(id, later?.crawler)) {
      withheld += 1;
      continue;
    }
    rows.push({ id, title: copyFor(id).title, earlier: ownCell(earlier, id), later: ownCell(later, id) });
  }
  rows.sort((a, b) => a.title.localeCompare(b.title));
  return { rows, withheld };
}

/** Why the two scores were worked out differently, or [] — each score still stands alone. */
export function scoreBreak(earlier, later) {
  return scoreTrend([{ id: later?.id, score: later?.score }, { id: earlier?.id, score: earlier?.score }])[1]?.breakBefore ?? [];
}

/** How a crawl is named in a sentence: its day, and the minute when both are the same day. */
export function crawlName(crawl, other) {
  // CVL-388 S2-1: the day and minute on the site's clock.
  const wallOf = (c) => { const t = Date.parse(String(c?.finishedAt ?? c?.startedAt ?? '')); return Number.isNaN(t) ? '' : zoneIso(t, reportZone()); };
  const at = wallOf(crawl);
  const day = at.slice(0, 10);
  const otherDay = wallOf(other).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return 'the crawl';
  return day === otherDay ? `the ${day} ${at.slice(11, 16)} crawl` : `the ${day} crawl`;
}

/** The two lists' headings, in crawl-state words (S27, Q18). */
export function listTitles(earlier, later) {
  const a = crawlName(earlier, later);
  const b = crawlName(later, earlier);
  return {
    gone: `No longer detected on ${b}`,
    new: `Detected on ${b}, not on ${a}`,
  };
}

/**
 * The door's query: the pair, or one page of one finding's changes.
 * @param {{ ws: string, run: string, against: string, issue?: string | null, change?: string | null, after?: string | null }} ask
 */
export function compareQuery({ ws, run, against, issue = null, change = null, after = null }) {
  const q = new URLSearchParams({ ws, run, against });
  if (issue && change) {
    q.set('issue', issue);
    q.set('change', change);
    q.set('limit', String(GRID_PAGE));
    if (after) q.set('after', after);
  }
  return q;
}
