// C4 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.4): EVERY ROOM BUT HOME
// IS ITS OWN CHUNK. RoomSwitch renders these; the sidebar fetches one on hover
// or focus (prefetchRoom), so a click usually finds it already here. Each is a
// dynamic import, so a chunk gone after a deploy hits the C3 stale-chunk guard
// (shell/stale-chunk.js, vite:preloadError) and reloads once.
//
// Home (MainGrid) is NOT here: it stays in the dashboard chunk and paints with
// no wait on the room most loads land on.
import { lazyRoom } from '../internals/lazyRoom';

/** From this breakpoint Traffic › Pages shows Page detail as its own column (app-04); below it, the drawer. Here, not in
 *  pagesModel.js: RoomSwitch reads it, and importing the model put Page detail's code in the dashboard entry chunk. */
export const DETAIL_COLUMN_FROM = 'lg';

export const AnalyticsGrid = lazyRoom(() => import('./AnalyticsGrid'));
export const AnalyticsPage = lazyRoom(() => import('./AnalyticsPage'));
export const AskGrid = lazyRoom(() => import('./AskGrid'));
export const BillingGrid = lazyRoom(() => import('./BillingGrid'));
export const ChannelsGrid = lazyRoom(() => import('./ChannelsGrid'));
export const ConnectedAppsGrid = lazyRoom(() => import('./ConnectedAppsGrid'));
export const DeskPage = lazyRoom(() => import('./desk/DeskPage')); // CVL-916
export const DestinationsGrid = lazyRoom(() => import('./DestinationsGrid'));
export const DeveloperGrid = lazyRoom(() => import('./DeveloperGrid'));
export const DigestsGrid = lazyRoom(() => import('./DigestsGrid'));
export const ErrorsGrid = lazyRoom(() => import('./ErrorsGrid'));
export const FrictionGrid = lazyRoom(() => import('./friction/FrictionGrid'));
export const FunnelsGrid = lazyRoom(() => import('./FunnelsGrid'));
export const HeatmapGrid = lazyRoom(() => import('./HeatmapGrid'));
export const WhatToDo = lazyRoom(() => import('./WhatToDo'));
export const InstallGrid = lazyRoom(() => import('./InstallGrid'));
export const IssueDetail = lazyRoom(() => import('./errors/IssueDetail'));
export const LiveGrid = lazyRoom(() => import('./LiveGrid'));
export const LookCSample = lazyRoom(() => import('./LookCSample'));
export const NotificationsPage = lazyRoom(() => import('./notifications/NotificationsPage'));
export const PageTypesGrid = lazyRoom(() => import('./PageTypesGrid'));
export const ReplaysGrid = lazyRoom(() => import('./ReplaysGrid'));
export const ReviewsPage = lazyRoom(() => import('./reviews/ReviewsPage'));
export const SeoRoom = lazyRoom(() => import('../seo/room/SeoRoom'));
export const SeoReportsGrid = lazyRoom(() => import('./SeoReportsGrid')); // CVL-540
export const SessionsGrid = lazyRoom(() => import('./SessionsGrid'));
export const SettingsGrid = lazyRoom(() => import('./SettingsGrid'));
export const SetupWizard = lazyRoom(() => import('./SetupWizard'));
export const SwapsGrid = lazyRoom(() => import('./SwapsGrid'));
// CVL-388 S15b: Page detail is not a room: RoomSwitch draws it over any room whose route carries ?page=.
export const PageDetail = lazyRoom(() => import('./analytics/PageDetail'));

// page -> the room(s) its arm in RoomSwitch can render. A page not listed is an
// AnalyticsGrid variant (RoomSwitch's default arm).
const PAGE_ROOMS = {
  analytics: [AnalyticsPage],
  ask: [AskGrid],
  billing: [BillingGrid],
  channels: [ChannelsGrid],
  'connected-apps': [ConnectedAppsGrid],
  desk: [DeskPage],
  destinations: [DestinationsGrid],
  developer: [DeveloperGrid],
  digests: [DigestsGrid],
  errors: [ErrorsGrid, IssueDetail],
  friction: [FrictionGrid],
  funnels: [FunnelsGrid],
  heatmaps: [HeatmapGrid],
  insights: [WhatToDo],
  install: [InstallGrid],
  live: [LiveGrid],
  'look-c': [LookCSample],
  notifications: [NotificationsPage],
  'page-types': [PageTypesGrid],
  replays: [ReplaysGrid],
  reviews: [ReviewsPage],
  seo: [SeoRoom],
  'seo-reports': [SeoReportsGrid],
  sessions: [SessionsGrid],
  settings: [SettingsGrid],
  setup: [SetupWizard],
  swaps: [SwapsGrid],
};

export const ROOM_PAGES = Object.keys(PAGE_ROOMS);

// C5: Home stays in the dashboard chunk, but its chart is its own chunk
// (home/MetricCard.jsx renders it); pointing at Home fetches it.
export const HomeChart = lazyRoom(() => import('./home/MetricChart'));

/** Fetch a page's room chunk(s) now. Home and unknown pages resolve at once / as analytics. */
export function prefetchRoom(page) {
  if (page === 'home') return HomeChart.preload('prefetch');
  return Promise.all((PAGE_ROOMS[page] ?? [AnalyticsGrid]).map((r) => r.preload('prefetch')));
}
