/**
 * D2 / R6 — WHAT ASK CAN READ ABOUT THE PAGE SOMEBODY IS STANDING ON.
 *
 * THE MAP IS SERVER-SIDE AND IT MAPS TO READINGS, NOT TO DATA. The browser
 * says which page it is on; the SERVER decides which reading that entitles the
 * turn to run. Nothing about the page's contents crosses the wire, so every
 * figure in the answer is still a citation this service produced.
 *
 * A PAGE IS ONLY MAPPED WHERE THE MATCH IS HONEST. The pairs below are ones
 * where the reading really answers what the page shows. Everything else is
 * deliberately absent: a page mapped to a reading that is merely nearby would
 * put a "looking at this page" chip over an answer about something else, which
 * is worse than no chip at all.
 *
 * THE CHIP IS A PROMISE. It shows only for a mapped page (`pageIsMapped`), and
 * the server publishes the list so the browser cannot invent one.
 */

/**
 * page → the reading that answers what that page shows.
 *
 * `live` is the one this slice exists for: the pane on Live said nothing was
 * arriving while the page above it said "streaming", because the pane could
 * not see what the page showed.
 */
export const PAGE_READINGS: Readonly<Record<string, string>> = {
  live: 'cvl_live_feed',
  errors: 'cvl_issues_list',
  friction: 'cvl_dead_clicks',
  funnels: 'cvl_funnels_list',
  sessions: 'cvl_sessions_summary',
  replays: 'cvl_replays_list',
  alerts: 'cvl_watch',
  // CVL-1062: What to do reads its to-dos. cvl_recommendations was removed; cvl_todos_list is its named successor,
  // and Ask already sends a cvl_todos_list answer to this page (AskAnswer.jsx).
  insights: 'cvl_todos_list',
  seo: 'cvl_seo_audit',
  // NOT MAPPED, ON PURPOSE:
  //   home, analytics  — the headline numbers are already the reading floor's,
  //                      so a chip would claim something extra was read.
  //   heatmaps, paths  — no reading answers "what this heatmap shows"; the
  //                      nearest ones are about pages, not about the picture.
  //   health, digests, tasks, settings, channels, ask — nothing to read that
  //                      the turn does not already have.
};

/** The pages the chip may show for. Published so the browser shows it for
 *  exactly the pages the server will actually read, and no others. */
export const MAPPED_PAGES: readonly string[] = Object.keys(PAGE_READINGS);

export function pageIsMapped(page: string | null | undefined): boolean {
  return typeof page === 'string' && page in PAGE_READINGS;
}

/** The reading to add to the floor for this page, or null. */
export function readingForPage(page: string | null | undefined): string | null {
  return typeof page === 'string' ? (PAGE_READINGS[page] ?? null) : null;
}

/**
 * The receipt the thread shows after a turn that had a page to read.
 *
 * It says what was READ, not what the page contains — the distinction the
 * whole design rests on. A reading that refused says so and the answer goes
 * ahead without it, because half an answer is worse than an answer with a
 * stated hole in it.
 */
export function pageReceipt(page: string | null | undefined, ran: boolean): string | null {
  const reading = readingForPage(page);
  if (reading === null) return null;
  return ran ? `Read what the ${page} page shows` : "Couldn't read this page";
}
