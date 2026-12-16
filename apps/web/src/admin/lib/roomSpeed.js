import { ROOMS, WORK } from '../../../../../packages/db/src/owner-words';
// L1 (docs/design/SPEED-SCALE-BUILD.md): the admin Overview's "Room speed, real people"
// section, decided without a DOM. The figures are /api/admin/speed's: a p75 per room and
// kind from the dashboard's own timings. A p75 is shown only with enough samples; one over
// its budget (master plan Q14: warm 100 ms, cold 1 s) says so in words, in amber.

/** Rooms by the names the dashboard's sidebar gives them (components/MenuContent.jsx NAV_PAGES;
 *  a test holds them equal). The admin bundle does not load the dashboard's menu, so it keeps this copy. */
export const ROOM_LABELS = Object.freeze({
  home: ROOMS.home.menu, reviews: ROOMS.reviews.menu, desk: ROOMS.desk.menu, ask: WORK.ask, insights: ROOMS.insights.menu, live: ROOMS.live.menu, errors: ROOMS.errors.menu, health: ROOMS.health.menu,
  friction: ROOMS.friction.menu, analytics: ROOMS.analytics.menu, funnels: ROOMS.funnels.menu, paths: ROOMS.paths.menu, sessions: ROOMS.sessions.menu, seo: ROOMS.seo.menu,
  swaps: ROOMS.swaps.menu, tasks: ROOMS.tasks.menu, digests: ROOMS.digests.menu, alerts: ROOMS.alerts.menu, channels: ROOMS.connections.menu,
  destinations: ROOMS.destinations.menu, install: 'Install', developer: 'Developer', 'connected-apps': ROOMS.connectedApps.menu,
  billing: 'Plans & billing', settings: ROOMS.settings.menu, 'seo-reports': ROOMS.seoReports.menu, // CVL-540
  // Rooms reached from inside another room, not from the sidebar.
  replays: 'Replays', heatmaps: 'Heatmaps', notifications: 'Notifications', setup: 'Setup',
  'page-types': ROOMS.pageTypes.menu, // PT8 (#701)
});

export const roomLabel = (room) => ROOM_LABELS[room] ?? room;

export const KIND_COLUMNS = Object.freeze([
  { kind: 'warm', label: 'Switch', budget: 'warmMs' },
  { kind: 'warm-fetch', label: 'Switch, code fetched', budget: 'warmMs' },
  { kind: 'cold-hint', label: 'Page load, signed in before', budget: 'coldMs' },
  { kind: 'cold-nohint', label: 'Page load, first time', budget: 'coldMs' },
]);

const duration = (ms) => (ms >= 1000 ? `${ms / 1000} s` : `${ms} ms`);
const samplesText = (n) => `${n} ${n === 1 ? 'sample' : 'samples'}`;

/** One cell. `p75Ms` null with samples = the open-ended top bucket (JSON has no Infinity). */
export function speedCell(entry, budgetMs) {
  if (!entry || !entry.samples) return { text: '—', note: 'no samples', tone: 'neutral' };
  if (!entry.enough) return { text: 'too few', note: samplesText(entry.samples), tone: 'neutral' };
  const top = entry.p75Ms === null || entry.p75Ms === undefined || !Number.isFinite(entry.p75Ms);
  const over = top || entry.p75Ms > budgetMs;
  return {
    text: top ? '> 10 s' : `≤ ${duration(entry.p75Ms)}`,
    note: `${samplesText(entry.samples)}${over ? ' · over budget' : ''}`,
    tone: over ? 'amber' : 'neutral',
  };
}

/** One row per room that has any samples, in the order the server sent them; a cell per KIND_COLUMNS. */
export function speedRows(body) {
  const rooms = [];
  const by = new Map();
  for (const r of body?.rooms ?? []) {
    if (!by.has(r.room)) {
      by.set(r.room, {});
      rooms.push(r.room);
    }
    by.get(r.room)[r.kind] = r;
  }
  return rooms.map((room) => ({
    room,
    label: roomLabel(room),
    cells: KIND_COLUMNS.map((c) => speedCell(by.get(room)[c.kind], body.budgets?.[c.budget] ?? Infinity)),
  }));
}
