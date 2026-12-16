// What the frame — sidebar, header, range picker, connection banner — reads,
// and from where. Pure, so the rule is vitest-seamed (apps/web/tests/frame-reads.test.ts).
//
// THE FRAME DOES NOT READ HOME'S SUMMARY (app audit 2026-09-30, shell-scale:
// /summary "breaks"). It used to: /summary was mounted on every page because
// the frame took the site's name, its first day and the data service's health
// off it — and /summary reads the range on screen plus the period before it,
// so every page paid Home's heaviest read, and a /summary that timed out told
// every page "Live connection lost" while that page's own reads were fine.
//
// Now the name and the first day come from the roster (/workspaces), which the
// frame loads once anyway; /summary is read only where Home is on screen; and
// off Home the banner speaks for the frame's own read. The clock is the
// device's (calendar.js todayIso).

// RoomSwitch renders Home (MainGrid) for both.
const SUMMARY_PAGES = new Set(['home', 'billing']);

/** Whether the room on screen reads /summary. */
export function readsSummary(page) {
  return SUMMARY_PAGES.has(page);
}

/** The roster's row for `ws`: its name, its first day (workspaces.created_at, in its report zone) and
 *  that zone (K3). All null before the roster lands, and for a workspace not on it. */
export function frameSite(workspaces, ws) {
  const row = (workspaces ?? []).find((w) => w.id === ws);
  return { name: row?.name ?? null, firstDay: row?.firstDay ?? null, reportZone: row?.reportZone ?? null };
}

/**
 * Whether the "Live" dot may say Live, and whether to show "Live connection
 * lost". The read that decides is the one the page on screen depends on: Home's
 * own /summary on Home, the roster everywhere else. The Today range's /live poll
 * counts on every page, as before.
 */
export function frameHealth({ page, summaryStatus, rosterFailed, liveStale, rangeKey }) {
  const readFailed = readsSummary(page) ? summaryStatus === 'failed' : Boolean(rosterFailed);
  return {
    liveHealthy: !(readFailed || liveStale),
    connLost: readFailed || (rangeKey === 'today' && Boolean(liveStale)),
  };
}
