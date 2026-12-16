/**
 * S27 — THE CRAWL'S CHANGE ALERTS, AS THE ROOM SHOWS THEM.
 *
 * Reads the `changes` block of the audit read (seo-change-alerts.mjs
 * CHANGES_SQL): the crawl in view, what comparing it with the full crawl of
 * the site before it came to, and its alerts grouped by change and finding
 * type. Every sentence comes from packages/db/src/seo-change-copy.ts, the one
 * file that holds what an alert may say (crawl state only), which the
 * banned-copy gate scans.
 *
 * THE SAME GATE AS THE FINDINGS. An alert about a type the room does not show
 * — wording not reviewed, or not proven by the build that ran this crawl — is
 * counted and never named (copy-table.js rendersInRoom), exactly as a finding
 * of that type is. The cron already left out every type either crawl's build
 * had not proven; this is the copy table's half.
 *
 * SILENCE WHERE NOTHING WAS COMPARED. A crawl not compared yet, and the first
 * crawl of a site, show nothing: "nothing changed" would claim a comparison
 * nobody made. A pair that was NOT compared says so, and why.
 */
import { copyFor, rendersInRoom } from './copy-table';
import {
  changeSentence, comparedHeading, crawlDay, notComparedSentence, nothingChangedSentence,
  truncatedSentence, typesNotComparedSentence, withheldSentence, checkerUpdatedSentence, checkerUnverifiedSentence,
} from '../../../../../packages/db/src/seo-change-copy';
import { isNoiseCheck } from '../../../seo-audit-noise.mjs';

/** Re-detections first, then what is new, then what the crawl stopped seeing:
 *  the order an owner triages in. */
const ORDER = { detected_again: 0, detected: 1, no_longer_detected: 2 };

/** A URL as the room prints it: the path, or the whole address when it is not one. */
function pathOf(url) {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    return String(url);
  }
}

/**
 * @param {any} changes the audit read's `changes`, or null
 * @returns {{ heading: string | null, groups: Array<{ key: string, title: string, sentence: string, paths: string[], more: number, section?: 'gone' | 'new' }>, notes: string[] } | null}
 *   null when there is nothing to show
 */
export function changeAlertsView(changes) {
  const answer = changes?.answer;
  if (!answer || typeof answer !== 'object') return null;
  if (answer.state !== 'compared' && answer.state !== 'not-compared') return null;
  const onDay = crawlDay(changes.startedAt);
  // The crawl compared against, by its day; "previous" when its row is gone.
  const baseDay = changes.base?.startedAt ? crawlDay(changes.base.startedAt) : 'previous';

  if (answer.state === 'not-compared') {
    return { heading: null, groups: [], notes: [notComparedSentence(String(answer.code ?? ''), baseDay)] };
  }

  const build = changes.crawler ?? null;
  // CVL-444 S20 (seo_alerts_split): only the page's own changes are fixed or new; ours are counted apart.
  const split = changes.split === true;
  // CVL-461 S21: a finding that varies between crawls is neither fixed nor new — listed apart, as the card holds it.
  const unsteady = new Set(split && changes.push === true && Array.isArray(changes.answer?.unsteady) ? changes.answer.unsteady.map(String) : []); // seo_change_push only
  const groups = [];
  let withheld = 0;
  let checker = 0;
  let unverified = 0;
  for (const g of Array.isArray(changes.groups) ? changes.groups : []) {
    const id = String(g?.issueId ?? '');
    if (!id || !(g.change in ORDER)) continue;
    if (split && isNoiseCheck(id)) continue; // the Issues tab's noise filter: never an alert either
    // Flag off: every alert of the group, as always. On: the page's own changes only; ours are counted apart.
    const n = Number((split ? g.ownPages : g.pages) ?? 0);
    const urls = (split ? g.ownUrls : g.urls) ?? [];
    if (split && rendersInRoom(id, build)) { checker += Number(g.checker ?? 0); unverified += Number(g.unverified ?? 0); }
    if (!(n > 0)) continue;
    if (!rendersInRoom(id, build)) { withheld += n; continue; }
    groups.push({
      ...(split ? { section: unsteady.has(id) ? 'varies' : g.change === 'no_longer_detected' ? 'gone' : 'new' } : {}),
      key: `${g.change}:${id}`,
      order: ORDER[g.change],
      title: copyFor(id).title,
      sentence: changeSentence(g.change, n, onDay, baseDay),
      paths: (Array.isArray(urls) ? urls : []).slice(0, 5).map(pathOf),
      more: Math.max(0, n - (Array.isArray(urls) ? Math.min(urls.length, 5) : 0)),
    });
  }
  // With the split, "You fixed" comes first (the order the epic names), then "New".
  const sectionRank = (g) => (split ? ({ gone: 0, new: 1, varies: 2 }[g.section] ?? 1) : 0);
  groups.sort((a, b) => sectionRank(a) - sectionRank(b) || a.order - b.order || a.title.localeCompare(b.title));

  const notes = [];
  const recorded = groups.length + withheld + checker + unverified;
  if (recorded === 0) notes.push(nothingChangedSentence(baseDay));
  if (answer.truncated === true) {
    const c = answer.counts ?? {};
    notes.push(truncatedSentence(Number(c.detected ?? 0) + Number(c.detectedAgain ?? 0) + Number(c.noLongerDetected ?? 0)));
  }
  const notCompared = (Array.isArray(answer.notCompared) ? answer.notCompared : []).filter((id) => rendersInRoom(String(id), build));
  if (notCompared.length > 0) notes.push(typesNotComparedSentence(notCompared.length));
  if (withheld > 0) notes.push(withheldSentence(withheld));
  if (checker > 0) notes.push(checkerUpdatedSentence(checker, onDay));
  if (unverified > 0) notes.push(checkerUnverifiedSentence(unverified));

  return {
    heading: comparedHeading(onDay, baseDay),
    groups: groups.map(({ order, ...rest }) => rest),
    notes,
  };
}
