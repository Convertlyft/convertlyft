// E7 (SPEED-SCALE-BUILD) — find the right recording: the view, the starter segments,
// the filters and the next-page cursor, as one URL for /replays (apps/web/replay-sql.mjs).
// Pure, so the server's validation and these words are tested together.
import { SHELL, WORK } from '../../../../../packages/db/src/owner-words';

/** The starter segments, in the order the room shows them (same keys as REPLAY_SEGMENTS). */
export const SEGMENTS = [
  { key: 'rage', label: 'Rage clicked' },
  { key: 'mobile', label: SHELL.phones },
  { key: 'abandoned_checkout', label: 'Abandoned checkout' },
  { key: 'error', label: 'Hit an error' },
  { key: 'ads', label: 'From ads' },
  { key: 'new_visitor', label: 'New visitor' },
];

/** The filter fields, with the shape the server accepts (anything else is a 400 there). */
export const FILTERS = [
  { key: 'page', label: 'Page', placeholder: '/checkout', valid: (v) => v.startsWith('/') && v.length <= 300 },
  { key: 'device', label: 'Device', options: ['desktop', 'mobile', 'tablet'] },
  { key: 'country', label: 'Country', placeholder: 'AE', valid: (v) => /^[A-Za-z]{2}$/.test(v), normalise: (v) => v.toUpperCase() },
  { key: 'source', label: 'Source', placeholder: 'google', valid: (v) => v.length <= 100 },
  { key: 'campaign', label: 'Campaign', placeholder: 'spring_sale', valid: (v) => v.length <= 100 },
  { key: 'event', label: 'Event or funnel step', placeholder: 'checkout_started', valid: (v) => /^[\w:.-]{1,60}$/.test(v) },
];

/** A filter value cleaned for the URL, or null when it is empty or not in the server's shape. */
export function cleanFilter(key, raw) {
  const f = FILTERS.find((x) => x.key === key);
  const v = String(raw ?? '').trim();
  if (!f || !v) return null;
  if (f.options) return f.options.includes(v) ? v : null;
  const n = f.normalise ? f.normalise(v) : v;
  return f.valid(n) ? n : null;
}

/**
 * The /replays URL for a view, a segment, the filters and (for a next page) a cursor.
 * @param {{ ws: string, from: string, to: string, view?: string, segment?: string | null,
 *   filters?: Record<string, string>, sort?: string | null, cursor?: { at: string, session: string, score?: number | null } | null }} p
 */
export function inboxUrl({ ws, from, to, view = 'unwatched', segment = null, filters = {}, sort = null, cursor = null }) {
  const q = new URLSearchParams({ ws, from, to, view });
  if (sort) q.set('sort', sort);
  if (segment) q.set('segment', segment);
  for (const f of FILTERS) {
    const v = cleanFilter(f.key, filters[f.key]);
    if (v) q.set(f.key, v);
  }
  // E10: the visits behind one Errors issue (not a typed filter; it comes from the report's link).
  if (filters.fingerprint && /^[\w:./-]{1,200}$/.test(filters.fingerprint)) q.set('fingerprint', filters.fingerprint);
  // F6: the visits that clicked one heatmap element (from the Heatmaps list's link).
  if (filters.el && /^[0-9a-z]{0,14}\.[0-9a-z]{0,14}$/.test(filters.el)) q.set('el', filters.el);
  if (cursor?.at && cursor?.session) {
    q.set('before', cursor.at);
    q.set('beforeSession', cursor.session);
    if (cursor.score != null) q.set('beforeScore', String(cursor.score));
  }
  return `/replays?${q.toString()}`;
}

/** The header line over the list: what is shown, in the order the toggle has it (SORTS), and what "not watched" means. */
export function inboxLine({ view, count, more, sort = 'friction' }) {
  const what = view === 'unwatched' ? 'recordings you have not watched' : 'recordings';
  if (count === 0) return view === 'unwatched' ? 'You have watched every recording that matches.' : 'No recordings match.';
  const order = sort === 'newest' ? 'newest first' : 'most stuck spots first';
  return `Showing ${count} ${what}, ${order}${more ? '. More below.' : '.'}`;
}

/** E8: the orders the room offers; most friction first is the default. */
export const SORTS = [
  { key: 'friction', label: 'Most stuck spots' },
  { key: 'newest', label: 'Newest' },
];

/** What the friction order means, said once above the list. */
export const FRICTION_LINE =
  'Sorted by stuck spots: rage clicks, errors, abandoned forms and dead clicks in each visit, against what is usual on this site. Visits not scored yet come last.';

/**
 * E10: what a report's "recorded visits behind this" link opens. A report sends the filter it
 * stands on (the page and the kind of click, an Errors issue, a funnel step's event) and the
 * moment to open each visit at; the list shows every recording, watched or not.
 * @param {Record<string, string>} [params]
 * @returns {{ view: string, segment: string | null, filters: Record<string, string>, at: string | null }}
 */
export function fromRoute(params = {}) {
  /** @type {Record<string, string>} */
  const filters = {};
  if (params.path) filters.page = params.path;
  for (const k of ['event', 'device', 'country', 'fingerprint', 'el']) if (params[k]) filters[k] = params[k];
  const segment = SEGMENTS.some((s) => s.key === params.segment) ? params.segment : null;
  const fromReport = Boolean(segment || Object.keys(filters).length);
  return {
    view: params.view === 'all' || params.view === 'unwatched' ? params.view : fromReport ? 'all' : 'unwatched',
    segment,
    filters,
    at: typeof params.at === 'string' ? params.at : null,
  };
}

/**
 * The report's link: the Replays list filtered to the visits behind it, opening each at the moment.
 * @param {string} ws
 * @param {{ path?: string | null, event?: string | null, fingerprint?: string | null, el?: string | null, segment?: string | null, at?: string | null, window?: { from: string, to: string } | null }} [p]
 */
export function visitsHref(ws, { path = null, event = null, fingerprint = null, el = null, segment = null, at = null, window = null } = {}) {
  const q = new URLSearchParams({ ws, view: 'all' });
  if (path) q.set('path', path);
  if (event) q.set('event', event);
  if (fingerprint) q.set('fingerprint', fingerprint);
  if (el) q.set('el', el);
  if (segment) q.set('segment', segment);
  if (at) q.set('at', at);
  // CVL-388 S16: the days the link's source counted (the Funnels window), so Recordings opens on them.
  if (window?.from && window?.to) {
    q.set('range', 'custom');
    q.set('from', window.from);
    q.set('to', window.to);
  }
  return `#/replays?${q.toString()}`;
}

/** The click a Friction moment names, as the event the tag sends. */
export const AT_EVENT = { rage_click: 'rageclick', dead_click: 'dead_click', error: 'exception' };

/** The words on every report's link. No count is promised that the link does not carry. */
export const VISITS_LABEL = 'Watch the recorded visits behind this';

/** E9: where the room reads "What to watch". */
export const picksUrl = (ws) => `/replay-picks?${new URLSearchParams({ ws })}`;

/** The line under a model's narration: it is written from the counts, and says so. */
export const SUMMARY_NOTE = `${WORK.writtenByAi} from these counts; it adds no numbers of its own.`;

/** E9: the cards to show, or null when there is nothing picked yet. */
export function watchCards(body) {
  const picks = Array.isArray(body?.picks) ? body.picks : [];
  if (!body?.day || picks.length === 0) return null;
  return { day: body.day, picks: picks.map((p) => ({ session: p.session, reason: p.reason, summary: p.summary ?? null })) };
}

/** Owner 2026-10-20: said in the Recordings room when the site reached the daily recording safety net (/replays cappedToday). */
export const recordingNetLine = (capped) => (capped === true
  ? 'This site started 50,000 recordings today, the most one site may start in a day, so new visits are not recorded until midnight UTC. This is a safety limit for unusual traffic, not a plan limit.'
  : null);

/** CVL-921 S12: the share of the site's last visits that have a recording (/recorded-share), or null with nothing to say. */
export function recordedLine(share) {
  const n = share?.visits;
  const r = share?.recorded;
  if (!(n > 0) || typeof r !== 'number') return null;
  if (n === 1) return r ? 'Your last visit has a recording.' : 'Your last visit has no recording.';
  const has = r === 0 ? 'none has' : r === 1 ? '1 has' : `${r.toLocaleString('en-US')} have`;
  return `Of your last ${n.toLocaleString('en-US')} visits, ${has} a recording.`;
}
