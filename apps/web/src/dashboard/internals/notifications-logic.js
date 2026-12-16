// #7 — the bell's pure parts (app touch-ups 2026-10-11): the badge, the day groups, each item's one
// action, and the "What to send where" rows. The server owns every item's words (notify-jobs.ts);
// nothing here composes a sentence about a job.

import { SEO_ROOM, TODO_GROUPS, WORK } from '../../../../../packages/db/src/owner-words';

/** "9+" past nine, nothing at zero. */
export function badgeLabel(n) {
  const count = Number(n) || 0;
  if (count <= 0) return '';
  return count > 9 ? '9+' : String(count);
}

export function bellAria(n) {
  const count = Number(n) || 0;
  return `Notifications, ${count > 0 ? count : 'none'} unread`;
}

export const FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'unread', label: 'Unread' },
  { key: 'failed', label: 'Failed' },
];

const sameLocalDay = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Today / Earlier, in the order the server sent them (newest first). Empty groups are left out. */
export function groupByDay(items, now = new Date()) {
  const today = [];
  const earlier = [];
  for (const i of items ?? []) (sameLocalDay(new Date(i.createdAt), now) ? today : earlier).push(i);
  return [{ label: 'Today', items: today }, { label: 'Earlier', items: earlier }].filter((g) => g.items.length > 0);
}

/** "14:50" today, "10 Oct" before. */
export function timeLabel(iso, now = new Date()) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return sameLocalDay(d, now)
    ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** Each room as its menu names it (CVL-630). */
const ROOM = {
  brief: ['Open brief', SEO_ROOM.menuPlans],
  crawl: ['Open Site audit', 'Site audit'],
  rank: [`Open ${SEO_ROOM.menuRankings}`, SEO_ROOM.menuRankings],
  backlinks: [`Open ${SEO_ROOM.researchBacklinks}`, SEO_ROOM.researchBacklinks],
  broken_findings: ['Open What to do', 'What to do'],
  funnel: ['Open the funnel', 'Funnels'],
  limit: ['See plans and usage', 'Billing'],
};

/** The one action an item carries. A job that did not finish is retried where it was started. */
export function actionLabel(item) {
  const [open, room] = ROOM[item?.kind] ?? ['Open', 'the app'];
  return item?.failed ? `Retry in ${room}` : open;
}

/** The rows of "What to send where", in the server's order (packages/db/src/notifications.ts). */
export const PREF_ROWS = [
  { event: 'brief_ready', label: 'Brief ready' },
  { event: 'crawl_done', label: 'Crawl done' },
  { event: 'rank_done', label: 'Rank check done' },
  { event: 'backlinks_done', label: 'Backlinks refreshed' },
  { event: 'broken_findings', label: `New ${WORK.items} in ${TODO_GROUPS.broken}` }, // as notify-jobs.ts titles it
  { event: 'job_failed', label: 'Job failed' },
];

/**
 * Whether a channel can carry anything for this site, read off the Destinations answer the room
 * already has: a place of that kind that is switched on, and (email) sending set up here.
 */
export function channelState(data, channel) {
  const places = (data?.destinations ?? []).filter((d) => d.kind === channel);
  if (channel === 'email' && data?.capability?.email?.available === false) {
    return { ready: false, why: 'Email sending is not set up yet, so nothing can go by email.' };
  }
  if (places.length === 0) {
    return { ready: false, why: channel === 'telegram' ? 'Connect Telegram first →' : 'Add an email place first →' };
  }
  if (!places.some((d) => d.enabled)) {
    return { ready: false, why: `Your ${channel === 'telegram' ? 'Telegram' : 'email'} place is switched off.` };
  }
  return { ready: true, why: null };
}
