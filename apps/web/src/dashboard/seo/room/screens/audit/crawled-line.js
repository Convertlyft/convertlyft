// The room header's scan line for Site audit: when the shown crawl finished, what it read, the crawler's pace (S43)
// and the pages unchanged since the last scan (S45). One function so the line is tested as rendered.
import { fmtDate, fmtNum, fmtTime } from '../../format';
import { paceWords } from './pace-words';
import { scanTookLine } from './scan-facts';
import { unchangedWords } from './unchanged-words';
import { SEO_ROOM as W } from '../../../../../../../../packages/db/src/owner-words';

/** `shown` is the crawl on screen (its own summary), `summary` the room's (for the pace), `pages` its page count. */
export function crawledLine({ shown, summary, pages }) {
  if (!shown?.finishedAt) return 'Not crawled yet';
  const parts = [`Crawled ${fmtDate(shown.finishedAt)}, ${fmtTime(shown.finishedAt)}`, scanTookLine(shown.summary) ?? `${fmtNum(pages ?? 0)} pages`,
    paceWords(summary), unchangedWords(shown.summary)];
  return parts.filter(Boolean).join(' · ');
}

/** CVL-872 (owner Q-872b-place b1): under the crawled line, for a crawl the crawler cut at its page limit (its own
 *  crawl-truncated finding; never a time-limit stop, where more pages do not help) that found more addresses than this
 *  month's pages left: how many (the crawler's queue when it stopped), and that the pages left will not cover them. */
export function pagesNotCoveredLine(summary, pagesLeft) {
  const cut = (summary?.issues ?? []).some((i) => (i?.issueId ?? i?.id) === 'crawl-truncated');
  const found = Number(summary?.run?.pagesInQueue);
  if (!cut || summary?.timeLimited === true || !Number.isInteger(found) || found <= 0) return null;
  if (pagesLeft == null || !(Number(pagesLeft) < found)) return null;
  return `${found === 1 ? W.foundMoreOne : W.foundMore.replace('{n}', fmtNum(found))} ${W.pagesWontCover.replace('{left}', fmtNum(pagesLeft))}`;
}
