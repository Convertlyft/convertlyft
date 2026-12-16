// SETTINGS, REDESIGNED (app audit 2026-09-30, 06-follow-up/settings). Every
// sentence the page prints about a person, an invite or a recording switch,
// built from the payload alone — /connect/team and /flags as they answer — so
// apps/web/tests/settings-page.test.ts pins each one without a DOM. Pure, no React.

import { RIGHT_KEYS, RIGHT_LABELS, canManageTeam } from './team-logic';
import { reportZone } from './reportZone';

export { canManageTeam };

/** The sections, in page order. `&section=` on the route names one (route.js). */
// 'settings-report-zone': the date picker's "Change" (K3) lands on that row and focuses its list.
export const SECTIONS = ['team', 'site', 'alerts', 'kept-out', 'page-type-rules', 'your-page-types', 'business-facts', 'recording-paths', 'two-step', 'settings-report-zone', 'leave'];

/** Search, the All / People / Invites filter and paging appear past this many rows. */
export const TEAM_FIND_AT = 10;
/** Rows shown at a time past the threshold. */
export const TEAM_PAGE = 50;

export const ROLE_LABEL = { owner: 'Owner', admin: 'Admin', member: 'Member' };

/** The limit beside a switch that is on with nothing recorded. The tag Install hands out
 *  (connect /install/tag `snippet`) carries no recording setting, so it says that too. */
export const TAG_LIMIT = "The tag on your site has to allow it too, and the one on the Install page doesn't allow it yet.";

const full = (n) => Number(n).toLocaleString('en-US');
const plural = (n, one, many) => `${full(n)} ${n === 1 ? one : many}`;
const DAY_MS = 86_400_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const fmt = (timeZone) => new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone });

/**
 * "Aug 14, 2026". A stored day ("2026-10-05", already the site's day on the server)
 * is printed as written; a timestamp is printed as its day in the site's zone, like every
 * other date in the app. Never the reader's own clock.
 */
export function longDate(value) {
  if (!value) return '';
  const s = String(value);
  if (DAY_RE.test(s)) return fmt('UTC').format(new Date(`${s}T00:00:00Z`));
  const t = Date.parse(s);
  return Number.isNaN(t) ? '' : fmt(reportZone()).format(new Date(t));
}

/** "You're signed in as {email}, an Admin on this site." — from `you` matched to its member row. */
export function signedInLine(team) {
  const you = team?.you;
  if (!you?.role) return null;
  const label = ROLE_LABEL[you.role] ?? you.role;
  const seat = you.role === 'owner' ? `the ${label} of this site` : `${you.role === 'admin' ? 'an' : 'a'} ${label} on this site`;
  const email = (team.members ?? []).find((m) => m.user_id === you.user_id)?.email;
  return email ? `You're signed in as ${email}, ${seat}.` : `You're signed in as ${seat}.`;
}

/**
 * The Can change column: "Everything", "View only" or "8 of 9 rights". `title`
 * lists what is held and names what is not, so the reader never has to work
 * out the missing one from a list they cannot see.
 */
export function canChangeOf(seat) {
  if (seat?.role === 'owner') return { text: 'Everything', title: null };
  const held = RIGHT_KEYS.filter((r) => (seat?.rights ?? []).includes(r));
  if (held.length === RIGHT_KEYS.length) return { text: 'Everything', title: null };
  if (held.length === 0) return { text: 'View only', title: null };
  const missing = RIGHT_KEYS.filter((r) => !held.includes(r)).map((r) => RIGHT_LABELS[r]);
  return {
    text: `${held.length} of ${RIGHT_KEYS.length} ${RIGHT_KEYS.length === 1 ? 'right' : 'rights'}`,
    title: `${held.map((r) => RIGHT_LABELS[r]).join(', ')}. Not ${missing.join(', ')}.`,
  };
}

/** The Status column: when a person joined; an invite's days left, or the day it expired (the one amber thing). */
export function statusOf(row, now = Date.now()) {
  if (row?.kind === 'person') return { text: `Joined ${longDate(row.since)}`, warn: false };
  if (row?.status === 'expired') return { text: `Expired ${longDate(row.expires_at)}`, warn: true };
  // Rounded UP: an invite with ten hours left has a day left (team-logic.js inviteStatusLabel).
  const left = Math.max(1, Math.ceil((Date.parse(row?.expires_at) - now) / DAY_MS));
  return { text: `Invited · ${left} ${left === 1 ? 'day' : 'days'} left`, warn: false };
}

/** People in server order, then invites — each tagged with its kind and a stable key. */
export function teamRows(team) {
  return [
    ...(team?.members ?? []).map((m) => ({ ...m, kind: 'person', key: `p:${m.user_id}` })),
    ...(team?.invites ?? []).map((i) => ({ ...i, kind: 'invite', key: `i:${i.id}` })),
  ];
}

/** "2 people, and 1 invite that has expired." The expired part is separate so the page can make it a filter. */
export function countLine(team) {
  const people = (team?.members ?? []).length;
  const invites = team?.invites ?? [];
  const nExpired = invites.filter((i) => i.status === 'expired').length;
  const nOpen = invites.length - nExpired;
  const lead = plural(people, 'person', 'people');
  const expired = nExpired ? `${full(nExpired)} ${nExpired === 1 ? 'invite that has' : 'invites that have'} expired` : null;
  const open = nOpen ? `${plural(nOpen, 'open invite', 'open invites')}` : null;
  const tail = [expired, open].filter(Boolean);
  return { lead, expired, open, text: `${lead}${tail.length ? `, and ${tail.join(' and ')}` : ''}.` };
}

export function tabCounts(rows) {
  const people = rows.filter((r) => r.kind === 'person').length;
  return { all: rows.length, people, invites: rows.length - people };
}

/** `filter` is all | people | invites; `query` is any piece of an address, case ignored. */
export function filterTeam(rows, filter, query) {
  const kind = filter === 'people' ? 'person' : filter === 'invites' ? 'invite' : null;
  const q = String(query ?? '').trim().toLowerCase();
  return rows.filter((r) => (!kind || r.kind === kind) && (!q || String(r.email ?? '').toLowerCase().includes(q)));
}

/** Nobody changes the Owner's seat or their own; an Admin changes Members only (Q11). */
export function mayChangeSeat(you, seat) {
  return (
    canManageTeam(you) &&
    seat?.role !== 'owner' &&
    seat?.user_id !== you?.user_id &&
    (you?.role === 'owner' || seat?.role === 'member')
  );
}

export function mayChangeInvite(you, invite) {
  return canManageTeam(you) && (you?.role === 'owner' || invite?.role === 'member');
}

export const removeSentence = (email, site) => `${email} loses access to ${site} straight away.`;

const RECORDED = {
  replay: { last: 'replayLast', week: 'replayWeek', head: 'Last recording', unit: ['visit recorded', 'visits recorded'] },
  heatmap: { last: 'heatmapLast', week: 'heatmapWeek', head: 'Last click recorded', unit: ['click', 'clicks'] },
};

/**
 * A switch's value and, beside it, whether anything is actually being recorded
 * (owner, 2026-10-05): the day of the newest recording or click and how many in
 * the last 7 days, from /flags. A server that does not send those yet gets no
 * line at all — never "nothing recorded", which would be a claim it did not make.
 */
export function recordingLine(flags, kind) {
  const value = flags?.[kind] === true ? 'On' : 'Off';
  const r = RECORDED[kind];
  if (!r || !flags || !(r.last in flags)) return { value, line: null, needsTag: false };
  const last = flags[r.last];
  if (!last) {
    return value === 'On'
      // E2: replay is switched on from here, with the tag a site already has;
      // only the heatmap still needs the tag to allow it.
      ? { value, line: 'Nothing has been recorded yet.', needsTag: kind !== 'replay' }
      : { value, line: null, needsTag: false };
  }
  // CVL-397: a week the server cannot count right now (the heatmap's rollup rebuilding) is null: no count, never "none".
  if (flags[r.week] == null) return { value, line: `${r.head} ${longDate(last)}.`, needsTag: false };
  const n = Number(flags[r.week]) || 0;
  const week = n > 0 ? plural(n, r.unit[0], r.unit[1]) : 'none';
  return { value, line: `${r.head} ${longDate(last)} · ${week} in the last 7 days.`, needsTag: false };
}
