import { dayLabel } from './homeFormat.js'; // .js: the stats server (server.mjs) loads this file under plain Node

// CVL-523 (owner decision 2026-10-30): from this day a browser that draws with software graphics (the tag's SwiftShader
// signal, packages/db/src/bot-signals.ts) is a likely bot, so it is no longer a visit. A site that had such visits sees
// its visits step down on the day, and Home's chart and Traffic's tiles say why when the dates picked cross it.
// Pure: the server reads the day too (visit-rule-note-sql.mjs).

/** The day the rule went live. Set at merge and corrected after the deploy if it slipped: never a day before it was live.
 *  3 Nov restack (Orch): the merge slipped past 2026-10-31, so it is the first day it is sure to be live, 2026-11-04;
 *  if the deploy that carries it lands after that day, move this to that day. */
export const SOFTWARE_GRAPHICS_DAY = '2026-11-04';

/** The dates picked cross the day: some counted under the old rule, some under the new. */
export const crossesSoftwareGraphicsDay = (from, to) =>
  Boolean(from && to) && from < SOFTWARE_GRAPHICS_DAY && SOFTWARE_GRAPHICS_DAY <= to;

/** The note, or null: only on a site that had such visits (`affected`, /visit-rule-note), only when the dates cross the day. */
export function visitRuleNote({ from, to, affected }) {
  if (affected !== true || !crossesSoftwareGraphicsDay(from, to)) return null;
  return `From ${dayLabel(SOFTWARE_GRAPHICS_DAY)}, visits from browsers that draw with software graphics, a common sign of automated traffic, no longer count as visits.`;
}
