// The live source: the same questions, counted by the production database.
//
// The roll-up to users runs INSIDE Postgres, on the visit table (sessions),
// for one site at a time. One SELECT returns the raw counts of a question as
// JSON, so a click costs one read; a field's values are a second, separate
// SELECT, asked only when that field's list is opened. The Answer module
// (answer.js) checks every question against LIVE_FIELDS first, keeps reads for
// a minute and makes the lines, table and sort. No visitor row is stored here.
//
// Revenue and the average order are read from the safe view of the events
// (operator.event_props, 0603 + 0613), as the product counts them. Left out on
// purpose: language. Browser and OS are recorded from 1 Dec 2026 only (CVL-1057).
// Emails and keys are never selected.
import { DAY, HOUR } from './data.js';
import { NO_CURRENCY } from './defs.js';
import { parseSteps } from './funnel.js';
import { isUuid, lit, ts } from './db.js';
import { isToday, rangeDays } from './state.js';
import * as F from './format.js';
import { FAM_COLS, STEP_COL, STEP_KEYS, dayPlus, daysOf, siteBucket, siteRoll, siteTime, stateSql, stepCte, waitingDays, waitingSql } from './days.js';

export { STEP_KEYS };

const PAGE = 50;
// The product's own rule for a real visit: not a bot, not internal, not background noise.
export const REAL = 'is_visit and not likely_bot and not is_internal';

/** The user fields the visit table can answer, in screen order, with their live definitions. */
export const LIVE_FIELDS = {
  first_channel: 'How the user arrived on their first visit in the period.',
  last_channel: 'How the user arrived on their latest visit in the period.',
  first_source: 'The utm_source of their first visit in the period.',
  first_campaign: 'The utm_campaign of their first visit in the period.',
  first_referrer: 'The site that sent their first visit in the period.',
  first_landing: 'The first page of their first visit in the period.',
  device: 'The device of their first visit in the period.',
  browser: 'The browser of their first visit in the period, by family. Recorded only since the deploy of 1 Dec 2026 (serving by 17:54 UTC): a first visit from before it reads Not recorded.',
  os: 'The operating system of their first visit in the period, by family. Recorded only since the deploy of 1 Dec 2026 (serving by 17:54 UTC): a first visit from before it reads Not recorded.',
  country: 'The country of their first visit in the period.',
  city: 'The city of their first visit in the period.',
  is_new: 'New when the visitor record was created inside the period.',
  visits_band: 'How many visits they made in the period.',
  converted: 'Yes when any of their visits in the period converted.',
  hit_error: 'Yes when any of their visits in the period had an error.',
  step: 'The furthest step they reached in the period: Converted when a visit converted, else Started checkout or Added to cart by the site\'s own events, else Looked only.',
};
/** Step is read from the events only when the question uses it: they are a bigger read than the visits. */
// [removed when published: a note that named a real site or a private business detail]
const usesNew = (view, field = null) => field === 'is_new' || view.group.includes('is_new') || view.filters.some((f) => f.dim === 'is_new') || !!view.open?.filters?.some((f) => f.dim === 'is_new');
// The deploy's time is the deploy loop's live check (the domain served 90256fee7 at 17:54Z; CI went green at 17:48Z):
// the switch fell between the two, so the definitions say "serving by", not "from".
// CVL-1057: browser and OS are read only when a question uses them, and then from visits (the day tables hold neither).
const usesFamily = (view, field = null) => ['browser', 'os'].some((k) => field === k || view.group.includes(k) || view.filters.some((f) => f.dim === k) || !!view.open?.filters?.some((f) => f.dim === k));
const usesStep = (view, field = null) => field === 'step' || view.group.includes('step') || view.filters.some((f) => f.dim === 'step') || !!view.open?.filters?.some((f) => f.dim === 'step');
export const LIVE_MEASURES = ['users', 'visits', 'events', 'converted', 'rate', 'revenue', 'aov'];

/**
 * [removed when published: a note that named a real site or a private business detail]
 * never read it or move the screen onto it; only the window does, when the owner opens it himself. True when a read or
 * move from the terminal or Ask must be refused: the site is one of these and the held question is not already on it.
 * A seatbelt, not a wall (Orch, 26 Nov): it stops wb and Ask, which name their site with ?site= or make a move. A
 * request that carries its own ?question= on such a site is the window's own read and is answered.
 */
const OWN_SCREEN_ONLY = (s) => s.id.startsWith('cb6b50ba') || /compasslists/i.test(`${s.name} ${s.url}`);
export const ownScreenOnly = (site, held) => OWN_SCREEN_ONLY(site) && !(held.src === 'live' && held.ws === site.id);
const KEYS = Object.keys(LIVE_FIELDS);

// Raw counts as the Answer module takes them. Revenue comes per currency as [currency, amount, orders].
const cash = (list) => (list || []).map(([c, a, n]) => [c, Number(a), Number(n)]);
const raw = (x, rev = x?.rev) => ({ users: Number(x?.users || 0), visits: Number(x?.visits || 0), events: Number(x?.events || 0), converted: Number(x?.converted || 0), byCurrency: cash(rev) });
const SUMS = `count(*) as users, coalesce(sum(visits), 0) as visits, coalesce(sum(events), 0) as events, count(*) filter (where conv) as converted`;

/**
 * CVL-994 B4: the purchases of a window, as the product counts revenue (packages/db/src/reports.ts revenueByCurrency):
 * events of the site's purchase stage (operator.purchase_stage, 0613) with a revenue, internal ones left out; per
 * currency, never added across. CVL-1061: a purchase whose currency the view could not read (null there) is kept under
 * NO_CURRENCY, where the product leaves it out until it shows the same line. Each goes to its user (visitor_id), so a
 * group's revenue is its users' purchases.
 * received_at bounds as the product's windowFilters: ingest keeps occurred_at within 30 days behind received_at.
 */
const AFTER_DAYS = 31;
const buys = (tag, ws, from, to) => `p${tag} as (select p.visitor_id, coalesce(p.currency, ${lit(NO_CURRENCY)}) as currency, p.revenue, p.occurred_at from operator.event_props p
    join operator.purchase_stage ps on ps.workspace_id = p.workspace_id and ps.stage_id = p.stage_id
    where p.workspace_id = ${lit(ws)} and p.occurred_at >= ${ts(from)} and p.occurred_at < ${ts(to)}
      and p.received_at >= ${ts(from - DAY)} and p.received_at < ${ts(to + AFTER_DAYS * DAY)}
      and p.revenue is not null and not p.is_internal)`;
/** Amount and orders per currency of some purchases, as [[currency, amount, orders]]. `cols` adds leading columns (a group, a bucket). */
const money = (rows, cols = []) => `(select coalesce(json_agg(json_build_array(${[...cols.map((_, i) => `k${i}`), 'c', 'amt', 'n'].join(', ')})), '[]'::json) from (
      select ${[...cols.map((c, i) => `${c} as k${i}`), 'p.currency as c', 'sum(p.revenue) as amt', 'count(*) as n'].join(', ')} from ${rows} group by ${Array.from({ length: cols.length + 1 }, (_, i) => i + 1).join(', ')}) m)`;
// CVL-994 (Orch, 1 Dec): a question asked without revenue (rev=0) reads no purchases at all, so no operator.* view: a
// [removed when published: a note that named a real site or a private business detail]
// and the Answer module says revenue was not read; it never shows "none".
const sumMoney = money, noMoney = () => `'[]'::json`;
/** Every purchase less the counted users' ones, per currency: what no counted user made (a bot, an internal visit, no visit in the dates). */
function gapOf(all, mine) {
  const got = new Map(cash(mine).map(([c, a, n]) => [c, [a, n]]));
  return cash(all).map(([c, a, n]) => [c, Math.round((a - (got.get(c)?.[0] || 0)) * 1e6) / 1e6, n - (got.get(c)?.[1] || 0)]).filter(([, , n]) => n > 0);
}
/**
 * Merges revenue rows ([...keys, currency, amount, orders]) into rows that carry raw counts, matched on `keyOf`. A key with
 * revenue and no row (a purchase in an hour or day none of the buyer's visits began in) becomes a row of its own, made by
 * `make`, with no users: the revenue is never dropped.
 */
function withMoney(rows, money, keyOf, keys, make = null) {
  const by = new Map();
  for (const r of money || []) { const k = JSON.stringify(r.slice(0, keys)); (by.get(k) || by.set(k, { key: r.slice(0, keys), list: [] }).get(k)).list.push(r.slice(keys)); }
  const out = rows.map((r) => { const k = JSON.stringify(keyOf(r)), x = by.get(k); by.delete(k); return { ...r, m: { ...r.m, byCurrency: cash(x?.list) } }; });
  if (make) for (const x of by.values()) out.push({ ...make(x.key), m: raw({}, x.list) });
  return out;
}

/** Filters as SQL over the rolled-up users. Field names come from the list above; values are quoted. */
function where(filters) {
  const by = new Map();
  for (const f of filters) {
    if (!KEYS.includes(f.dim)) continue;
    const x = by.get(f.dim) || by.set(f.dim, { is: [], not: [] }).get(f.dim);
    x[f.op === 'not' ? 'not' : 'is'].push(lit(f.value));
  }
  const parts = [...by].flatMap(([dim, { is, not }]) => [is.length && `${dim} in (${is.join(', ')})`, not.length && `${dim} not in (${not.join(', ')})`].filter(Boolean));
  return parts.length ? parts.join(' and ') : 'true';
}

/** The roll-up, as three named steps: the visits (s), one row per user (u), the users who pass the filters (f). */
function roll(tag, site, from, to, filters, step = false, isNew = true, fam = false) {
  return `s${tag} as (
    select visitor_id, started_at, last_at, event_count, converted, had_exception, entry_channel_detail, entry_device, entry_utm_source, entry_utm_campaign, entry_referring_domain, entry_path, country, city${fam ? ', entry_browser, entry_os' : ''}
    from sessions where workspace_id = ${lit(site)} and started_at >= ${ts(from)} and started_at < ${ts(to)} and ${REAL}),
  ${step ? `${stepCte(tag, site, ts(from), ts(to))}
  ` : ''}u${tag} as (
    select r.visitor_id, r.visits, r.events, r.conv, r.err, r.last_seen,${step ? ` ${STEP_COL},` : ''}
      coalesce(r.fst->>0, '(none)') as first_channel, coalesce(r.fst->>1, '(none)') as device, coalesce(r.fst->>2, '(none)') as first_source,
      coalesce(r.fst->>3, '(none)') as first_campaign, coalesce(r.fst->>4, '(none)') as first_referrer, coalesce(r.fst->>5, '(none)') as first_landing,
      coalesce(r.fst->>6, '(none)') as country, coalesce(r.fst->>7, '(none)') as city, coalesce(r.last_channel, '(none)') as last_channel,
      case when r.visits >= 6 then '6 or more visits' when r.visits >= 3 then '3 to 5 visits' when r.visits = 2 then '2 visits' else '1 visit' end as visits_band,
      case when r.conv then 'Yes' else 'No' end as converted, case when r.err then 'Yes' else 'No' end as hit_error${isNew ? `,
      case when v.created_at >= ${ts(from)} then 'New in this period' else 'Seen before' end as is_new` : ''}${fam ? FAM_COLS : ''}
    from (
      select visitor_id, count(*)::int as visits, coalesce(sum(event_count), 0)::bigint as events, bool_or(converted) as conv, bool_or(had_exception) as err, max(last_at) as last_seen,
        (array_agg(jsonb_build_array(entry_channel_detail, entry_device, entry_utm_source, entry_utm_campaign, entry_referring_domain, entry_path, country, city${fam ? ', entry_browser, entry_os' : ''}) order by started_at))[1] as fst,
        (array_agg(entry_channel_detail order by started_at desc))[1] as last_channel
      from s${tag} group by visitor_id) r${isNew ? `
    left join visitors v on v.id = r.visitor_id` : ''}${step ? ` left join k${tag} k on k.visitor_id = r.visitor_id` : ''}),
  f${tag} as (select * from u${tag} where ${where(filters)})`;
}

/** The roll-up of a question's days, or (tag b) of the days before them. A site that counts its own days is rolled up by days.js. */
function rolled(view, win, tag = '', field = null) {
  const step = usesStep(view, field), isNew = usesNew(view, field), fam = usesFamily(view, field);
  if (!win.zone) { const back = tag ? win.to - win.from : 0; return roll(tag, view.ws, win.from - back, win.to - back, view.filters, step, isNew, fam); }
  return siteRoll(tag, view.ws, win, tag ? dayPlus(win.d0, -win.n) : win.d0, tag ? win.d0 : win.d1, where(view.filters), REAL, step, isNew, fam);
}
/** The days of a question that uses browser or OS, which the day tables do not hold: the same days, read from visits, saying so. */
const forView = (view, win) => (win.built && usesFamily(view) ? { ...win, built: false, waiting: [], days: { zone: win.zone, source: 'visits', why: 'browser and OS are read from visits' } } : win);
// An open number that is not whole site days (an hour) cannot be picked from a table of days: its list is read from visits.
const forOpen = (win, o) => (win.built && o?.t && !(win.edges.includes(o.t[0]) && win.edges.includes(o.t[1])) ? { ...win, built: false } : win);

// A listed person's is_new, looked up for the list's own page only: new when their record was made after the question's
// first moment (the site's first midnight, or the first UTC moment), as the roll-up counts it when a question asks is_new.
const newOf = (win) => `case when (select v.created_at from visitors v where v.id = f.visitor_id) >= ${win.zone ? `(${lit(win.d0)}::date::timestamp at time zone ${lit(win.zone)})` : ts(win.from)} then 'New in this period' else 'Seen before' end`;
// The users behind a number: the same pick as the roll-up (f), with the row's cuts added and no grouping.
function drillSql(o, page, win) {
  const bucket = o.t && `visitor_id in (select visitor_id from s where ${win.zone ? siteBucket(win, o) : `started_at >= ${ts(o.t[0])} and started_at < ${ts(o.t[1])}`}${o.who === 'converted' ? ' and converted' : ''})`;
  const pick = [where(o.filters), !o.t && o.who === 'converted' && 'conv', bucket].filter(Boolean).join(' and ');
  return `(select json_build_object('count', (select count(*) from f where ${pick}), 'rows', (select coalesce(json_agg(x), '[]'::json) from (
    select visitor_id, last_seen, visits, events, first_channel, first_landing, ${newOf(win)} as is_new, device, country, city, converted, hit_error from f where ${pick} order by last_seen desc${win.zone ? ', visitor_id' : ''} limit ${PAGE} offset ${Math.max(0, page | 0)}) x)))`;
}
const drillRows = (d) => ({ count: Number(d.count),
  rows: d.rows.map((r) => ({ id: r.visitor_id, last: Date.parse(r.last_seen), visits: r.visits, events: Number(r.events), first_channel: r.first_channel, landing: r.first_landing, is_new: r.is_new === 'New in this period', device: r.device, place: `${r.city}, ${r.country}`, step: r.converted === 'Yes' ? 'Converted' : 'Not converted', error: r.hit_error === 'Yes', revenue: null })) });

/** How many dropped people per funnel step are listed (newest first); the count itself is the step difference. */
const DROPPED = 20;

// Heavy database work is kept out of 04:45 to 06:30 UTC; longer than 28 days counts as heavy.
const QUIET = [4 * 60 + 45, 6 * 60 + 30];
export const quietNow = (now = Date.now()) => { const m = Math.floor(now / 60000) % 1440; return m >= QUIET[0] && m < QUIET[1]; };

// CVL-994 A8: what a measure means on live data, where it differs from the sample's (no stages here: a visit converts).
const LIVE_MEASURE_DEFS = { converted: 'Users with at least one converted visit in the period: a visit that bought or got in touch.' };

const CAP = 1000; // wb events counts each name up to this, then says "more than"

export function createLive(db, { now = null } = {}) { // now: a moment to take as now for the site's days (days.js). Only a check gives one.
  let sites = null, sitesAt = 0;
  const oops = (code, message) => Object.assign(new Error(message), { code });
  const need = () => { if (!db) throw oops(503, 'This machine has no database credential, so only sample data is available.'); };
  // Heavy database work is kept out of the quiet window.
  const heavy = (view) => { if (rangeDays(view.range) > 28 && quietNow()) throw oops(503, 'Between 04:45 and 06:30 UTC the database runs its own heavy work, so live reads longer than 28 days wait until 06:30.'); };
  // A second guard behind the Answer module's check: only listed fields ever reach the SQL text.
  const listed = (view) => { const odd = [...view.group, ...view.filters.map((f) => f.dim)].filter((k) => !KEYS.includes(k)); if (odd.length) throw oops(422, `Live data cannot group or filter by ${[...new Set(odd)].join(', ')}.`); };

  /** The sites, by name. Only the id, the name and the address are read, at most every ten minutes. */
  async function listSites() {
    need();
    if (!sites || Date.now() - sitesAt > 600000) {
      sites = (await db.query('select id, name, site_url from workspaces order by lower(name)')).rows.map((r) => ({ id: r.id, name: r.name || r.site_url || r.id.slice(0, 8), url: r.site_url || '' }));
      sitesAt = Date.now();
    }
    return sites;
  }
  const place = async (ws) => { const all = await listSites(); return { site: all.find((x) => x.id === ws) || null, sites: all }; };
  // Whole UTC days only: today is still filling.
  // Whole days ending yesterday, or ending on a fixed day (never later than yesterday: today is still filling).
  // Today so far: from midnight up to now, rounded up to the next whole hour (nothing has happened after now).
  const upToNow = (from) => from + Math.max(1, Math.ceil(((now ?? Date.now()) - from) / HOUR)) * HOUR;
  const window = (range, last = null) => {
    if (isToday(range)) { const from = Math.floor((now ?? Date.now()) / DAY) * DAY; return { from, to: upToNow(from), today: true }; }
    const today = Math.floor(Date.now() / DAY) * DAY, to = last ? Math.min(today, Date.parse(`${last}T00:00:00Z`) + DAY) : today;
    return { from: to - rangeDays(range) * DAY, to };
  };

  /**
   * The days of a question. A site whose visitor-day tables are switched on counts its own days, in its report zone, and
   * says where they are read from (days.js): one small read, and a second for the days that wait. Any other site: whole UTC days.
   */
  async function windowFor(view, signal = null) {
    const utc = window(view.range, view.to), n = rangeDays(view.range);
    if (!db || !isUuid(view.ws)) return utc;
    const st = (await db.query(stateSql(view.ws, n, view.to, now), signal)).rows[0];
    if (!st?.zone) return utc;
    if (isToday(view.range)) {
      // The site's today: from its own midnight (the last edge) up to now, read from visits, hour by hour.
      const from = Number(st.edges.at(-1));
      return { from, to: upToNow(from), today: true, zone: st.zone, n: 1, d0: st.d1, d1: dayPlus(st.d1, 1), per: 0, built: false, waiting: [],
        days: { zone: st.zone, source: 'visits', why: 'today is still filling, so it is read from visits' } };
    }
    const edges = st.edges.map(Number), d0 = dayPlus(st.d1, -n), hour = view.grain === 'hour';
    let waiting = null;
    if (!hour && st.fresh) {
      // A queue that cannot be read (the reader's grant is migration 0609) is not an error: the answer is then read from visits.
      try { waiting = (await db.query(waitingSql(view.ws, st.zone, view.compare ? dayPlus(d0, -n) : d0, st.d1), signal)).rows.map((r) => r.d); } catch (err) { if (err.name === 'AbortError') throw err; }
    }
    const days = daysOf(st, waiting, hour, view.compare ? 2 * n : n), mixed = days.source === 'day tables and visits';
    return { from: edges[n], to: edges[2 * n], zone: st.zone, n, d0, d1: st.d1, edges, per: hour ? 0 : view.grain === 'week' ? 7 : 1, built: days.source !== 'visits',
      waiting: mixed ? [...waitingDays(st, waiting)] : [], days };
  }

  /** Raw counts for a checked question, in one SELECT. */
  async function counts(view, win, page = 0, signal = null) {
    need(); heavy(view); listed(view);
    const paid = view.rev !== false, money = paid ? sumMoney : noMoney;
    if (view.open && forOpen(win, view.open) !== win) {
      const [main, list] = await Promise.all([counts({ ...view, open: null }, win, 0, signal), drill(view, win, page, signal)]);
      return { ...main, drill: list };
    }
    const { from, to, step } = win, span = to - from, before = win.edges ? win.edges[0] : from - span;
    const group = view.group, grouped = group.length > 0;
    const g0 = group[0] || `null::text`, g1 = group[1] || `null::text`;

    const groups = (tag) => (grouped ? `(select coalesce(json_agg(g), '[]'::json) from (select ${g0} as g0, ${g1} as g1, ${SUMS} from f${tag} group by 1, 2) g)` : `'[]'::json`);
    const time = (tag, start) => (win.zone ? siteTime(tag, win, tag ? dayPlus(win.d0, -win.n) : win.d0, start, grouped && !tag ? group[0] : null) : `(select coalesce(json_agg(t), '[]'::json) from (
      select floor(extract(epoch from (s.started_at - ${ts(start)})) / ${step / 1000})::int as b, ${grouped && !tag ? `f.${group[0]}` : 'null::text'} as line,
        count(distinct s.visitor_id) as users, count(*) as visits, coalesce(sum(s.event_count), 0) as events, count(distinct s.visitor_id) filter (where s.converted) as converted
      from s${tag} s join f${tag} f using (visitor_id) group by 1, 2) t)`);

    const users = view.open ? drillSql(view.open, page, win) : `null::json`;
    const totals = (tag) => `(select json_build_object('users', count(*), 'visits', coalesce(sum(visits), 0), 'events', coalesce(sum(events), 0), 'converted', count(*) filter (where conv)) from f${tag})`;
    // Revenue: of the question's users (joined to f), and of every purchase of the window (the product's total).
    const mine = (tag) => `p${tag} p join f${tag} f using (visitor_id)`;
    const keys = (tag) => (tag ? ['null::text', 'null::text'] : [group[0] ? `f.${group[0]}` : 'null::text', group[1] ? `f.${group[1]}` : 'null::text']);
    const bucket = (tag, start) => (win.zone && win.per
      ? `(((p.occurred_at at time zone ${lit(win.zone)})::date - ${lit(tag ? dayPlus(win.d0, -win.n) : win.d0)}::date) / ${win.per})::int`
      : `floor(extract(epoch from (p.occurred_at - ${ts(start)})) / ${win.zone ? 3600 : step / 1000})::int`);
    const timeMoney = (tag, start) => money(mine(tag), [bucket(tag, start), grouped && !tag ? `f.${group[0]}` : 'null::text']);

    const sql = `with ${rolled(view, win)}${view.compare ? `, ${rolled(view, win, 'b')}` : ''}${paid ? `, ${buys('', view.ws, from, to)}${view.compare ? `, ${buys('b', view.ws, before, from)}` : ''}` : ''}
      select json_build_object(
        'in_range', (select count(*) from u), 'total', ${totals('')}, 'prev', ${view.compare ? totals('b') : 'null::json'},
        'groups', ${groups('')}, 'groups_prev', ${view.compare ? groups('b') : `'[]'::json`},
        'time', ${time('', from)}, 'time_prev', ${view.compare ? time('b', before) : `'[]'::json`}, 'drill', ${users},
        'rev', ${money(mine(''))}, 'rev_all', ${money('p p')}, 'rev_prev', ${view.compare ? money(mine('b')) : `'[]'::json`}, 'rev_all_prev', ${view.compare ? money('pb p') : `'[]'::json`},
        'groups_rev', ${grouped ? money(mine(''), keys('')) : `'[]'::json`}, 'groups_rev_prev', ${grouped && view.compare ? money(mine('b'), keys('')) : `'[]'::json`},
        'time_rev', ${timeMoney('', from)}, 'time_rev_prev', ${view.compare ? timeMoney('b', before) : `'[]'::json`}) as model`;
    const got = await db.query(sql, signal);
    const m = got.rows[0].model;
    const groupRows = (list, rev) => withMoney(list.map((g) => ({ values: group.map((_, j) => g[`g${j}`]), m: raw(g, []) })), rev, (r) => [r.values[0] ?? null, r.values[1] ?? null], 2);
    // With no filter the total is the product's (every purchase of the window); the part no counted user made is its own row.
    const whole = !view.filters.length;
    return {
      inRange: Number(m.in_range), total: raw(m.total, whole ? m.rev_all : m.rev), prev: m.prev ? raw(m.prev, whole ? m.rev_all_prev : m.rev_prev) : null,
      gap: whole ? gapOf(m.rev_all, m.rev) : [], gapPrev: whole && view.compare ? gapOf(m.rev_all_prev, m.rev_prev) : [],
      groups: groupRows(m.groups, m.groups_rev), groupsPrev: groupRows(m.groups_prev, m.groups_rev_prev),
      time: withMoney(m.time.map((t) => ({ b: t.b, line: t.line, m: raw(t, []) })), m.time_rev, (r) => [r.b, r.line], 2, ([b, line]) => ({ b, line })),
      timePrev: withMoney(m.time_prev.map((t) => ({ b: t.b, line: null, m: raw(t, []) })), m.time_rev_prev, (r) => [r.b, null], 2, ([b]) => ({ b, line: null })),
      drill: m.drill && drillRows(m.drill),
      ms: got.ms,
    };
  }

  /** Only the users behind an open number, for a question whose other counts are already read: no groups, no time series. */
  async function drill(view, asked, page = 0, signal = null) {
    need(); heavy(view); listed(view);
    const win = forOpen(asked, view.open);
    const got = await db.query(`with ${rolled(view, win)}
      select json_build_object('drill', ${drillSql(view.open, page, win)}) as model`, signal);
    return drillRows(got.rows[0].model.drill);
  }

  /** One field's values among the users of the question: the top 40 with their counts, and how many values there are. */
  async function values(view, win, field, signal = null) {
    need(); heavy(view); listed({ ...view, group: [field] });
    const sql = `with ${rolled(view, win, '', field)}
      select json_build_object('values', (select coalesce(json_agg(json_build_object('v', v, 'n', n)), '[]'::json) from (select v, n from (
        select ${field} as v, count(*) as n from f group by 1) c order by n desc, v limit 40) x),
        'count', (select count(distinct ${field}) from f)) as facet`;
    const got = await db.query(sql, signal);
    const x = got.rows[0].facet;
    return { values: x.values.map((v) => ({ value: v.v, n: Number(v.n) })), count: Number(x.count), ms: got.ms };
  }

  /**
   * A funnel over the users of the question: how many did step 1, then step 2 later, and so on.
   * Each step's earliest event strictly after the previous step's, per user, in one SELECT.
   */
  async function funnel(view, win, stepTexts, signal = null) {
    need(); listed(view);
    const paid = view.rev !== false;
    // A funnel reads raw events, the biggest table: a cold week can take most of a minute, so a month is the most it reads.
    // That is why it does not ask heavy(): no funnel is longer than 28 days, so the quiet window never applies to one, and
    // a funnel that is too long is told so at any hour instead of being told to wait (CVL-1065). Raise the 28 and it must.
    if (rangeDays(view.range) > 28) throw oops(422, 'A live funnel reads raw events, so it covers at most 28 days. Pick 28 days or fewer.');
    const steps = parseSteps(stepTexts), { from, to } = win;
    const like = (v) => lit(`${v.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    const cond = (s) => (s.kind === 'event' ? `event_key = ${lit(s.value)}` : `event_key = 'pageview' and path ${s.prefix ? `like ${like(s.value)} escape '\\'` : `= ${lit(s.value)}`}`);
    // [removed when published: a note that named a real site or a private business detail]
    // aggregated as they are read and each later step's only for the people still in the funnel. It used to put every
    // event of every step (every pageview) in one table and read that table once per step. The counts are the same.
    const ev = (i, who) => `select visitor_id, occurred_at from events_v2
        where workspace_id = ${lit(view.ws)} and received_at >= ${ts(from - DAY)} and received_at < ${ts(to + DAY)}
          and occurred_at >= ${ts(from)} and occurred_at < ${ts(to)} and ${cond(steps[i])} and visitor_id in (select visitor_id from ${who})`;
    const step = (i) => (i === 0
      ? `t0 as (select visitor_id, min(occurred_at) as t from (${ev(0, 'f')}) e group by 1)`
      : `t${i} as (select e.visitor_id, min(e.occurred_at) as t from (${ev(i, `t${i - 1}`)}) e join t${i - 1} p using (visitor_id) where e.occurred_at > p.t group by 1)`);
    const sql = `with ${rolled(view, win)},
      ${steps.map((_, i) => step(i)).join(',\n      ')}${paid ? `,
      ${buys('', view.ws, from, to)}` : ''}
      select json_build_object('users', (select count(*) from f), 'steps', json_build_array(${steps.map((_, i) => `(select count(*) from t${i})`).join(', ')}),
        -- CVL-994 B4: per step, the purchases in the dates of the people who reached it, per currency.
        'revenue', ${paid ? `json_build_array(${steps.map((_, i) => money(`p p join t${i} t using (visitor_id)`)).join(', ')})` : 'null::json'},
        -- CVL-1001: per step after the first, the newest DROPPED people (did the step before, not this one), for their recordings.
        'dropped', json_build_array(${steps.slice(1).map((_, j) => `(select coalesce(json_agg(d.visitor_id), '[]'::json) from (select p.visitor_id from t${j} p
          where not exists (select 1 from t${j + 1} c where c.visitor_id = p.visitor_id) order by p.t desc limit ${DROPPED}) d)`).join(', ') || 'null'})) as funnel`;
    const got = await db.query(sql, signal);
    const x = got.rows[0].funnel;
    return { users: Number(x.users), steps: x.steps.map(Number), revenue: (x.revenue || []).map(cash), dropped: x.dropped?.filter(Boolean) ?? [], ms: got.ms };
  }

  /**
   * The site's event names in the dates, busiest first: how many events, and how many people sent them. Bots and internal
   * visits are left out as everywhere. Raw events, like a funnel, so 28 days at most.
   */
  async function events(view, win, signal = null) {
    need();
    if (rangeDays(view.range) > 28) throw oops(422, 'Event names are read from raw events, so 28 days at most. Pick 28 days or fewer.');
    const { from, to } = win, ws = lit(view.ws), when = `received_at >= ${ts(from)} and received_at < ${ts(to)}`;
    // ponytail: names by a skip scan of (workspace_id, event_key, received_at), then an index-only count per name that
    // [removed when published: a note that named a real site or a private business detail]
    const got = await db.query(`with recursive k(key) as (
        (select event_key from events_v2 where workspace_id = ${ws} and ${when} order by event_key limit 1)
        union all
        select (select e.event_key from events_v2 e where e.workspace_id = ${ws} and e.event_key > k.key and e.${when} order by e.event_key limit 1) from k where k.key is not null)
      select coalesce(json_agg(x order by x.events desc, x.key), '[]'::json) as keys from (
        select k.key, (select count(*) from (select 1 from events_v2 e where e.workspace_id = ${ws} and e.event_key = k.key and e.${when} limit ${CAP + 1}) c) as events
        from k where k.key is not null limit 200) x`, signal);
    return { keys: got.rows[0].keys.map((k) => ({ key: k.key, events: Math.min(Number(k.events), CAP), more: Number(k.events) > CAP })), cap: CAP, counted: 'received', ms: got.ms };
  }

  /** The first day this site has a visit: an earlier period with nothing in it is then explained, not left as dashes. */
  async function firstDay(view, signal = null) {
    need();
    const got = await db.query(`select min(started_at) as at from sessions where workspace_id = ${lit(view.ws)}`, signal);
    return got.rows[0].at ? Date.parse(got.rows[0].at) : null;
  }

  /** What one user did in the dates on screen: their visits, then the events of those visits. */
  async function story(view, win, id) {
    need();
    if (!isUuid(id) || !isUuid(view.ws)) return null;
    const { from, to } = win; // a site that counts its own days: a crash is an error too, as in its day tables
    const mine = `workspace_id = ${lit(view.ws)} and visitor_id = ${lit(id)} and started_at >= ${ts(from)} and started_at < ${ts(to)}`;
    const read = await db.query(`select json_build_object(
      'born', (select created_at from visitors where id = ${lit(id)} and workspace_id = ${lit(view.ws)}),
      'visits', (select coalesce(json_agg(v), '[]'::json) from (select session_id, started_at, entry_channel_detail, entry_device, entry_path, event_count, converted, ${win.zone ? 'coalesce(crashed or had_exception, false) as had_exception' : 'had_exception'}, country, city from sessions where ${mine} order by started_at) v),
      'events', (select coalesce(json_agg(e), '[]'::json) from (select session_id, occurred_at, event_key, path from events_v2 where workspace_id = ${lit(view.ws)} and received_at >= ${ts(from - DAY)} and session_id in (select session_id from sessions where ${mine}) order by occurred_at limit 400) e),
      'events_total', (select count(*) from events_v2 where workspace_id = ${lit(view.ws)} and received_at >= ${ts(from - DAY)} and session_id in (select session_id from sessions where ${mine}))) as story`);
    const s = read.rows[0].story;
    if (!s.visits.length) return null;
    const first = s.visits[0], visitOf = new Map(s.visits.map((v, i) => [v.session_id, { n: i + 1, v }]));
    const on = new Map(s.visits.map((v) => [v.session_id, v.entry_path])); // the page each visit is on, as its events go by
    return {
      id, ms: read.ms,
      facts: [
        ['Visitor ID', id, true], ['First seen ever', s.born ? `${F.stamp(Date.parse(s.born), 'UTC')} (UTC)` : 'unknown', true],
        ['First channel in the period', F.valueLabel(first.entry_channel_detail || '(none)', 'first_channel')], ['First landing page', first.entry_path || '(none)'],
        ['Device', first.entry_device || '(none)'], ['Place', `${first.city || '(none)'}, ${first.country || '(none)'}`],
        ['Visits in the period', s.visits.length, true], ['Events in the period', s.visits.reduce((n, v) => n + (v.event_count || 0), 0), true],
        ['Converted', s.visits.some((v) => v.converted) ? 'Yes' : 'No'], ['Hit an error', s.visits.some((v) => v.had_exception) ? 'Yes' : 'No'],
      ],
      events: s.events.map((e) => {
        const at = visitOf.get(e.session_id);
        // An event that names no page (a purchase, a click) happened on the visit's page at that moment: its last page view.
        const path = e.path || (at && on.get(e.session_id)) || '';
        if (e.event_key === 'pageview' && e.path) on.set(e.session_id, e.path);
        return { ts: Date.parse(e.occurred_at), visit: at ? at.n : 0, label: at ? `${F.valueLabel(at.v.entry_channel_detail || '(none)', 'first_channel')} · ${at.v.entry_device || '(none)'}` : '', type: e.event_key, path, tone: /purchase|order/i.test(e.event_key) ? 'win' : /exception|error/i.test(e.event_key) ? 'broken' : '', value: null };
      }),
      events_total: Number(s.events_total), more: Number(s.events_total) > s.events.length, // CVL-994 A10: the first 400 of how many
      // CVL-1001: the visits themselves, so the server can say which has a recording.
      visits: s.visits.map((v, i) => ({ n: i + 1, session: v.session_id, at: Date.parse(v.started_at), device: v.entry_device || '', landing: v.entry_path || '' })),
    };
  }

  return { name: 'live', fields: KEYS, measures: LIVE_MEASURES, defs: LIVE_FIELDS, measureDefs: LIVE_MEASURE_DEFS, available: !!db, listSites, place, window, windowFor, forView, counts, drill, values, story, funnel, events, firstDay };
}
