// CVL-500 B: what Site audit counts (SiteAudit.jsx: the Issues tile and the lanes), in one place, so the line on Home,
// What to do, setup and the Overview (internals/first-audit.js) says the same numbers.
import { laneOf } from '../../../../../../seo-audit-noise.mjs';

/** S3d: the shown run's issues Site audit counts: those the owner said are on purpose are not. */
export const countedIssues = (shown, onPurpose = []) =>
  (Array.isArray(shown?.summary?.issues) ? shown.summary.issues : []).filter((i) => !onPurpose.includes(i.issueId));

/** An issue still open: not wholly Expected (a noindex where it belongs). The Issues tile and the lanes count these. */
export const isOpenIssue = (i) => !(i.shown === 0 && i.expectedCount > 0);

/** Site audit's counts of typed issues: the Issues tile, and its "You fix it" / "Your developer" groups. */
export function openCounts(typed) {
  const open = typed.filter(isOpenIssue);
  return { issues: open.length, youFix: open.filter((i) => laneOf(i.issueId) === 'you_fix').length, developer: open.filter((i) => laneOf(i.issueId) === 'developer').length };
}
