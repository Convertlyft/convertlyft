// CVL-532: what the SEO room needs to say what is happening on a new site's first run. Its own module:
// seo-room-reads.mjs sits at the file-size limit.

/** Search Console's first numbers arrive with the daily capture: [hour, minute] UTC of gsc-capture-new (a new
 *  property) and gsc-capture, in day order. Pinned to packages/db/src/job-registry.mjs by seo-room-flow-facts-532.test.ts. */
export const GSC_CAPTURE_UTC = Object.freeze([[2, 20], [5, 15]]);

/** The next daily capture after `now`, today or tomorrow. */
export function nextGscCheck(now = new Date()) {
  const at = (days, [hour, minute]) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + days, hour, minute));
  // ponytail: tomorrow's first capture is always after now; the fallback only tells the type checker so.
  return [0, 1].flatMap((days) => GSC_CAPTURE_UTC.map((time) => at(days, time))).find((t) => t > now) ?? at(1, GSC_CAPTURE_UTC[0]);
}

/** The flow read's first-run facts: `firstRun` until a chain has finished for this site, and when Search Console is next read. */
export async function flowFacts(db, ws, now = new Date()) {
  const res = await db.query(`select exists (select 1 from seo_flow_runs where workspace_id = $1 and status = 'done') as done`, [ws]);
  const row = (Array.isArray(res) ? res : res?.rows ?? [])[0];
  return { firstRun: !row?.done, gscNextCheckAt: nextGscCheck(now).toISOString() };
}
