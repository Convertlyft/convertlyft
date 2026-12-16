// Before the press (DESIGN §9): what a crawl uses of the plan, in the owner words.
// CVL-448 (a): credits are a hidden cost meter, so nothing here prices a press in
// credits; research, rank checks and AI answers are included in the plan.
import { crawlCharge } from '../../../../../../../../packages/db/src/plans';
import { PRICING } from '../../../../../../../../packages/db/src/owner-words';
import { fmtNum } from '../../format';

/** A crawl's line: the allowance by its name and what is left; null when nothing is on file.
 * @param {number} pages
 * @param {number | null} [pagesLeft]
 */
export const crawlQuoteLine = (pages, pagesLeft = null) => {
  const p = Math.floor(Number(pages));
  if (!(p > 0) || pagesLeft == null) return null;
  const head = `${PRICING.pagesScanned}: ${fmtNum(pagesLeft)} left.`;
  return crawlCharge(p, pagesLeft) === 0 ? `${head} ${PRICING.refills}.` : `${head} ${PRICING.refills}, or ${PRICING.moveUp.toLowerCase()}.`;
};
