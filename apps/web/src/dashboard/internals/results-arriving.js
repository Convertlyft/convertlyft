// CVL-921 S4 (owner ruling 15 Nov): setup's check "Results arriving: yes / not yet". Read off /summary's purchase
// facts, the ones Home's own note reads (homeMetrics.js neverResult): the last day any event landed on the site's
// result step, and the results of the window read. Null when the read does not say: nothing is claimed.
import { RESULTS, aOrAn } from '../../../../../packages/db/src/owner-words';
import { dayLabel } from './homeFormat';

/**
 * @param {any} summary  /summary's answer
 * @param {string | null} [siteType]
 * @returns {{ arriving: boolean, line: string } | null}
 */
export function resultsArriving(summary, siteType = null) {
  const p = summary?.purchase;
  if (p?.mapped !== true || typeof p.orders !== 'number') return null;
  const one = (RESULTS[siteType] ?? RESULTS.unknown).one;
  if (typeof p.lastOrderDay === 'string') return { arriving: true, line: `Results arriving: yes. The last ${one} was recorded on ${dayLabel(p.lastOrderDay)}.` };
  if (p.orders + (p.unstitched?.orders ?? 0) > 0) return { arriving: true, line: 'Results arriving: yes.' };
  return { arriving: false, line: `Results arriving: not yet. We have never received ${aOrAn(one)} from this site.` };
}
