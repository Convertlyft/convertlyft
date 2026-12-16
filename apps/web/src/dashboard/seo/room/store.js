// SEO room rebuild — what the room knows that the app rail needs (badge counts,
// whether setup is finished). The rail renders outside the room and gets only
// route params, so the room publishes here and the rail subscribes.
import * as React from 'react';

// CVL-482: `briefsReading` — a brief was just made and what is left of the month is being read from the server.
let state = { badges: { opportunities: 0 }, wizard: { step: 0, done: true }, allowances: null, briefsReading: false };
const listeners = new Set();

export function publishRoom(next) {
  state = { ...state, ...next };
  for (const l of listeners) l();
}

export function useRoomStore() {
  return React.useSyncExternalStore(
    (l) => { listeners.add(l); return () => listeners.delete(l); },
    () => state,
    () => state,
  );
}

/**
 * The month's allowances, or null (none on file). An SEO content brief says how many of the month's are left;
 * research, rank checks and crawls inside the plan carry no price (CVL-448: never a credit price).
 */
export function useAllowances() {
  return useRoomStore().allowances ?? null;
}

/** "Uses 1 of your 10 SEO content briefs this month (3 left)." (D27) */
export function pagePlanLine(a) {
  const p = a?.page_plans;
  return p ? `Uses 1 of your ${p.limit.toLocaleString('en-US')} SEO content briefs this month (${p.left.toLocaleString('en-US')} left).` : null;
}

const SEEN_KEY = 'cvl_seo_opps_seen';
/** The viewer's last visit to Opportunities (per browser — a convenience, never shared state). */
export function lastSeen() {
  try { return localStorage.getItem(SEEN_KEY); } catch { return null; }
}
export function markSeen() {
  try { localStorage.setItem(SEEN_KEY, new Date().toISOString()); } catch { /* private window: badge just stays */ }
}
