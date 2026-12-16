// "From Google search" on the Analytics page (app audit 2026-09-30,
// 04-understand/analytics): which state the card is in, its sentences, and the
// two top-10 tables. Pure: pinned by apps/web/tests/analytics-google.test.ts.
//
// Google's own figures (shown, clicks, rank) sit beside the tag's search-only
// visits (`search_sessions`, PR #361), never the all-channel count.
import { formatRate, searchCells } from './analyticsPage';
import { fullNumber, shiftIso, span } from './homeFormat';

/** The page rows we ask Google for (connect-server gsc-client.ts rowLimit). */
export const GSC_PAGE_CAP = 25000;
const TOP = 10;
const plural = (n, one, many) => (n === 1 ? one : many);

/** One answer from connectCall ({ status, body }; status 0 = no answer at all) → the card's state. */
export function gscState(res) {
  if (!res) return 'loading';
  const { status, body } = res;
  // QA-012b: the typed states come as a 200 now (an older server's 409 still reads the same).
  const typed = ['disconnected', 'needs_reauth', 'needs_selection'];
  if ((status === 200 || status === 409) && typed.includes(body?.status)) return body.status;
  if (status === 200) {
    const any = (body?.daily ?? []).length > 0 || Number(body?.totals?.impressions) > 0 || (body?.pages ?? []).some((p) => p.search);
    return any ? 'ok' : 'no_final';
  }
  if (status === 0) return 'down';
  if (status === 401) return 'signin';
  if (status === 403) return 'forbidden';
  return 'unavailable';
}

/** Every state that is not data: its sentence and, where there is one, its way out. */
export const GSC_COPY = {
  disconnected: { text: 'Google Search Console isn’t connected, so we can’t show what people searched before they came.', action: 'Connect Search Console', to: 'channels' },
  needs_reauth: { text: 'Google stopped letting us read Search Console for this site.', action: 'Reconnect', to: 'channels' },
  needs_selection: { text: 'Search Console is connected, but no site is picked yet.', action: 'Pick a site', to: 'channels' },
  forbidden: { text: 'Only members of this site’s team can see its Google search numbers. Ask the site’s owner to add you to the team.', action: null, to: null },
  signin: { text: 'We couldn’t confirm your sign-in for Google search numbers. Reload the page; if it stays, sign out and back in.', action: null, to: null },
  unavailable: { text: 'Google didn’t answer just now. Nothing is lost.', action: 'Try again', to: 'retry' },
  down: { text: 'Our connect service isn’t answering, so Google search numbers can’t load. Nothing is lost.', action: 'Try again', to: 'retry' },
  no_final: { text: 'Google hasn’t finalized any search numbers for these dates yet. It adds them a few days late.', action: null, to: null },
};

export function gscLead(body) {
  const shown = Number(body?.totals?.impressions) || 0;
  const clicks = Number(body?.totals?.clicks) || 0;
  return `Google showed your pages ${fullNumber(shown)} ${plural(shown, 'time', 'times')} and people clicked ${fullNumber(clicks)} ${plural(clicks, 'time', 'times')}.`;
}

/** The dates Google's numbers cover, from its own last final day, and the days not in yet. */
export function gscCaption(body) {
  const daily = body?.daily ?? [];
  const last = daily.length ? daily[daily.length - 1].date : body?.to;
  const lag = last && body?.to && last < body.to ? ` Google adds its numbers a few days late, so ${span(shiftIso(last, 1), body.to)} isn’t in yet.` : '';
  return `${span(body?.from, last)}.${lag}`;
}

/** Average position: one fixed decimal ("53.0" beside "69.8"), a dash with none. */
export const rankText = (p) => (Number(p) > 0 ? Number(p).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '—');
const clickRate = (ctr) => `Click rate ${formatRate(Number(ctr || 0) * 100)}`;

const pagesWithSearch = (body) => (body?.pages ?? []).filter((p) => p.search);

/** The Pages tab: pages Google showed, by clicks then shown, top 10, with the search-only visits. */
/** @param {any} body  the Search Console data answer @returns {any[]} */
export function topPages(body) {
  return pagesWithSearch(body)
    .slice()
    .sort((a, b) => b.search.clicks - a.search.clicks || b.search.impressions - a.search.impressions)
    .slice(0, TOP)
    .map((p) => {
      const cells = searchCells(p.site);
      return {
        path: p.path,
        shown: fullNumber(p.search.impressions),
        clicks: fullNumber(p.search.clicks),
        clickRate: clickRate(p.search.ctr),
        rank: rankText(p.search.position),
        fromSearch: typeof cells.visits === 'number' ? cells.visits : '—',
        converted: typeof cells.converted === 'number' ? cells.converted : '—',
      };
    });
}

/** The Searches tab: the first ten, in Google's order. */
/** @param {any} body @returns {any[]} */
export function topSearches(body) {
  return (body?.queries ?? []).slice(0, TOP).map((q) => ({
    query: q.query,
    shown: fullNumber(q.impressions),
    clicks: fullNumber(q.clicks),
    clickRate: clickRate(q.ctr),
    rank: rankText(q.position),
  }));
}

export const pagesCount = (body) => pagesWithSearch(body).length;
export const searchesCount = (body) => (body?.queries ?? []).length;

/** "Top 10 of 19 pages." and, at Google's page cap, the warning that totals may come up short. */
export function gscFoot(body, tab) {
  const n = tab === 'pages' ? pagesCount(body) : searchesCount(body);
  const word = tab === 'pages' ? plural(n, 'page', 'pages') : plural(n, 'search', 'searches');
  return {
    line: `Top ${fullNumber(Math.min(n, TOP))} of ${fullNumber(n)} ${word}.`,
    cap: tab === 'pages' && n >= GSC_PAGE_CAP ? `Google lists at most ${fullNumber(GSC_PAGE_CAP)} pages, so the totals above may come up short.` : null,
  };
}

/**
 * Google Business Profile, one line under the card. A profile with no location
 * picked (409 needs_selection) used to render nothing; grant-pending and real
 * numbers keep what they had. Not connected says nothing, as before.
 */
export function gbpModel(res) {
  if (!res) return null;
  const { status, body } = res;
  // QA-012: typed states come as a 200 now; a 409 is still read the same while an older server answers.
  if ((status === 200 || status === 409) && body?.status === 'needs_selection') return { kind: 'needs_selection' };
  if (status === 200 && body?.status === 'grant_pending') return { kind: 'grant_pending' };
  if (status === 200 && body?.status === 'ok' && body.totals) return { kind: 'data', location: body.location, totals: body.totals };
  return null;
}
