// What an empty "What to do" list says (emptyListLine, read by WhatToDo.jsx).
//
// Pure — no fetches, no JSX. Seam-tested in tests/insightActions.test.ts.

import { chanceCount } from './heldBack';

/**
 * What an empty list says, and it must say WHY it is empty.
 *
 * "Nothing needs your attention this week" is a claim about the site. Printing
 * it because a picker is set would be the card lying about a clean week, in
 * win-green, while it is holding findings behind a filter. So the filtered case
 * says so and names the real total instead.
 *
 * NO DATA IS NOT AN ALL-CLEAR. The green line also showed on a workspace that
 * had never sent a visit, and on runs that held findings back and could not
 * measure an area. Green now needs all three: visits known to have arrived
 * (`sessions`, the roster's count), a run, and a run that checked everything
 * (`suppressed` 0, no `absentSurfaces`). `areaName` turns a surface key into
 * the sidebar's name for it.
 *
 * @param {number} total
 * @param {boolean} filtering
 * @param {{
 *   sessions?: number | null,
 *   run?: { suppressed?: number, absentSurfaces?: string[] } | null,
 *   areaName?: (key: string) => string,
 * }} [context]
 * @returns {{ tone: string, text: string }}
 */
export function emptyListLine(total, filtering, { sessions = null, run = null, areaName = (k) => k } = {}) {
  // One picker is left on the page (Area), so the sentence names it.
  if (filtering) {
    return {
      tone: 'muted',
      text:
        total === 1
          ? 'Nothing matches this area. There is 1 to-do in the list — clear the area to see it.'
          : `Nothing matches this area. There are ${Number(total).toLocaleString('en-US')} to-dos in the list — clear the area to see them.`,
    };
  }
  if (sessions === 0) {
    return {
      tone: 'muted',
      text: 'Nothing has reached us from this site yet, so there was nothing to check. This list fills in once visits arrive.',
    };
  }
  if (!run) {
    return { tone: 'muted', text: 'The weekly check has not run for this site yet, so there is no list to show.' };
  }
  const absent = run.absentSurfaces ?? [];
  if ((run.suppressed ?? 0) > 0 || absent.length > 0) {
    const limits = [];
    if (absent.length > 0) limits.push(`We could not measure ${absent.map(areaName).join(' or ')} for this site yet.`);
    // #5: only the reason the run recorded. A run before 0271 recorded none.
    if ((run.suppressed ?? 0) > 0) {
      limits.push(
        chanceCount(run) > 0
          ? 'Some possible to-dos could not be told apart from chance, so we held them back.'
          : 'Some possible to-dos were held back this week.',
      );
    }
    return { tone: 'muted', text: `Nothing crossed the bar this week, which is not the same as a clean week. ${limits.join(' ')}` };
  }
  const text = 'Nothing needs your attention this week.';
  return { tone: Number(sessions) > 0 ? 'win' : 'muted', text };
}
