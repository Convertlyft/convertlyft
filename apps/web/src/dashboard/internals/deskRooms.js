// CVL-942 — "AI at work": the pages of the menu that open as a pane (owner, 16 Nov: "the AI AT Work pane should be
// where a user does all his work"; "Rooms become panes", the left menu stays). Each is the real page (RoomSwitch's
// own table), for this site, in a pane; `page` and `params` are its address, as the menu opens it. Named by its menu
// word. Pages shown only while a per-site switch is on (SEO reports, Heatmaps, Site reviews) are left out for now.
import { ROOMS, SEO_ROOM } from '../../../../../packages/db/src/owner-words';

export const ROOM_PANES = [
  { id: 'analytics', page: 'analytics', title: ROOMS.analytics.menu },
  { id: 'funnels', page: 'funnels', title: ROOMS.funnels.menu },
  { id: 'sessions', page: 'sessions', title: ROOMS.sessions.menu },
  { id: 'health', page: 'health', title: ROOMS.health.menu },
  { id: 'insights', page: 'insights', title: ROOMS.insights.menu },
  { id: 'errors', page: 'errors', title: ROOMS.errors.menu },
  { id: 'friction', page: 'friction', title: ROOMS.friction.menu },
  { id: 'briefs', page: 'seo', params: { view: 'opportunities' }, title: SEO_ROOM.menuPlans },
  { id: 'drafts', page: 'seo', params: { view: 'drafts' }, title: SEO_ROOM.menuDrafts },
  { id: 'keywords', page: 'seo', params: { view: 'keywords' }, title: SEO_ROOM.menuKeywords },
  { id: 'rankings', page: 'seo', params: { view: 'rank' }, title: SEO_ROOM.menuRankings },
  { id: 'competitors', page: 'seo', params: { view: 'competitors' }, title: SEO_ROOM.menuCompetitors },
];

export const roomPane = (id) => ROOM_PANES.find((r) => r.id === id) ?? null;

/** The pane a link to `page` opens: that page's own entry (for the SEO page, the one on the same screen). */
export function roomFor(page, params = {}) {
  const same = ROOM_PANES.filter((r) => r.page === page);
  return same.find((r) => !r.params || r.params.view === params.view) ?? same[0] ?? null;
}

// Owner, 17 Nov ("a virtual screen that walks through the website"; real visits, replayed): the moments a recorded
// visit can open just before (the player's own event names), and the one visit the AI asks to play, or null when
// its id or moment is not one to trust.
const MOMENTS = ['rageclick', 'dead_click', 'exception', 'error'];
export function visitOf(step) {
  const id = step?.session;
  if (typeof id !== 'string' || !/^[\w-]{1,100}$/.test(id)) return null;
  return { session: id, ...(MOMENTS.includes(step.at) ? { at: step.at } : {}) };
}
