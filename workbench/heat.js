// CVL-1001: what people did ON a page, for the live source. Clicked elements, scroll reach, rage and dead clicks,
// outbound destinations, and which visits have a recording. One SELECT per answer, through the reader's 0607 views
// (operator.heat_hour, heat_rollup, outbound_hour, click_targets, page_scroll, recordings): never raw click points,
// never a whole link, never anything a visitor typed.
//
// Busy pages: counts come from the stored hourly roll-ups (heat_hour, heat_rollup, outbound_hour), so 28 days of the
// busiest page read as fast as one day. Two answers have no roll-up and read raw events, bounded: an element's NAME from
// its clicks in the last LABEL_DAYS days of the range, and scroll reach over at most SCROLL_MAX_DAYS days, fewer on a page
// too busy to read that many within SCROLL_BUDGET_MS.
// Days are whole UTC days here, on every site (the Users answer may count a site's own days: days.js). The click roll-ups start on 13 Oct 2026; `since` says so.
import { maskPath } from './format.js';
import { DAY } from './data.js';
import { isUuid, lit, ts } from './db.js';
import { REAL } from './live.js';
import { rangeDays } from './state.js';

const HOUR = 36e5;
export const LABEL_DAYS = 2;
export const SCROLL_MAX_DAYS = 14;
/** CVL-1026: about how long a scroll answer may take, both of its reads together. The database's own stop is 60 seconds. */
export const SCROLL_BUDGET_MS = 20000;
/**
 * CVL-1026: what one day of a page is taken to cost when its rows are not in memory, for each visit that opened the page
 * on the newest day. The newest day's own time does not say it: that day is often in memory when older days are not
 * (two timed first reads of one page, 14 days each: the newest day took at most 1.33 s and at most 0.69 s, every day before
 * it about 2.0 to 2.2 s and about 3.4 s. Implied from the wall times: those answers carried only a sum).
 */
export const SCROLL_COLD_MS_PER_VISIT = 1.5; // [removed when published: a note that named a real site or a private business detail]
const SCROLL_WHY = { max: 'scroll has no stored roll-up yet', time: `this page is busy, and more days would take longer than about ${SCROLL_BUDGET_MS / 1000} seconds`,
  stopped: 'the longer read took more time than the database allows' };
/** CVL-1024: how many of the newest recordings the recorded-people read looks at, and how many people it lists. */
export const RECORDED_LOOK = 2000; // ponytail: a fixed bound, forty recordings for each person listed
const RECORDED_PEOPLE = 50;
/** How many recent recordings of a page the click map may rebuild it from (the product's room tries five). */
export const MAP_SNAPSHOTS = 5;
export const PLAYER = 'https://convertlyft.example/app/#/replays';
/** The product's distinct-count sketch size (apps/web/rollup-core-sql.mjs SKETCH_K). */
const SKETCH_K = 4096;
const KINDS = ['click', 'rage', 'dead'];
export { maskPath };
export const DEAD_CAVEAT = 'Dead clicks run high: a press that clears a field or starts a download is counted as a click nothing answered.';

// CVL-994 A2: page paths are masked (format.js maskPath) and the pages they made are grouped here, so the screen,
// the terminal, MCP and a report all get the same list.
/** Rows by masked path, the `sums` keys added up, busiest first by `by`; a row standing for several pages says how many. */
export function foldPaths(rows, sums, by) {
  const out = new Map();
  for (const r of rows ?? []) {
    const path = maskPath(r.path), was = out.get(path);
    if (!was) { out.set(path, { ...r, path, ...(path !== r.path ? { grouped: 1 } : {}) }); continue; }
    for (const k of sums) was[k] = (was[k] ?? 0) + (r[k] ?? 0);
    was.grouped = (was.grouped ?? 1) + 1;
  }
  return [...out.values()].sort((a, b) => by(b) - by(a) || a.path.localeCompare(b.path));
}

/** The link that opens one visit's recording in the app's own player. The owner signs in there; nothing is read here. */
export const playerLink = (ws, session) => `${PLAYER}?session=${encodeURIComponent(session)}&ws=${encodeURIComponent(ws)}`;
/** The workbench's own player (play.html, rec.mjs): a path on this workbench, used when it holds a storage key. */
export const ownPlayerLink = (ws, session) => `/play.html?ws=${encodeURIComponent(ws)}&session=${encodeURIComponent(session)}`;

/** The sketch count the product uses: exact below SKETCH_K distinct visits, a KMV estimate once a sketch was cut. */
const sketch = (h, cut) => `(case when coalesce(bool_or(${cut}), false)
    then coalesce(round(${SKETCH_K - 1}::numeric * 18446744073709551616 / (((array_agg(distinct ${h} order by ${h}) filter (where ${h} is not null))[${SKETCH_K}])::numeric
      + 9223372036854775808))::bigint, count(distinct ${h})) else count(distinct ${h}) end)`;
/** Phones are phones and tablets, as the product's click map counts them; null = every device. */
const devIs = (col, d) => (d === 'mobile' ? `${col} in ('mobile', 'tablet')` : d === 'desktop' ? `${col} = 'desktop'` : 'true');
const devOk = (d) => d == null || d === 'desktop' || d === 'mobile';
const pathOk = (p) => typeof p === 'string' && p.startsWith('/') && p.length <= 300 && !/[\u0000-\u001f]/.test(p);
const oops = (code, message) => Object.assign(new Error(message), { code });

/** A CSS-like selector for one element, from the typed markup the view keeps: a#cta.btn.btn-lg */
export const selectorOf = (e) => (e.tag ? `${e.tag}${e.id ? `#${e.id}` : ''}${e.classes ? `.${e.classes.split(' ').join('.')}` : ''}` : null);

export function createHeat(db, window, windowFor = null, { ownPlayer = false } = {}) { // windowFor: the live source's (live.js), so the site's own days; ownPlayer: recordings open here (rec.mjs)
  const linkFor = ownPlayer ? ownPlayerLink : playerLink;
  const need = (view) => {
    if (!db) throw oops(503, 'This machine has no database credential, so only sample data is available.');
    if (view.src !== 'live' || !isUuid(view.ws)) throw oops(409, 'Page behaviour reads live data: pick a live site first (wb source live, wb site <name>).');
  };
  // Before 0607 is applied the views are missing (or the reader holds no grant on them): say so in words.
  const read = async (sql, signal) => {
    try {
      return await db.query(sql, signal);
    } catch (e) {
      if (/does not exist|permission denied/i.test(e.message)) throw oops(503, 'The database grant for clicks, scroll and recordings (migration 0607) is not on production yet, so this cannot be read.');
      // CVL-1007: a read the database stopped for time arrives from db.js in words; a page read can also be cut to one device.
      if (e.code === 504) throw oops(504, `${e.message.slice(0, -1)} or one device (--device=desktop).`);
      throw e;
    }
  };
  // CVL-994 (Orch, 1 Dec): the page reads cover the question's own days, as the roll-up does (live.windowFor): a
  // switched-on site's midnights in its zone, any other site's whole UTC days. The hourly roll-ups can begin a day only
  // on a whole UTC hour, so a site whose midnight is not one (UTC+5:30) is read by whole UTC days, and the answer says so.
  // ponytail: scroll counts back whole 24-hour days from the end; a day with a clock change is an hour off there.
  const bounds = async (view, signal = null) => {
    const utc = window(view.range, view.to), w = windowFor ? await windowFor(view, signal) : utc;
    if (!w.zone) return { from: utc.from, to: utc.to, zone: 'UTC', zone_note: null };
    if (w.from % HOUR || w.to % HOUR) return { from: utc.from, to: utc.to, zone: 'UTC', zone_note: `The site's days (${w.zone}) do not begin on a whole hour of UTC, so these are whole UTC days.` };
    return { from: w.from, to: w.to, zone: w.zone, zone_note: null };
  };
  const hours = (from, to, col = 'hour') => `${col} >= (${ts(from)} at time zone 'UTC') and ${col} < (${ts(to)} at time zone 'UTC')`;

  /** The pages with the most clicks in the range, for the page picker. */
  async function pages(view, signal) {
    need(view);
    const { from, to, zone, zone_note } = await bounds(view, signal);
    const r = await read(`select coalesce(json_agg(x order by x.clicks desc, x.path), '[]'::json) pages from (
      select k1 path, sum(n)::int clicks from operator.heat_rollup
       where workspace_id = ${lit(view.ws)} and grain = 'heat_sessions' and k3 = 'click' and ${hours(from, to)}
       group by k1 order by sum(n) desc, k1 limit 60) x`, signal);
    return { from, to, zone, zone_note, ms: r.ms, pages: foldPaths(r.rows[0].pages, ['clicks'], (x) => x.clicks) };
  }

  /** One page: its elements by clicks (with rage and dead), each with its name, selector and visits; the page's totals. */
  async function clicks(view, { path, device = null }, signal) {
    need(view);
    if (!pathOk(path)) throw oops(422, 'A page is a path that starts with /, e.g. /premium.');
    if (!devOk(device)) throw oops(422, 'Device is desktop or mobile (phones and tablets), or leave it out for both.');
    const { from, to, zone, zone_note } = await bounds(view, signal);
    const W = lit(view.ws), P = lit(path), labelFrom = Math.max(from, to - LABEL_DAYS * DAY);
    const r = await read(`with c as (
        select el, kind, sum(n)::int n from operator.heat_hour
         where workspace_id = ${W} and path = ${P} and kind in ('click', 'rage', 'dead') and ${devIs('device', device)} and ${hours(from, to)}
         group by el, kind),
      top as (
        select el, coalesce(sum(n) filter (where kind = 'click'), 0)::int clicks, coalesce(sum(n) filter (where kind = 'rage'), 0)::int rage,
               coalesce(sum(n) filter (where kind = 'dead'), 0)::int dead
          from c group by el order by 2 desc, 3 desc, el limit 50),
      vis as (
        select r.k3 el, ${sketch('h', 'r.ids_cut')}::int visits, coalesce(bool_or(r.ids_cut), false) est
          from operator.heat_rollup r left join lateral unnest(r.ids) h on true
         where r.workspace_id = ${W} and r.grain = 'heat_el_sessions' and r.k1 = ${P} and ${devIs('r.k2', device)} and ${hours(from, to, 'r.hour')}
           and r.k3 in (select el from top)
         group by r.k3),
      nm as (
        select el, mode() within group (order by el_name) nm, mode() within group (order by el_tag) tag, mode() within group (order by el_id) id,
               mode() within group (order by el_classes) classes, mode() within group (order by href_host) host
          from operator.click_targets
         where workspace_id = ${W} and path = ${P} and received_at >= ${ts(labelFrom)} and received_at < ${ts(to)}
           and el in (select el from top) and ${devIs('device_type', device)}
         group by el)
      select json_build_object(
        'elements', (select coalesce(json_agg(json_build_object('el', t.el, 'clicks', t.clicks, 'rage', t.rage, 'dead', t.dead, 'visits', v.visits,
            'estimated', coalesce(v.est, false), 'name', nm.nm, 'tag', nm.tag, 'id', nm.id, 'classes', nm.classes, 'host', nm.host)
            order by t.clicks desc, t.rage desc, t.el), '[]'::json) from top t left join vis v using (el) left join nm using (el)),
        'page_visits', (select ${sketch('h', 'r.ids_cut')}::int from operator.heat_rollup r left join lateral unnest(r.ids) h on true
           where r.workspace_id = ${W} and r.grain = 'heat_sessions' and r.k1 = ${P} and r.k3 = 'click' and ${devIs('r.k2', device)} and ${hours(from, to, 'r.hour')}),
        'since', (select to_char(min(hour), 'YYYY-MM-DD') from operator.heat_hour where workspace_id = ${W} and path = ${P})) heat`, signal);
    const h = r.rows[0].heat;
    const elements = h.elements.map((e) => ({ ...e, selector: selectorOf(e) }));
    return { path, device, from, to, zone, zone_note, ms: r.ms, label_days: LABEL_DAYS, since: h.since, page_visits: h.page_visits, elements, caveat: DEAD_CAVEAT };
  }

  /** Where outbound clicks went: the destination host (or mailto/tel), never the link itself. */
  async function outbound(view, { path = null } = {}, signal) {
    need(view);
    if (path != null && !pathOk(path)) throw oops(422, 'A page is a path that starts with /.');
    const { from, to, zone, zone_note } = await bounds(view, signal);
    const r = await read(`select coalesce(json_agg(x order by x.clicks desc, x.host), '[]'::json) hosts from (
      select coalesce(host, '(not a web link)') host, sum(n)::int clicks, count(distinct path)::int pages from operator.outbound_hour
       where workspace_id = ${lit(view.ws)} and ${hours(from, to)} ${path ? `and path = ${lit(path)}` : ''}
       group by 1 order by 2 desc, 1 limit 100) x`, signal);
    return { path, from, to, zone, zone_note, ms: r.ms, hosts: r.rows[0].hosts };
  }

  /** How far a page was scrolled, per visit that opened it: the product's reach (deepest pageleave or milestone). */
  async function scroll(view, { path, device = null }, signal) {
    need(view);
    if (!pathOk(path)) throw oops(422, 'A page is a path that starts with /, e.g. /premium.');
    if (!devOk(device)) throw oops(422, 'Device is desktop or mobile, or leave it out for both.');
    // CVL-1026: the newest whole day first. Its visits say what a day costs (SCROLL_COLD_MS_PER_VISIT each; what the day
    // itself took, if that was more), and so how many whole days fit the budget. Those are read in one second statement
    // (the newest day again, so that a visit is counted once). Two reads at most; a read the database stopped is not run
    // again, and the newest day's answer stands. The visit count does not depend on what is in memory, so a page usually
    // reads the same days first time and again. When the newest day itself took longer than its visits say, that time
    // counts, and a repeat can read more days.
    const { to, zone, zone_note } = await bounds(view, signal), asked = rangeDays(view.range), most = Math.min(asked, SCROLL_MAX_DAYS);
    const reach = (n) => read(`with v as (
        select session_id, bool_or(event_key = 'pageview') opened, max(depth) depth from operator.page_scroll
         where workspace_id = ${lit(view.ws)} and path = ${lit(path)} and received_at >= ${ts(to - n * DAY)} and received_at < ${ts(to)} and ${devIs('device_type', device)}
         group by session_id)
      select json_build_object('opened', count(*) filter (where opened), 'no_depth', count(*) filter (where opened and depth is null),
        'reached', json_build_array(${[25, 50, 75, 90, 100].map((d) => `json_build_object('depth', ${d}, 'visits', count(*) filter (where opened and depth >= ${d}))`).join(', ')})) reach from v`, signal);
    let days = 1, r = await reach(1), ms = r.ms, why = null, second = null;
    const first = ms, day = Math.max(first, r.rows[0].reach.opened * SCROLL_COLD_MS_PER_VISIT);
    // A page nobody opened, read too quick to time, divides by zero: Infinity, so every day asked for fits.
    const fit = Math.min(most, Math.floor((SCROLL_BUDGET_MS - day) / day));
    if (fit > 1) {
      try {
        r = await reach(fit); days = fit; second = r.ms; ms += second;
      } catch (e) {
        if (e.code !== 504) throw e;
        why = 'stopped';
      }
    }
    why ??= days < most ? 'time' : days < asked ? 'max' : null;
    // firstReadMs and secondReadMs: each read's own time (the second is null when there was none, or the database stopped it).
    return { path, device, from: to - days * DAY, to, zone, zone_note, days, capped: days < asked, note: why && `Read from the last ${days === 1 ? 'day' : `${days} days`} of the range only: ${SCROLL_WHY[why]}.`, ms, firstReadMs: first, secondReadMs: second, ...r.rows[0].reach };
  }

  /** Rage and dead clicks per page, from the stored roll-up. */
  async function friction(view, { device = null } = {}, signal) {
    need(view);
    if (!devOk(device)) throw oops(422, 'Device is desktop or mobile, or leave it out for both.');
    const { from, to, zone, zone_note } = await bounds(view, signal);
    const r = await read(`select coalesce(json_agg(x order by x.rage + x.dead desc, x.path), '[]'::json) pages from (
      select k2 path, coalesce(sum(n) filter (where k1 = 'rageclick'), 0)::int rage, coalesce(sum(n) filter (where k1 in ('dead_click', 'dead_swipe')), 0)::int dead
        from operator.heat_rollup
       where workspace_id = ${lit(view.ws)} and grain = 'friction' and k1 in ('rageclick', 'dead_click', 'dead_swipe') and ${devIs('k3', device)} and ${hours(from, to)}
       group by k2 order by sum(n) desc, k2 limit 60) x`, signal);
    return { device, from, to, zone, zone_note, ms: r.ms, pages: foldPaths(r.rows[0].pages, ['rage', 'dead'], (x) => x.rage + x.dead), caveat: DEAD_CAVEAT };
  }

  /** For these visitors in the dates on screen: how many visits have a recording that plays, and the newest one's link. */
  async function recordedFor(view, visitorIds, signal, win = null) { // win: the days of the question it serves (the site's own days)
    if (!db || view.src !== 'live' || !isUuid(view.ws)) return null;
    const ids = visitorIds.filter(isUuid);
    if (!ids.length) return new Map();
    const { from, to } = win ?? await bounds(view, signal);
    try {
      const r = await db.query(`select s.visitor_id::text v, count(*)::int n, (array_agg(s.session_id order by s.started_at desc))[1] latest
          from sessions s join operator.recordings r on r.workspace_id = s.workspace_id and r.session_id = s.session_id and r.playable
         where s.workspace_id = ${lit(view.ws)} and s.visitor_id in (${ids.map(lit).join(', ')}) and s.started_at >= ${ts(from)} and s.started_at < ${ts(to)}
         group by 1`, signal);
      return new Map(r.rows.map((x) => [x.v, { recorded: x.n, link: linkFor(view.ws, x.latest) }]));
    } catch {
      return null; // 0607 not on production yet: the list shows no recording column rather than failing
    }
  }

  /** For these visits: which have a recording that plays, with its link. */
  async function recordedVisits(view, sessionIds, signal) {
    if (!db || view.src !== 'live' || !isUuid(view.ws)) return null;
    const ids = sessionIds.filter((s) => typeof s === 'string' && s.length <= 100);
    if (!ids.length) return new Map();
    try {
      const r = await db.query(`select session_id from operator.recordings where workspace_id = ${lit(view.ws)} and playable
         and session_id in (${ids.map(lit).join(', ')})`, signal);
      return new Map(r.rows.map((x) => [x.session_id, linkFor(view.ws, x.session_id)]));
    } catch {
      return null;
    }
  }

  /**
   * CVL-1024: the people behind the newest recordings of the dates, read from the recordings themselves and not from the
   * rolled-up users. It takes the newest RECORDED_LOOK recordings that play and began in the dates (replay_recordings, in
   * the order of its index on workspace and start time, idx_replay_recordings_ws_started) and looks each one's visit up
   * by its key (sessions, workspace and visit). Only a real visit that itself began in the dates counts, which is the
   * rule recordedFor counts by; recordedFor then gives each person's count and newest link, exactly as the users list does.
   * Not listed: a visit that began inside the dates whose recording began after their end.
   */
  async function recorded(view, signal) {
    need(view);
    const { from, to, zone, zone_note } = await bounds(view, signal), W = lit(view.ws), dates = (c) => `${c} >= ${ts(from)} and ${c} < ${ts(to)}`;
    const r = await read(`with r as materialized (
        select session_id from operator.recordings
         where workspace_id = ${W} and ${dates('started_at')} and playable
         order by started_at desc limit ${RECORDED_LOOK})
      select json_build_object('looked', (select count(*) from r), 'ids', (select coalesce(json_agg(x.visitor_id order by x.last desc), '[]'::json) from (
        select s.visitor_id, max(s.started_at) last from r
          join sessions s on s.workspace_id = ${W} and s.session_id = r.session_id
         where ${dates('s.started_at')} and ${REAL} and s.visitor_id is not null
         group by s.visitor_id order by 2 desc limit ${RECORDED_PEOPLE}) x)) rec`, signal);
    const { looked, ids } = r.rows[0].rec, rec = await recordedFor(view, ids, signal);
    return { from, to, zone, zone_note, ms: r.ms, looked: Number(looked), cap: RECORDED_LOOK, people: RECORDED_PEOPLE, users: ids.map((id) => ({ id, recorded: rec?.get(id)?.recorded ?? 0, recording: rec?.get(id)?.link ?? null })) };
  }

  /**
   * The click map of one page, as the product's Heatmaps room reads it (apps/web/heat-sql.mjs HEAT_CLICK_SQL): each element's
   * clicks of one kind with where on it they landed (bins of 1/64 of its width and height, from the hourly roll-up), and up to
   * MAP_SNAPSHOTS recent recordings of a real visit that opened the page on this device, for the player to rebuild the page on.
   */
  async function map(view, { path, device = null, kind = 'click' }, signal) {
    need(view);
    if (!pathOk(path)) throw oops(422, 'A page is a path that starts with /, e.g. /premium.');
    if (!devOk(device)) throw oops(422, 'Device is desktop or mobile, or leave it out for both.');
    if (!KINDS.includes(kind)) throw oops(422, 'A map is of clicks, rage clicks or dead clicks.');
    const { from, to, zone, zone_note } = await bounds(view, signal);
    const W = lit(view.ws), P = lit(path);
    const r = await read(`select
      (select coalesce(json_agg(x order by x.clicks desc, x.el), '[]'::json) from (
        select el, sum(n)::int clicks, json_agg(json_build_array(bx, by, n) order by n desc, bx, by) bins from (
          select el, bx, by, sum(n)::int n from operator.heat_hour
           where workspace_id = ${W} and path = ${P} and kind = ${lit(kind)} and ${devIs('device', device)} and ${hours(from, to)}
           group by el, bx, by) b
        group by el order by clicks desc, el limit 200) x) elements,
      (select coalesce(json_agg(json_build_object('session', c.session_id, 'at', c.started_at) order by c.started_at desc), '[]'::json) from (
        select r.session_id, r.started_at from operator.recordings r
          join sessions s on s.workspace_id = r.workspace_id and s.session_id = r.session_id and ${REAL}
         where r.workspace_id = ${W} and r.playable and r.started_at > now() - interval '30 days'
           and exists (select 1 from events_v2 e where e.workspace_id = ${W} and e.session_id = r.session_id and e.event_key = 'pageview'
             and e.path = ${P} and ${devIs('e.device_type', device)} and e.received_at >= r.started_at - interval '1 day')
         order by r.started_at desc limit ${MAP_SNAPSHOTS}) c) snapshots`, signal);
    const { elements, snapshots } = r.rows[0];
    return { ws: view.ws, path, device, kind, from, to, zone, zone_note, ms: r.ms, elements, snapshots, caveat: kind === 'dead' ? DEAD_CAVEAT : null };
  }

  return { pages, clicks, outbound, scroll, friction, recorded, recordedFor, recordedVisits, map };
}
