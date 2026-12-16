// THE 8 PLACES + SETTINGS (CVL-388 S7, owner grill 2026-10-17). The sidebar, the phone bar and
// the tabs inside a place all read this one table. Each page belongs to exactly one place, so the
// sidebar highlights the place you are in, never Home by mistake. A place with several pages
// shows them as tabs until its own slice rebuilds it (S9 What to do, S15 Traffic, S18 Recordings,
// S19/S20 Site health, S30 Settings); the tabs keep every existing room one tap away meanwhile.
//
// Not in any place: 'swaps' (Try a change appears once a site's tag can run it), 'look-c' (the
// sample page) and 'setup' (the first-run wizard). 'replays' (one recording, opened from a list)
// is inside Recordings but is not a tab.
// They highlight nothing and stay reachable by link and by the Ctrl+K palette (NAV_PAGES).
import { ROOMS } from '../../../../../packages/db/src/owner-words';

/** @type {{ place: string, label: string, group?: string, tabs?: [string, string][], pages?: string[] }[]} */
export const PLACES = [
  // Live is Home's "on site now" chip (S10, components/home/LiveChip.jsx), so it is a page of Home, not a tab.
  { place: 'home', label: ROOMS.home.menu, pages: ['home', 'ask', 'live'] },
  // CVL-519 (owner G2): Site reviews, the line under Home. `when` names the read that decides it shows: the menu
  // draws it only once /connect/reviews answers (its runtime switch is on), never as a dead link.
  { place: 'reviews', label: ROOMS.reviews.menu, pages: ['reviews'], when: 'reviews' },
  // S9-3: Tasks folded into What to do (an owner's own to-do) and Alerts into Settings › Alerts (route.js MOVED).
  { place: 'insights', label: ROOMS.insights.menu, pages: ['insights'] },
  // CVL-916 (owner, 13 and 15 Nov 2026): AI at work. Like Site reviews, the menu draws it only once its read answers
  // (/connect/desk is 404 while the site's switch is off), never as a dead link.
  { place: 'desk', label: ROOMS.desk.menu, pages: ['desk'], when: 'desk' },
  // S15b: Traffic's tabs are Sources | Pages, inside the one page (TRAFFIC_TABS, ?tab=pages). Journeys answers as
  // Traffic › Pages (route.js MOVED). Your pages moved, whole, to Settings (its tab below).
  { place: 'analytics', label: ROOMS.analytics.menu, group: 'visitors', pages: ['analytics', 'paths'] },
  { place: 'funnels', label: ROOMS.funnels.menu, group: 'visitors', pages: ['funnels'] },
  {
    place: 'sessions', label: ROOMS.sessions.menu, group: 'visitors',
    tabs: [['sessions', ROOMS.sessions.menu], ['heatmaps', ROOMS.heatmaps.menu]],
    pages: ['replays'],
  },
  {
    place: 'health', label: ROOMS.health.menu, group: 'problems',
    tabs: [['health', ROOMS.health.menu], ['friction', ROOMS.friction.menu], ['errors', ROOMS.errors.menu]],
  },
  { place: 'seo', label: ROOMS.seo.menu, group: 'grow', pages: ['seo'] },
  // CVL-540: in the menu only while seo_reports is on (MenuContent asks /seo/reports).
  { place: 'seo-reports', label: ROOMS.seoReports.menu, group: 'grow', pages: ['seo-reports'] },
  {
    place: 'connected-apps', label: ROOMS.connectedApps.menu, group: 'setup',
    tabs: [['connected-apps', ROOMS.connectedApps.menu], ['developer', ROOMS.developer.menu]],
  },
  {
    place: 'settings', label: ROOMS.settings.menu, group: 'setup',
    tabs: [
      ['settings', ROOMS.settings.menu], ['install', ROOMS.install.menu], ['billing', ROOMS.billing.menu],
      ['digests', ROOMS.digests.menu], ['channels', ROOMS.connections.menu], ['destinations', ROOMS.destinations.menu],
      // CVL-388 S15b: Settings › Your pages is the Page types room, unchanged; #/page-types is this tab, so every
      // link into it (?lane=, ?type=, ?group=) keeps working.
      ['page-types', ROOMS.pageTypes.menu],
    ],
    pages: ['notifications'],
  },
];

/** CVL-388 S15b: Traffic's two tabs, as `?tab=` values of #/analytics (none = Sources). */
export const TRAFFIC_TABS = [['sources', 'Sources'], ['pages', 'Pages']];

const pagesOf = (p) => [...(p.tabs ?? []).map(([page]) => page), ...(p.pages ?? [])];

const PLACE_OF = Object.fromEntries(PLACES.flatMap((p) => pagesOf(p).map((page) => [page, p])));

/** The place a page belongs to, or null (a page outside every place). */
export const placeOf = (page) => PLACE_OF[page] ?? null;

/** The tabs to show above a page: its place's, when the page is one of them. */
export function tabsFor(page) {
  const p = placeOf(page);
  return p?.tabs && p.tabs.some(([t]) => t === page) ? p.tabs : null;
}

/** Phone bottom bar: the 4 most-used places (grill: Home · What to do · Traffic · SEO) + More. */
export const PHONE_PLACES = ['home', 'insights', 'analytics', 'seo'];
