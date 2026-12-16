import type { PgDriver } from './driver';
import {
  WATCHED_SERIES_DAYS,
  receivedDay,
  receivedDaysRange,
  type DigestDaySeries,
  type DigestTopPage,
  type DigestWatched,
} from './digest';

/**
 * CVL-74 / S11 — what was watched: the reported day's own traffic.
 *
 * One of the five detectors `digest-detectors.ts` runs, and the only one that
 * files no finding — it is the numbers under the briefing that say what the
 * other four were reading. Read-only and side-effect free like the rest.
 *
 * WIDENED 2026-08-23. The day's three totals were the only thing the email
 * ever printed, and it printed ONE of them ("we watched 18 visits"): a
 * briefing with nothing to report was three sentences and 1.4 KB, against a
 * competitor's weekly that carries stat tiles, a seven-day chart and a table.
 * The extra numbers here are what the layout needed, and every one of them is
 * measured — nothing below estimates, models or fills a gap.
 *
 * THE SERIES IS ALSO THE BASELINE. The delta beside each tile is that day
 * against the mean of the SAME series, so the chart and the comparison can
 * never disagree — there is one set of numbers behind both (the reported
 * day's totals row is the series' last day).
 *
 * DAYS WITH NO TRAFFIC ARE REAL ZEROS AND ARE INCLUDED. Every day of the
 * window is read, one day per statement (CVL-471), and a day with no events
 * counts to zero rather than being skipped, so a site that
 * went quiet on Tuesday shows a Tuesday of zero rather than a seven-bar chart
 * silently drawn from four bars. That distinction is the whole point of the
 * chart.
 */

type WatchedTotals = Required<Pick<DigestWatched, 'visits' | 'pageviews' | 'pages'>>;

export async function watchedNumbers(
  db: PgDriver,
  workspaceId: string,
  digestDate: string,
): Promise<WatchedTotals & { series: DigestDaySeries[]; top_pages: DigestTopPage[] }> {
  // CVL-471 (CVA-59): one received day per statement. The seven-day series used to be one statement over
  // [removed when published: a note that named a real site or a private business detail]
  // statement timeout, so that site got no digest. One day is the totals query's own shape (~4 s there).
  // The days run one after another, not at once, to keep the morning job's load flat.
  const dayTotals = (day: string) =>
    db.query<WatchedTotals>(
      `SELECT COUNT(DISTINCT e.session_id)::int AS visits,
              COUNT(*) FILTER (WHERE e.event_key = 'pageview')::int AS pageviews,
              COUNT(DISTINCT e.path) FILTER (WHERE e.event_key = 'pageview')::int AS pages
       FROM events_v2 e
       WHERE e.workspace_id = $1
         AND e.is_internal = false
         AND ${receivedDay('e')} = $2::date
         AND ${receivedDaysRange('e', '$2::date', '$2::date')}`,
      [workspaceId, day],
    );
  const [totals, topPages] = await Promise.all([
    dayTotals(digestDate),
    db.query<DigestTopPage>(
      `SELECT e.path                                    AS path,
              COUNT(*)::int                             AS pageviews,
              COUNT(DISTINCT e.session_id)::int         AS visits
       FROM events_v2 e
       WHERE e.workspace_id = $1
         AND e.is_internal = false
         AND e.event_key = 'pageview'
         AND e.path IS NOT NULL
         AND ${receivedDay('e')} = $2::date
         AND ${receivedDaysRange('e', '$2::date', '$2::date')}
       GROUP BY e.path
       ORDER BY COUNT(*) DESC, e.path ASC
       LIMIT 5`,
      [workspaceId, digestDate],
    ),
  ]);

  // Every day of the window, a quiet one as a real zero; the reported day is the totals already read.
  const series: DigestDaySeries[] = [];
  for (let back = WATCHED_SERIES_DAYS - 1; back >= 0; back--) {
    const date = new Date(Date.parse(`${digestDate}T00:00:00Z`) - back * 86_400_000).toISOString().slice(0, 10);
    const row = back === 0 ? totals[0]! : (await dayTotals(date))[0]!;
    series.push({ date, visits: row.visits, pageviews: row.pageviews });
  }

  return { ...totals[0]!, series, top_pages: topPages };
}
