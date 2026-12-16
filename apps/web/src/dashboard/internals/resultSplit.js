// CVL-921 S5 (owner ruling 15 Nov): a result count that includes results with no visit to tie them to says its two
// parts, in the same words on Home (homeMetrics.js) and on Traffic (analyticsModel.js): "3 sign-ups: 1 from a visit,
// 2 with no visit to tie to". A shop's are its Orders tile's own (homeMetrics.js captionOf); a site with no type yet
// counts none (noVisitResults).
import { RESULTS } from '../../../../../packages/db/src/owner-words';
import { fullNumber } from './homeFormat';

/** Whether a site of this type counts a result with no visit in its result (Home's tile, cvl_kpi, Traffic's tile). */
/** @param {string | null} [siteType] */
export const countsNoVisit = (siteType = null) => Boolean(siteType) && siteType !== 'shop';

/**
 * @param {number} fromVisit  the visits that reached the result @param {number} noVisit  the results with no visit
 * @param {string | null} [siteType]
 * @returns {{ total: number, fromVisit: number, noVisit: number, lead: string, line: string } | null}  null with nothing to say apart
 */
export function resultSplit(fromVisit, noVisit, siteType = null) {
  if (!countsNoVisit(siteType) || !(noVisit > 0)) return null;
  const w = RESULTS[siteType] ?? RESULTS.unknown;
  const total = fromVisit + noVisit;
  const lead = `${fullNumber(fromVisit)} from a visit, ${fullNumber(noVisit)} with no visit to tie to`;
  return { total, fromVisit, noVisit, lead, line: `${fullNumber(total)} ${total === 1 ? w.one : w.many}: ${lead}` };
}
