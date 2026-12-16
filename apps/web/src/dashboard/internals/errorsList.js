// The Errors list, redesigned (app audit 2026-09-30, 03-fix/errors/brief.json; spec
// docs/design/errors-room-2026-09-25.md §9.1, §9.3, §9.5, §10, §11). What the list decides and says,
// as pure functions, so apps/web/tests/errors-list-redesign.test.ts pins it without a DOM. The room's
// shared words stay in errorsCopy.js; these are the list's own.
//
// NO NUMBER IS MADE HERE. Every figure is the `/errors` payload's (apps/web/errors-sql.mjs) — `stayed`,
// `groupCounts`, each issue's `stayedPeople`, `part` and `pos` — and these functions only choose the
// words and the order around it. A payload from before the redesign still draws: a row with no `part`
// sits by its `engaged`, a lane with no `groupCounts` reads its `statusCounts`, a headline with no split
// keeps the old wording.

import { STATUSES, full, rolloutNote, shownStatus } from './errorsCopy';
import { span } from './homeFormat';

// ------------------------------------------------------------------------------- dates and the window ---

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/* [removed when published: a note that named a real site or a private business detail] */
export function zoneWord(timezone) {
  const tz = String(timezone || 'UTC');
  if (tz === 'UTC' || tz === 'Etc/UTC') return 'UTC';
  return `${tz.split('/').pop().replace(/_/g, ' ')} time`;
}

/** "2026-10-04" → "Oct 4" — with the year only when it is not `refYear`, the year the page is about. */
export function shortDay(iso, refYear) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso ?? ''));
  if (!m) return String(iso ?? '');
  const day = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
  return refYear && Number(m[1]) !== Number(refYear) ? `${day}, ${m[1]}` : day;
}

const yearOf = (iso) => Number(String(iso ?? '').slice(0, 4)) || null;

/** The window's days: "Aug 8 – Oct 4", one day alone, and the years only where they differ. */
export function spanWords(window) {
  const { from, to } = window ?? {};
  if (!from) return null;
  if (!to || to === from) return shortDay(from, yearOf(from));
  // Across a new year both days carry theirs (-1 is no year at all, so shortDay always adds it).
  const ref = yearOf(from) === yearOf(to) ? yearOf(to) : -1;
  return `${shortDay(from, ref)} – ${shortDay(to, ref)}`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long ago, in whole units: "28 min ago", "5 hours ago", "1 day ago". */
export function ageWords(iso, nowMs) {
  const d = nowMs - Date.parse(iso);
  if (!Number.isFinite(d)) return '';
  if (d < HOUR) return `${Math.max(1, Math.floor(d / MINUTE))} min ago`;
  if (d < DAY) return `${Math.floor(d / HOUR)} ${Math.floor(d / HOUR) === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.floor(d / DAY);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

export const KINDS_WATCHED = "code that threw, files that didn't load and requests that failed on pages carrying your tag.";
const visitsWord = (n) => (n === 1 ? '1 visit' : `${full(n)} visits`);

/**
 * A2: the payload's own dates, timezone and visits — so the caption and the counts below it agree. CVL-486: a big
 * site's counts are stored every few minutes (`snapshotAt`, the payload's); the caption says how old, once.
 */
export function windowCaption(window, snapshotAt, nowMs = Date.now()) {
  const span = spanWords(window) ?? 'Since your tag first sent anything';
  const visits = Number.isInteger(window?.visits) ? ` · ${visitsWord(window.visits)}` : '';
  const age = snapshotAt ? ageWords(snapshotAt, nowMs) : '';
  return `${span}, ${zoneWord(window?.timezone)}${visits}${age ? ` · updated ${age}` : ''} · ${KINDS_WATCHED}`;
}

// --------------------------------------------------------------------------------------- the headline ---

const STAYED = 'people who spent time on your site';
export const MEASURED = 'measured';
export const MEASURED_TITLE = 'Counted from what your tag recorded. Not estimated.';

/**
 * A3 and A4. `stayed` is the payload's Your-code issues that reached a visit with time on the page; `fold`
 * the rest of the lane. `stayed` null is a payload from before that split: the old count and words.
 */
export function headlineLines({ yours, stayed, fold }) {
  if (stayed == null) {
    if (yours === 1) return { lead: '1 problem in your own code in this period.', also: null };
    if (yours > 1) return { lead: `${full(yours)} problems in your own code in this period.`, also: null };
    return { lead: 'No problems we could place in your own code in this period.', also: null };
  }
  let lead;
  if (stayed === 1) lead = `1 problem in your own code reached ${STAYED}.`;
  else if (stayed > 1) lead = `${full(stayed)} problems in your own code reached ${STAYED}.`;
  else if (fold > 0) lead = `Nothing in your own code reached ${STAYED}.`;
  else lead = 'No problems we could place in your own code in this period.';
  const also = fold > 0
    ? `Another ${full(fold)} in your own code ${fold === 1 ? 'was' : 'were'} seen only in visits where no time on the page was ` +
      "recorded. We can't tell whether those were people, so they are not counted here; they are at the end of Yours to fix."
    : null;
  return { lead, also };
}

// ----------------------------------------------------------------------------------- lanes and groups ---

export const ORDER_CAPTION = `Grouped by status. Inside each group, the errors that reached the most ${STAYED} come first.`;
/** The statuses a sidebar badge counts (Q9), and the words their headings end with in Your code. */
export const BADGE_STATUSES = new Set(['new', 'escalating', 'regressed']);
export const BADGE_SUFFIX = ' · counted on your sidebar badge';

/** Which part of its lane a row sits in: `main`, or the `fold` when no visit with time on the page reached it. */
export function partOf(issue) {
  if (issue?.part === 'main' || issue?.part === 'fold') return issue.part;
  return issue?.lane !== 'cantSee' && issue?.engaged === 0 ? 'fold' : 'main';
}
/** The key `/errors-rows` pages a group by. */
export const groupKey = (part, status) => `${part}:${status}`;

/**
 * One part of one lane, grouped by status in the lifecycle's order (§7.1), each group's rows in the
 * payload's order (`pos`). `counts` is the lane's `groupCounts` entry; without it, the main part reads the
 * lane's `statusCounts` and the fold counts its rows. A status with nothing in it is not drawn.
 */
export function laneGroups(issues, lane, part, counts, statusCounts) {
  const mine = issues.filter((it) => it.lane === lane && partOf(it) === part);
  const legacy = counts == null;
  return STATUSES.map((s) => {
    const rows = mine.filter((it) => shownStatus(it) === s.key)
      .sort((a, b) => (a.pos ?? Infinity) - (b.pos ?? Infinity));
    let n = counts?.[part]?.[s.key];
    if (legacy && part === 'main' && Number.isInteger(statusCounts?.[s.key])) n = statusCounts[s.key];
    if (!Number.isInteger(n)) n = rows.length;
    return { ...s, issues: rows, n };
  }).filter((g) => g.n > 0 || g.issues.length > 0);
}

/** The line that closes a lane's main part. */
export const foldLine = (n) =>
  `${full(n)} more ${n === 1 ? 'was' : 'were'} seen only in visits where no time on the page was recorded.`;
export const SHOW_FOLD = 'Show them';
export const HIDE_FOLD = 'Hide them';

const LANE_WHY = {
  appMaker:
    "Code from an app you added, or from the platform your site runs on. Your own code can't change it: " +
    'copy a message and send it to whoever makes it. It never notifies you.',
};
/** A collapsed lane's one sentence, and how many of it reached people who stayed (unsaid when unknown). */
export function laneCaption(lane, stayed) {
  if (!Number.isInteger(stayed)) return LANE_WHY[lane];
  return `${LANE_WHY[lane]} ${stayed > 0 ? `${full(stayed)} reached ${STAYED}.` : `None reached ${STAYED}.`}`;
}
export const showAll = (n) => `Show all ${full(n)}`;
export const SHOW_LESS = 'Show less';
export const showingOf = (shown, n) => `Showing ${full(shown)} of ${full(n)}`;
export const showMore = (n) => `Show ${full(n)} more`;
export const MORE_FAILED = "We couldn't load more just now.";

// -------------------------------------------------------------------------------------------- one row ---

/** A row's meta caption, part by part: people, who stayed, and the last day it was seen. */
/** Why a row says "N on a buying page" (CVL-388 S20-2). */
export const MONEY_TITLE =
  'Visits in which it happened on a page where people buy or get in touch: a product, cart, checkout, contact, booking or sign-up page.';

export function rowMeta(issue, refYear) {
  const parts = [];
  if (Number.isInteger(issue?.people)) parts.push({ text: issue.people === 1 ? '1 person' : `${full(issue.people)} people` });
  // CVL-388 S20-2 (money pages first): the visits it hit on a page where people buy or get in touch.
  if (Number.isInteger(issue?.moneyVisits) && issue.moneyVisits > 0) {
    parts.push({ text: `${full(issue.moneyVisits)} on a buying page`, title: MONEY_TITLE });
  }
  if (Number.isInteger(issue?.stayedPeople)) {
    const n = issue.stayedPeople;
    parts.push(partOf(issue) === 'fold' || n === 0
      ? { text: 'none stayed' }
      : { text: `${full(n)} stayed`, title: `${full(n)} of them spent time on your site` });
  } else if (partOf(issue) === 'fold') {
    // A payload with no stayed count still knows no visit with time on the page reached this one.
    parts.push({ text: 'none stayed' });
  }
  if (issue?.lastSeen) parts.push({ text: `last seen ${shortDay(issue.lastSeen, refYear)}` });
  return parts;
}

/** Line 3 of a failed request on the owner's own server (a 5xx is always theirs, Q14). */
export const serverRowLine = (issue) =>
  issue?.kind === 'request' && issue?.owner === 'yours' && /^5\d\d\b/.test(String(issue?.title ?? ''))
    ? 'Your own server answered with an error.'
    : null;

/**
 * CVL-516 Fix 4 (owner wording, 3 Nov): the app whose script didn't load, named from the script's host. The first
 * entry that matches wins: a host is exact, or `.example.com` for that domain and its subdomains (as
 * packages/db/src/error-platform-signatures-2026-09-29.ts); a path is found anywhere in the path. A `null` name is an
 * app on a shared host (a WordPress plugin, a Shopify app extension): the host is the site's or the platform's, so
 * the row says nothing rather than tell the wrong one.
 * ponytail: a host an owner taught as an app's on their own domain shows that bare host; name it here if one does.
 */
const APP_HOSTS = [
  { path: '/wp-content/plugins/', name: null },
  { host: 'cdn.shopify.com', path: '/extensions/', name: null },
  { path: '/cdn/shopifycloud/', name: 'Shopify' },
  { path: '/cdn/wpm/', name: 'Shopify' },
  { path: '/web-pixels@', name: 'Shopify' },
  { path: '/checkouts/', name: 'Shopify' },
  { host: 'cdn.shopify.com', name: 'Shopify' },
  { host: '.shopifysvc.com', name: 'Shopify' },
  { path: '/wp-includes/', name: 'WordPress' },
  { host: 'static.parastorage.com', name: 'Wix' },
  { host: '.wixstatic.com', name: 'Wix' },
  { host: 'static1.squarespace.com', name: 'Squarespace' },
  { host: '.website-files.com', name: 'Webflow' },
  { host: '.framerusercontent.com', name: 'Framer' },
  { host: '.googletagmanager.com', name: 'Google Tag Manager' },
  { host: '.google-analytics.com', name: 'Google Analytics' },
  { host: '.googleadservices.com', name: 'Google Ads' },
  { host: 'www.google.com', path: '/pagead/', name: 'Google Ads' },
  { host: '.googlesyndication.com', name: 'Google AdSense' },
  { host: '.doubleclick.net', name: 'Google' },
  { host: 'connect.facebook.net', name: 'Meta' },
  { host: 'analytics.tiktok.com', name: 'TikTok' },
  { host: '.clarity.ms', name: 'Microsoft Clarity' },
  { host: 'bat.bing.com', name: 'Microsoft Advertising' },
  { host: 's.pinimg.com', name: 'Pinterest' },
  { host: 'sc-static.net', name: 'Snapchat' },
  { host: '.klaviyo.com', name: 'Klaviyo' },
  { host: '.hotjar.com', name: 'Hotjar' },
  { host: '.intercom.io', name: 'Intercom' },
  { host: '.intercomcdn.com', name: 'Intercom' },
  { host: '.tidio.co', name: 'Tidio' },
  { host: '.judge.me', name: 'Judge.me' },
  { host: '.posthog.com', name: 'PostHog' },
  { host: '.sentry-cdn.com', name: 'Sentry' },
  { host: '.refgrowcdn.com', name: 'Refgrow' },
];
const hostMatches = (pattern, host) => (pattern.startsWith('.') ? host === pattern.slice(1) || host.endsWith(pattern) : host === pattern);
/** A script by its address: a .js/.mjs/.cjs file, gtag's `/gtag/js`, or Clarity's `/tag/<id>` loader. */
const isScript = (host, path) => /(?:\.[mc]?js|\/js)$/i.test(path) || (hostMatches('.clarity.ms', host) && path.startsWith('/tag/'));

/** Line 3 of a "Tell the app maker" row whose script didn't load: the app, named from the script's host. */
export function appRowLine(issue) {
  if (issue?.kind !== 'resource' || (issue.owner !== 'apps' && issue.owner !== 'platform')) return null;
  let url;
  try { url = new URL(String(issue.title ?? '')); } catch { return null; }
  const host = url.hostname.toLowerCase();
  if (!host || !isScript(host, url.pathname)) return null;
  const known = APP_HOSTS.find((e) => (!e.host || hostMatches(e.host, host)) && (!e.path || url.pathname.includes(e.path)));
  const app = known ? known.name : host;
  return app ? `${app}'s script didn't load — tell ${app}` : null;
}

export const ESTIMATE_TIP = 'This is our estimate, because no rule could place it. You can move it.';

// ------------------------------------------------------------------------------------- copy write-up ---

export const COPY_WRITE_UP = 'Copy for your developer';
export const COPYING = 'Copying…';
export const COPIED_SHORT = 'Copied';
export const copyLabel = (title) => `Copy for your developer: ${title}`;
export const COPIED_TOAST = 'Copied. Paste it into your site builder, or send it to whoever fixes your site.';
export const COPY_BLOCKED = "Your browser didn't let us copy. Open the error to copy it from there.";
export const COPY_UNREAD = "We couldn't fetch the write-up just now. Open the error to copy it from there.";
export const OPEN_THE_ERROR = 'Open the error';

/**
 * Which rendering a row's "Copy write-up" copies, from GET /connect/errors/issue's doors (§10, §11):
 * the short write-up for an AI when the error is the owner's to fix; the message for whoever can fix it
 * when copying is the only door (an app's, the platform's, an unplaced one, or a 5xx). None when the
 * error has no copy door (set aside).
 */
export function copyRenderingKey(detail) {
  const doors = detail?.doors ?? [];
  const copy = doors.find((d) => d.door === 'copy');
  if (!copy || !copy.renderings?.length) return null;
  const only = doors.length === 1;
  return only && copy.renderings.includes('appMaker') ? 'appMaker' : copy.renderings[0];
}

/**
 * Puts text on the clipboard while the press still counts as the person's. The text arrives later (a
 * fetch), so where the browser takes a promise inside a ClipboardItem it is handed one — Safari drops the
 * press otherwise; elsewhere, and if that is refused, it is written as plain text once it has arrived.
 * @param {Promise<string>} textPromise
 * @param {{ clipboard?: { write?: (items: any[]) => Promise<void>, writeText?: (text: string) => Promise<void> } }} [nav]
 * @param {any} [Item] the ClipboardItem constructor, when the browser has one
 */
export async function writeClipboard(textPromise, nav = globalThis.navigator, Item = globalThis.ClipboardItem) {
  if (Item && nav?.clipboard?.write) {
    try {
      await nav.clipboard.write([new Item({ 'text/plain': textPromise.then((t) => new Blob([t], { type: 'text/plain' })) })]);
      return;
    } catch {
      // A browser that refuses a promised item still takes plain text.
    }
  }
  await nav.clipboard.writeText(await textPromise);
}

// --------------------------------------------------------------------------- the tabs and the rollout ---

export const TAB_ERRORS = 'Errors';
export const TAB_SET_ASIDE = 'Not a problem';
export const SEE_WHAT_CHANGED = 'See what changed';
export const TODAYS_NUMBERS = "The tabs and lists show today's numbers.";

/** The day of the re-sort, for the one line beside the tabs — only while there is a note to show (Q11). */
export function rolloutDay(rollout, timezone) {
  if (!rolloutNote(rollout, timezone)) return null;
  const at = new Date(rollout.ranAt);
  try {
    const parts = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: timezone || 'UTC' }).formatToParts(at);
    return `${parts.find((p) => p.type === 'month').value} ${parts.find((p) => p.type === 'day').value}`;
  } catch {
    return shortDay(at.toISOString().slice(0, 10), null);
  }
}
export const rolloutLine = (day) => `We re-sorted every error on ${day}.`;

// ---------------------------------------------------------------------- the badge, loading and failing ---

// The sidebar badge's `badgeText` lives in errorsBadge.js, so the sidebar loads it alone.
export { badgeText } from './errorsBadge';

export const LOADING_LABEL = 'Loading your errors';
/* [removed when published: a note that named a real site or a private business detail] */
export const errorsTooSlowLine = (from, to) =>
  `This site had too many errors in ${span(from, to)} to sort them quickly. Nothing is lost: try again in a minute, or pick a shorter range.`;
/** A failed /errors read, by cause: signed out, not this account's site, or anything else. */
export function listFailure(status) {
  if (status === 401) return { text: "You're signed out. Sign in again to see your errors.", signIn: true };
  if (status === 403) return { text: "This account can't see this site's errors. Sign in with one that can.", signIn: true };
  return { text: "We couldn't load your errors just now. Nothing you did caused it.", retry: true };
}
export const SIGN_IN = 'Sign in';
export const TRY_AGAIN = 'Try again';
/** The unknown lane when /connect/team did not answer: say so, and offer to ask again (§4.3). */
export const RIGHTS_UNKNOWN = "We couldn't check whether you can answer this.";
