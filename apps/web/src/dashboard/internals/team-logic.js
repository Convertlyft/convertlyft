// TEAM-INVITES S5 (docs/design/TEAM-INVITES-2026-09-15.md §5.1) — the words
// Settings → Team prints for a seat and an invite. Pure, no React, so every
// sentence is pinned by apps/web/tests/team-logic.test.ts without a DOM.

import { GITHUB_CONNECTOR } from '../../../../../packages/db/src/features';

/**
 * The nine grantable rights, keyed exactly as packages/db members.ts RIGHTS
 * and in the same order, labelled the way the owner reads them (Q25).
 */
export const RIGHT_LABELS = {
  tasks: 'Tasks & recommendations',
  experiments: 'Funnels, alerts & tests',
  ai_spend: 'Use AI & paid scans',
  repo_write: "Change the website's code",
  connections: 'Data connections',
  destinations: 'Where to-dos are sent',
  api_access: 'API access',
  team: 'Team',
  // A read since 2026-10-16: paying and changing the plan are the Owner's alone.
  billing: "See this site's usage and spend",
};

/**
 * The rights the picker offers and the summaries count. `repo_write` stays a label (a seat may still
 * hold it, and keeps it) but is not offered while the GitHub connector is off (features.ts).
 */
export const RIGHT_KEYS = Object.keys(RIGHT_LABELS).filter((right) => right !== 'repo_write' || GITHUB_CONNECTOR);

/** What each role starts with when the invite form opens (Q27). */
export const PRESETS = {
  admin: RIGHT_KEYS.filter((right) => right !== 'billing'),
  member: [],
};

/**
 * "Everything" for the Owner or a seat holding all nine, "View only" for none,
 * "N of 9" otherwise. Viewing is never a right, so View only is still a seat.
 */
export function rightsSummary(seat) {
  if (seat?.role === 'owner') return 'Everything';
  const held = RIGHT_KEYS.filter((right) => (seat?.rights ?? []).includes(right));
  if (held.length === RIGHT_KEYS.length) return 'Everything';
  if (held.length === 0) return 'View only';
  return `${held.length} of ${RIGHT_KEYS.length}`;
}

const DAY_MS = 86_400_000;

/**
 * "Invited · N days left" for an open invite, "Expired" for a lapsed one.
 * The days are rounded UP: an invite with ten hours left has a day left, and
 * saying "0 days left" about a link that still works would be false.
 */
export function inviteStatusLabel(invite, now = Date.now()) {
  if (invite?.status === 'expired') return 'Expired';
  const left = Math.max(1, Math.ceil((Date.parse(invite?.expires_at) - now) / DAY_MS));
  return `Invited · ${left} ${left === 1 ? 'day' : 'days'} left`;
}

/** Whether the viewer's own seat may make any change to the team. */
export function canManageTeam(you) {
  return you?.role === 'owner' || (you?.rights ?? []).includes('team');
}
