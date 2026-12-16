// CVL-521 (owner 10-27, keeping the 10-17 ruling CVL-340): a visit whose page view was lost — an error whose
// breadcrumbs show the page view fired (sessions-issues.ts eventMakesVisit) — is a visit, and it landed on its entry
// page: that landing is one view of it. Every place that counts a page's views adds these, so Traffic › Pages, its
// [removed when published: a note that named a real site or a private business detail]
// "178.9% leave"). A read that already holds the range's visits (`sess`) takes them from there with LOST_PAGEVIEW;
// one that does not reads lostViews, on idx_sessions_lost_pageview (0490). Imports nothing (paths-sql.mjs reads it).

/** The visits whose landing is a view: Home's visits (not internal, is_visit, not a likely bot) with no page view,
 *  except a Shopify checkout's (the tag is not on checkout, so nothing was lost; each has its own /checkouts/<token>
 *  address, which would be a page of one view each; page-flow-sql.mjs keeps them apart the same way). */
export const LOST_PAGEVIEW = `not had_pageview and coalesce(entry_path, '') not like '/checkouts/%'`;

/** `(path, n)` rows: workspace $1's lost-pageview visits that started in [from, to), one view of each entry page. */
export const lostViews = (from, to) => `select entry_path path, 1 n from sessions
    where workspace_id = $1 and is_visit and ${LOST_PAGEVIEW} and not is_internal and not likely_bot
      and started_at >= ${from} and started_at < ${to}`;
