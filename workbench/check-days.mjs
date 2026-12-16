// CVL-1030: a site whose visitor-day tables are switched on counts its own days, and reads them from those tables when
// every day of the question is built; otherwise the whole answer is read from visits, with the same days.
//   1. A site that is not switched on reads exactly what it read before (the SQL is pinned).
//   2. A switched-on site: which source, which days, and what the answer says about them (a fake database).
//   3. Through the workbench's own server and terminal: every answer says which days it means, and why when it was the slower way.
//   4. On a throwaway local Postgres, the two sources give the same answer (check-days-pg.mjs; needs WB_CHECK_PG_URL).
// Run: node check-days.mjs
import { sparePort } from './target.js';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createLive } from './live.js';
import { createAnswers, plain } from './answer.js';
import { createSample } from './sample.js';
import { tableText } from './export.js';
import * as F from './format.js';
import { dayPlus } from './days.js';

const WS = '00000000-0000-4000-8000-000000000001', D = 864e5, H = 36e5;
const sample = createSample(); // invented data, made once
const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 16);
const EMPTY = { model: { in_range: 0, total: {}, prev: null, groups: [], groups_prev: [], time: [], time_prev: [], drill: { count: 0, rows: [] } },
  facet: { values: [], count: 0 }, funnel: { users: 0, steps: [0, 0, 0], dropped: [] }, story: { born: null, visits: [], events: [] } };
const empty = (q) => { const row = structuredClone(EMPTY); if (/\bsb as \(/.test(q)) row.model.prev = {}; return row; }; // a question with the period before gets one
/** A database that records the reads of site data. `state`: the site's day-table state row, none, or 'fails'. `waiting`: the site days with a mark, or 'denied'. */
export function recorder(state = null, waiting = []) {
  const sql = [], asked = [];
  return { sql, asked, query: async (q) => {
    if (/from wb_visitor_day_state/.test(q)) { asked.push(q); if (state === 'fails') throw new Error('the state read failed'); return { rows: state ? [state] : [] }; }
    if (/from wb_visitor_day_dirty/.test(q)) { asked.push(q); if (waiting === 'denied') throw new Error('permission denied for table wb_visitor_day_dirty'); return { rows: waiting.map((d) => ({ d })) }; }
    if (/from workspaces/.test(q)) return { rows: [{ id: WS, name: 'Fernhill Bikes', site_url: 'https://fernhill.example' }] };
    sql.push(q);
    return { rows: [empty(q)], ms: 1 };
  } };
}

// 1. Not switched on: the reads are, to the character, those of the workbench before CVL-1030 (053db06c0).
const V1 = { src: 'live', ws: WS, range: '7d', to: '2026-11-20', grain: 'day', group: [], filters: [], compare: false, open: null };
{
  const db = recorder(), live = createLive(db), win = { ...live.window('7d', '2026-11-20'), step: D, count: 7 };
  const v2 = { ...V1, group: ['device', 'country'], compare: true, filters: [{ dim: 'device', op: 'is', value: 'Mobile' }, { dim: 'country', op: 'not', value: "O'Land" }],
    open: { filters: [{ dim: 'device', op: 'is', value: 'Mobile' }], who: 'converted', t: [win.from + D, win.from + 2 * D] } };
  await live.counts(V1, win); await live.counts(v2, win, 50); await live.drill(v2, win, 100); await live.values(v2, win, 'city');
  await live.funnel(V1, win, ['page:/', 'page:/products/*', 'event:purchase']); await live.story(V1, win, '00000000-0000-4000-8000-00000000000a');
  await live.counts({ ...V1, grain: 'hour' }, { ...win, step: H, count: 168 });
  assert.equal(db.sql.length, 7);
  if (process.argv.includes('--pin')) console.log(db.sql.map(sha).join(' '));
  // The funnel's (5th) changed on purpose in CVL-994 A8: each step reads only its own events; check-days-pg shows the same people.
  // CVL-994 (1 Dec ANALYZE): the people's records (visitors) are read only for a question that asks is_new: ~18 s cold
  // on the primary site for every other question. A list reads them for its own page of people only.
  assert.doesNotMatch(db.sql[0], /visitors/, 'plain totals do not read visitors');
  assert.doesNotMatch(db.sql[4], /left join visitors/, 'nor does a funnel');
  assert.match(db.sql[2], /case when \(select v\.created_at from visitors v where v\.id = f\.visitor_id\) >= '[^']+'::timestamptz then 'New in this period' else 'Seen before' end as is_new, [a-z_, ]+ from f where [\s\S]* limit 50/, 'a list looks up its own page');
  assert.doesNotMatch(db.sql[2], /left join visitors/);
  { const asks = recorder(), l = createLive(asks); for (const v of [{ ...V1, group: ['is_new'] }, { ...V1, filters: [{ dim: 'is_new', op: 'is', value: 'Seen before' }] }]) await l.counts(v, win); await l.values(V1, win, 'is_new');
    await l.drill({ ...V1, open: { filters: [{ dim: 'is_new', op: 'is', value: 'Seen before' }], who: null, t: null } }, win, 0);
    assert.deepEqual(asks.sql.map((q) => /left join visitors v on v\.id = r\.visitor_id/.test(q)), [true, true, true, true], 'a group, a filter, the values of is_new or a list picked by it read them'); }
  // CVL-1057: a person's browser and OS (sessions.entry_browser, entry_os, recorded from 1 Dec 2026) are read only for a
  // question that uses them, so every read above is unchanged (the hashes below). The tag's families get their names;
  // a visit with none (before recording began) reads Not recorded, never Other.
  { const asks = recorder(), l = createLive(asks); for (const v of [{ ...V1, group: ['browser'] }, { ...V1, filters: [{ dim: 'os', op: 'is', value: 'iOS' }] }]) await l.counts(v, win); await l.values(V1, win, 'os');
    await l.drill({ ...V1, open: { filters: [{ dim: 'browser', op: 'is', value: 'Safari' }], who: null, t: null } }, win, 0);
    assert.deepEqual(asks.sql.map((q) => /country, city, entry_browser, entry_os\) order by started_at\)\)\[1\] as fst/.test(q)), [true, true, true, true], 'a group, a filter, the values of browser or OS or a list picked by one read them');
    assert.ok(asks.sql[0].includes("coalesce(case r.fst->>8 when 'chrome' then 'Chrome' when 'safari' then 'Safari' when 'edge' then 'Edge' when 'firefox' then 'Firefox' when 'opera' then 'Opera' when 'ios_webview' then 'iOS in-app browser' when 'other' then 'Other' else r.fst->>8 end, 'Not recorded') as browser"), 'the browser families, named');
    assert.ok(asks.sql[0].includes("coalesce(case r.fst->>9 when 'windows' then 'Windows' when 'macos' then 'macOS' when 'ios' then 'iOS' when 'android' then 'Android' when 'linux' then 'Linux' when 'other' then 'Other' else r.fst->>9 end, 'Not recorded') as os"), 'the OS families, named');
    assert.match(asks.sql[1], /where os in \('iOS'\)/, 'a filter picks by the name'); }
  assert.doesNotMatch(db.sql.join('\n'), /entry_browser|entry_os/, 'no other question reads them');
  // CVL-994 (Orch, 1 Dec): a question asked without revenue (rev=0) reads no purchases, so no read touches operator.*: a
  // [removed when published: a note that named a real site or a private business detail]
  // reads are the ones pinned below. Revenue asked by the measure or the sort turns it back on (answer.js checkQuestion).
  { const asks = recorder(), l = createLive(asks), dry = { ...V1, rev: false };
    await l.counts(dry, win); await l.counts({ ...dry, group: ['device'], compare: true }, win); await l.funnel(dry, win, ['page:/', 'event:purchase']);
    assert.deepEqual(asks.sql.map((q) => /operator\./.test(q)), [false, false, false], 'without revenue, no read touches operator.*');
    if (process.argv.includes('--pin')) console.log('dry', asks.sql.map(sha).join(' '));
    assert.equal(asks.sql.map(sha).join(' '), '41e1ad7e50c395f5 3d2c962ca1717085 a2421364574c3886', 'the reads without revenue, pinned');
    const answers = createAnswers({ sample, live: createLive(asks) }), url = `#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20`;
    const n = asks.sql.length, a = await answers.answer(`${url}&rev=0`);
    assert.doesNotMatch(asks.sql[n], /operator\./, 'through the Answer module too');
    assert.deepEqual([a.view.rev, a.measures.includes('revenue'), a.measures.includes('aov'), a.currencies, plain(a).revenue_read], [false, false, false, [], false], 'the answer says revenue was not read');
    assert.match(a.question, /[?&]rev=0(&|$)/, 'and the question it answered says so');
    for (const more of ['&m=revenue', '&m=aov', '&sort=rev:USD.desc', '&sort=aov.asc', '&sort=revenue.desc']) assert.equal((await answers.answer(`${url}&rev=0${more}`)).view.rev, true, `${more} asks for revenue`);
    assert.match(asks.sql.at(-1), /operator\.event_props/, 'and reads it');
    const wet = await answers.answer(url);
    assert.deepEqual([wet.view.rev, plain(wet).revenue_read, /rev=/.test(wet.question)], [true, true, false], 'revenue is read by default, and the default is not written');
    const s = await createAnswers({ sample }).answer('#/workbench?range=7d&rev=0');
    assert.deepEqual([s.currencies, s.measures.includes('revenue'), plain(s).revenue_read, s.total.byCurrency], [[], false, false, []], 'the sample keeps the same rule');
    // BL LOW-1 on #30: no part of such an answer holds revenue, the groups and a list of users included.
    const g = await createAnswers({ sample }).answer('#/workbench?range=28d&g=device&cmp=1&rev=0'), o = await createAnswers({ sample }).answer('#/workbench?range=28d&open=1&rev=0');
    assert.ok(g.table.length > 1 && g.table.every((r) => !r.m.byCurrency.length && !r.prev?.byCurrency.length), 'a grouped answer without revenue: no row holds any, now or before');
    assert.ok(o.drill.rows.length > 0 && o.drill.rows.every((r) => r.revenue == null), 'a list of users without revenue: no user shows any');
    // root-ed's R1 parity (1 Dec): a funnel asked without revenue is kept apart from the same funnel with it, and says
    // revenue was not read rather than holding an empty list per step that reads as no purchases.
    const fa = createAnswers({ sample, live: createLive(asks) }), steps = ['page:/', 'event:purchase'];
    const dryF = await fa.funnel(`${url}&rev=0`, steps), reads = asks.sql.length, wetF = await fa.funnel(url, steps);
    assert.equal(asks.sql.length, reads + 1, 'the same funnel with revenue, inside the minute, is read again');
    assert.match(asks.sql.at(-1), /operator\.event_props/, 'with its purchases');
    assert.deepEqual([dryF.revenue_read, dryF.steps.some((x) => 'revenue' in x), wetF.revenue_read, wetF.cached, wetF.steps.every((x) => 'revenue' in x)], [false, false, true, false, true], 'and each says whether revenue was read'); }
  // The story's (6th) changed on purpose in CVL-994 A10: it also counts the person's events, to say "the first 400 of N".
  // Re-pinned by CVL-994 B4: the three counts and the funnel also read the window's purchases (revenue).
  // And again after the 1 Dec ANALYZE: none of these asks is_new, so none reads visitors (the story's is unchanged).
  // Re-pinned by CVL-1061: the four that read the window's purchases (the three counts and the funnel) keep a purchase whose
  // currency could not be read, as "currency unknown" (two lines of buys() in live.js); the other three are unchanged.
  assert.equal(db.sql.map(sha).join(' '), '968ec3d4d895eeb7 47920bc3ddec9181 1f317c6b63f176c8 5d899292decaf782 39cf5b2db1afe5ba d42447c85a793203 cc9012d299e0be2f', 'a site that is not switched on reads what it read before CVL-1030, plus the purchases');

  // And through the Answer module: whole UTC days, labelled as before, with nothing said about the site's days.
  const seen = recorder(), answers = createAnswers({ sample, live: createLive(seen) });
  const a = await answers.answer(`#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20`);
  assert.deepEqual([a.from, a.to], [Date.UTC(2026, 10, 14), Date.UTC(2026, 10, 21)], 'whole UTC days');
  assert.equal(a.days, null, 'no site days');
  assert.equal(plain(a).days, null);
  assert.equal(a.buckets[0].full, 'Sat 14 Nov');
  assert.equal(sha(seen.sql[0]), sha(db.sql[0]), 'the same read as before');
  await answers.answer(`#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20&m=visits`);
  assert.equal(seen.asked.length, 1, 'the site is asked once a minute whether it is switched on, not on every answer');
}

// [removed when published: a note that named a real site or a private business detail]
const dubai = (d1, n) => Array.from({ length: 2 * n + 1 }, (_, i) => Date.parse(`${d1}T00:00:00Z`) - 4 * H + (i - 2 * n) * D);
const ON = { zone: 'Asia/Dubai', d1: '2026-11-21', fresh: true, through_ok: true, edges: dubai('2026-11-21', 7) };
const ask = async (state, waiting, more = '', range = '7d') => {
  const db = recorder(state, waiting), answers = createAnswers({ sample, live: createLive(db) });
  return { db, a: await answers.answer(`#/workbench?src=live&ws=${WS}&range=${range}&to=2026-11-20${more}`) };
};
{
  // Every day built, no mark waiting: the day tables answer, and only they.
  const { db, a } = await ask(ON, []);
  assert.deepEqual(a.days, { zone: 'Asia/Dubai', source: 'day tables', why: null });
  assert.deepEqual([a.from, a.to], [ON.edges[7], ON.edges[14]], 'the window is the site\'s own seven days');
  assert.equal(a.from, Date.parse('2026-11-13T20:00:00Z'), 'which start at the site\'s midnight');
  assert.match(db.sql[0], /from wb_visitor_day where workspace_id = '0{8}-[^']+' and day >= '2026-11-14'::date and day < '2026-11-21'::date/);
  assert.doesNotMatch(db.sql[0], /from sessions/, 'no visit is read: the sources never mix in one answer');
  assert.deepEqual(a.buckets.map((b) => b.from), ON.edges.slice(7, 14), 'one bucket per site day');
  assert.equal(a.buckets[0].full, 'Sat 14 Nov', 'named by the site\'s date, not the UTC date of its first moment (13 Nov, 20:00)');
  assert.match(db.asked[1], /q\.day >= '2026-11-14'::date - 1 and q\.day <= '2026-11-21'::date/, 'marks are looked for on the days of the question');
  assert.deepEqual(plain(a).days, a.days, 'the terminal is told the same');
  assert.match(tableText(a, '\t'), /\t2026-11-14 to 2026-11-20 \(Asia\/Dubai\)\n/, 'a copied table names the site\'s days and its zone');
  assert.deepEqual([F.dayIso(a.from), F.dayIso(a.from, 'Asia/Dubai'), F.dayIso(a.to - 1, 'Asia/Dubai')], ['2026-11-13', '2026-11-14', '2026-11-20'], 'a day is named in the site\'s zone, not by the UTC date of its first moment');
  assert.match(db.asked[0], /least\(\(now\(\) at time zone z\.zone\)::date, '2026-11-20'::date \+ 1\)[\s\S]*where st\.workspace_id = '0{8}-/, 'the site is asked for its own days, ending on the fixed day');
  assert.equal(db.asked.length, 2, 'two small reads: the state, then the days that wait');

  // The clock. The state read takes the database's own time, unless the workbench is given a moment to take as now. A
  // check gives one (check-days-pg.mjs), so whether a job's mark is fresh does not depend on the hour the check runs at.
  assert.match(db.asked[0], /st\.through > now\(\) - interval '6 hours' as fresh[\s\S]*\(now\(\) at time zone z\.zone\)::date/, 'the workbench itself asks the database for the time');
  const pinned = recorder(ON, []), AT = "'2026-11-20T08:00:00.000Z'::timestamptz";
  await createAnswers({ sample, live: createLive(pinned, { now: Date.parse('2026-11-20T08:00:00Z') }) }).answer(`#/workbench?src=live&ws=${WS}&range=7d`);
  assert.ok(pinned.asked[0].includes(`st.through > ${AT} - interval '6 hours' as fresh`), 'a given moment is the one a mark\'s age is counted from');
  assert.ok(pinned.asked[0].includes(`(${AT} at time zone z.zone)::date as d1`), 'and the one today is taken from');
  assert.doesNotMatch(pinned.asked[0], /now\(\)/, 'the database\'s clock is then not asked at all');

  // A mark waits for two of the days: those two come from visits, the other five from the day tables, and it says so.
  const two = await ask(ON, ['2026-11-18', '2026-11-19']);
  assert.deepEqual(two.a.days, { zone: 'Asia/Dubai', source: 'day tables and visits', why: '2 days are not built yet, so those were read from visits and the rest from the day tables' });
  assert.match(two.db.sql[0], /from wb_visitor_day where workspace_id = '[^']+' and day >= '2026-11-14'::date and day < '2026-11-21'::date and day <> all\(array\['2026-11-18', '2026-11-19'\]::date\[\]\)\s+union all\s+select visitor_id/, 'the built days from the day tables');
  assert.match(two.db.sql[0], /from sessions where workspace_id = '[^']+' and started_at >= \('2026-11-18'::date::timestamp at time zone 'Asia\/Dubai'\) and started_at < \('2026-11-20'::date::timestamp at time zone 'Asia\/Dubai'\)[\s\S]{0,120}and \(started_at at time zone 'Asia\/Dubai'\)::date = any\(array\['2026-11-18', '2026-11-19'\]::date\[\]\)/, 'only the waiting days from visits');
  // Every day waits: the whole answer comes from visits, with the same days, and says why.
  const all7 = await ask(ON, ['2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20']);
  assert.deepEqual(all7.a.days, { zone: 'Asia/Dubai', source: 'visits', why: '7 days are not built yet, so this was read from visits' });
  assert.doesNotMatch(all7.db.sql[0], /wb_visitor_day/, 'the day tables are not read at all');
  const with7 = await ask(ON, ['2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'], '&cmp=1');
  assert.equal(with7.a.days.source, 'day tables and visits', 'with the period before, those seven days are half of what is asked: the rest is built');
  // A switched-on site reads the visitor records only for is_new too.
  assert.doesNotMatch((await ask(ON, [])).db.sql[0], /visitors/, 'switched on: plain totals do not read visitors');
  assert.match((await ask(ON, [], '&g=is_new')).db.sql[0], /left join visitors v on v\.id = r\.visitor_id/, 'switched on: a group by is_new does');
  // CVL-1057: the day tables hold no browser or OS, so a question that uses either is read from visits and says so, even
  // when every day is built and the days were already worked out for another question (the window is kept a minute).
  { const db = recorder(ON, []), answers = createAnswers({ sample, live: createLive(db) }), url = `#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20`;
    const first = await answers.answer(url), br = await answers.answer(`${url}&g=browser`);
    assert.deepEqual([first.days.source, br.days], ['day tables', { zone: 'Asia/Dubai', source: 'visits', why: 'browser and OS are read from visits' }]);
    assert.doesNotMatch(db.sql[1], /wb_visitor_day/, 'the day tables are not read for it');
    assert.match(db.sql[1], /from sessions where workspace_id = '[^']+' and started_at >= \('2026-11-14'::date::timestamp at time zone 'Asia\/Dubai'\)/, 'its own days, from visits');
    assert.match(db.sql[1], /entry_path', 'country', 'city'|entry_path, country, city, entry_browser, entry_os\) as fst/, 'with the browser and OS of each visit');
    await answers.values(`${url}&f=device:not:Tablet`, 'os');
    assert.doesNotMatch(db.sql.at(-1), /wb_visitor_day/, 'nor for the values of os');
    assert.match(db.sql.at(-1), /entry_browser, entry_os\) as fst/); }
  assert.match(all7.db.sql[0], /from sessions where workspace_id = '[^']+' and started_at >= \('2026-11-14'::date::timestamp at time zone 'Asia\/Dubai'\) and started_at < \('2026-11-21'::date::timestamp at time zone 'Asia\/Dubai'\)/);
  assert.deepEqual([two.a.from, two.a.to, two.a.buckets[0].full], [a.from, a.to, a.buckets[0].full], 'the same days as the day tables would give');
  assert.equal((await ask(ON, ['2026-11-18'])).a.days.why, '1 day is not built yet, so those were read from visits and the rest from the day tables');

  // CVL-994 (Orch, 1 Dec): the page reads cover the question's own days, as the roll-up does. A +4 site's seven days
  // begin at 20:00 UTC. A +5:30 site's do not begin on a whole hour, which the hourly roll-ups cannot serve: those read
  // whole UTC days and say so. A site that is not switched on reads whole UTC days, as before.
  {
    const { createHeat } = await import('./heat.js'), { parse } = await import('./state.js');
    const KOL = { ...ON, zone: 'Asia/Kolkata', edges: Array.from({ length: 15 }, (_, i) => Date.parse('2026-11-21T00:00:00Z') - 5.5 * H + (i - 14) * D) };
    const pageDb = (state) => { const r = recorder(state, []); return { r, query: async (q) => (/wb_visitor_day/.test(q) ? r.query(q)
      : (r.sql.push(q), { rows: [{ pages: [], hosts: [], heat: { elements: [] }, reach: { opened: 0, no_depth: 0, reached: [] }, rec: { looked: 0, ids: [] } }], ms: 1 })) }; };
    const view = parse(`#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20`);
    for (const [label, state, zone, from, note] of [['a +4 site', ON, 'Asia/Dubai', '2026-11-13T20:00:00.000Z', null],
      ['a +5:30 site', KOL, 'UTC', '2026-11-14T00:00:00.000Z', "The site's days (Asia/Kolkata) do not begin on a whole hour of UTC, so these are whole UTC days."],
      ['a site not switched on', null, 'UTC', '2026-11-14T00:00:00.000Z', null]]) {
      const db = pageDb(state), lv = createLive(db), heat = createHeat(db, lv.window, lv.windowFor);
      const got = [await heat.pages(view), await heat.friction(view), await heat.outbound(view), await heat.clicks(view, { path: '/' }), await heat.scroll(view, { path: '/' })];
      assert.deepEqual(got.map((x) => [x.zone, x.zone_note]), got.map(() => [zone, note]), `${label}: each page read names the zone it used`);
      assert.deepEqual(got.slice(0, 4).map((x) => new Date(x.from).toISOString()), [from, from, from, from], `${label}: from its first midnight`);
      assert.ok(db.r.sql.slice(0, 4).every((q) => q.includes(`hour >= ('${from}'::timestamptz at time zone 'UTC')`)), `${label}: the hourly roll-ups are read from that hour`);
      assert.equal(new Date(got[4].to).toISOString(), new Date(Date.parse(from) + 7 * D).toISOString(), `${label}: scroll ends where the last day does`);
    }
  }

  // The job has not passed the end of the newest day yet: that day is not built.
  assert.equal((await ask({ ...ON, through_ok: false }, [])).a.days.why, '1 day is not built yet, so those were read from visits and the rest from the day tables');
  assert.equal((await ask({ ...ON, through_ok: false }, ['2026-11-20', '2026-11-15'])).a.days.why, '2 days are not built yet, so those were read from visits and the rest from the day tables', 'a day that waits twice is one day');

  // The job has stopped (a switch-off leaves the rows where they are) or the site's zone has changed: the tables are not trusted.
  const stale = await ask({ ...ON, fresh: false }, []);
  assert.deepEqual(stale.a.days, { zone: 'Asia/Dubai', source: 'visits', why: 'the day tables are not up to date, so this was read from visits' });
  assert.doesNotMatch(stale.db.sql[0], /wb_visitor_day/);
  assert.equal(stale.db.asked.length, 1, 'and the queue is not asked');

  // The queue cannot be read (the reader's grant is migration 0609): which days wait is unknown, so visits.
  assert.deepEqual((await ask(ON, 'denied')).a.days, { zone: 'Asia/Dubai', source: 'visits', why: 'the workbench cannot see which days are built, so this was read from visits' });

  // The state itself cannot be read: the answer fails with that error. It does not guess UTC days, which on a switched-on
  // site would be other days without saying so.
  const down = recorder('fails');
  await assert.rejects(createAnswers({ sample, live: createLive(down) }).answer(`#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20`), { message: 'the state read failed' }, 'a failed state read fails the answer');
  assert.deepEqual([down.asked.length, down.sql.length], [1, 0], 'and no site data is read');

  // Hours cannot come from a table of days: visits, over the same window.
  const hour = await ask(ON, [], '&grain=hour');
  assert.deepEqual(hour.a.days, { zone: 'Asia/Dubai', source: 'visits', why: 'hours are read from visits' });
  assert.deepEqual([hour.a.from, hour.a.to, hour.a.buckets.length], [a.from, a.to, 168]);
  assert.doesNotMatch(hour.db.sql[0], /wb_visitor_day/);
  assert.equal(hour.a.buckets[0].full, 'Sat 14 Nov, 00:00', 'hours are the site\'s clock');
  assert.equal(hour.db.asked.length, 1, 'and the queue is not asked');

  // With the period before, that period must be built too, and it is the seven site days before.
  const cmp = await ask(ON, [], '&cmp=1');
  assert.match(cmp.db.asked[1], /q\.day >= '2026-11-07'::date - 1/, 'marks are looked for on the period before as well');
  assert.match(cmp.db.sql[0], /sb as \(select [\s\S]*?from wb_visitor_day where [^)]*day >= '2026-11-07'::date and day < '2026-11-14'::date/);
  assert.equal(cmp.a.buckets[0].was, 'Sat 7 Nov');
  assert.equal(plain(cmp.a).before_from, new Date(ON.edges[0]).toISOString(), 'the period before starts at the site\'s midnight');

  // Which days a question means is kept for a minute, per grain and per comparison: hours after days are still read
  // from visits, and a mark on the period before is still seen when the comparison is switched on.
  {
    const db = recorder(ON, []), answers = createAnswers({ sample, live: createLive(db) }), q = `#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20`;
    assert.equal((await answers.answer(q)).days.source, 'day tables');
    assert.equal((await answers.answer(`${q}&grain=hour`)).days.why, 'hours are read from visits');
    await answers.answer(`${q}&cmp=1`);
    assert.equal(db.asked.filter((x) => /wb_visitor_day_dirty/.test(x)).length, 2, 'the days that wait are asked again for the period before');
    await answers.answer(`${q}&cmp=1&m=visits&sort=visits.asc`);
    assert.equal(db.asked.length, 5, 'and a measure or a sort asks nothing');
  }

  // Weeks are seven site days.
  const wk = await ask({ ...ON, edges: dubai('2026-11-21', 14) }, [], '&grain=week', '14d');
  assert.deepEqual(wk.a.buckets.map((b) => b.full), ['7 Nov to 13 Nov', '14 Nov to 20 Nov']);
  assert.match(wk.db.sql[0], /\(\(s\.day - '2026-11-07'::date\) \/ 7\)::int as b/);

  // An open number on one day: the people of that site day, from either source, latest first with a fixed order for ties.
  const open = `&open=1&ot=${ON.edges[9]}-${ON.edges[10]}&ow=converted`;
  const byDay = /from s where day >= \('2026-11-15T20:00:00\.000Z'::timestamptz at time zone 'Asia\/Dubai'\)::date and day < \('2026-11-16T20:00:00\.000Z'::timestamptz at time zone 'Asia\/Dubai'\)::date and converted\)/;
  // A waiting day is read from visits beside the built ones, and its rows carry their site day, so the pick is by day.
  const picks = [[ON, [], /from wb_visitor_day /, byDay], [ON, ['2026-11-16'], /from wb_visitor_day [\s\S]*union all[\s\S]*from sessions /, byDay],
    [{ ...ON, fresh: false }, [], /from sessions /, /from s where started_at >= '2026-11-15T20:00:00\.000Z'::timestamptz and started_at < '2026-11-16T20:00:00\.000Z'::timestamptz and converted\)/]];
  for (const [state, waiting, from, pick] of picks) {
    const o = await ask(state, waiting, open);
    assert.equal(o.db.sql.length, 1, 'one read');
    assert.match(o.db.sql[0], from);
    assert.match(o.db.sql[0], pick);
    assert.match(o.db.sql[0], /order by last_seen desc, visitor_id limit 50/);
  }
  // An open hour under a chart of days (the grain was changed with the list open): a table of days cannot pick an hour,
  // so the list alone is read from visits, in a read of its own. The numbers of the answer still come from the day tables.
  // The hour here is the first of its day: it begins at the site's midnight and is still not a whole day.
  const hr = await ask(ON, [], `&open=1&ot=${ON.edges[9]}-${ON.edges[9] + H}`);
  assert.equal(hr.a.days.source, 'day tables');
  assert.equal(hr.db.sql.length, 2, 'two reads');
  assert.match(hr.db.sql[0], /from wb_visitor_day /); assert.doesNotMatch(hr.db.sql[0], /from sessions|'drill', \(select/);
  assert.match(hr.db.sql[1], /from sessions /); assert.doesNotMatch(hr.db.sql[1], /wb_visitor_day/);
  assert.match(hr.db.sql[1], /from s where started_at >= '2026-11-15T20:00:00\.000Z'::timestamptz and started_at < '2026-11-15T21:00:00\.000Z'::timestamptz\)/);

  // One person's page on such a site: the visits of the site's days, and a crash is an error, as in the list beside it.
  const page = recorder(ON, []);
  await createAnswers({ sample, live: createLive(page) }).story(`#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20`, '00000000-0000-4000-8000-00000000000a');
  assert.match(page.sql[0], /coalesce\(crashed or had_exception, false\) as had_exception, [\s\S]*started_at >= '2026-11-13T20:00:00\.000Z'::timestamptz and started_at < '2026-11-20T20:00:00\.000Z'::timestamptz/);

  // A day with a clock change is one bucket, 25 hours long.
  const ny = (d) => Date.parse(`${d}T00:00:00Z`) + (d < '2026-11-02' ? 4 : 5) * H; // midnight in New York: UTC-4 until 1 Nov, UTC-5 after
  const edges = Array.from({ length: 15 }, (_, i) => ny(new Date(Date.UTC(2026, 9, 21 + i)).toISOString().slice(0, 10))); // 21 Oct to 4 Nov
  const dst = await ask({ zone: 'America/New_York', d1: '2026-11-04', fresh: true, through_ok: true, edges }, []);
  const sun = dst.a.buckets.find((b) => b.full === 'Sun 1 Nov');
  assert.equal(sun.to - sun.from, 25 * H, 'the day the clocks go back');
  assert.deepEqual(dst.a.buckets.map((b) => b.full), ['Wed 28 Oct', 'Thu 29 Oct', 'Fri 30 Oct', 'Sat 31 Oct', 'Sun 1 Nov', 'Mon 2 Nov', 'Tue 3 Nov']);
  assert.match(tableText(dst.a, '\t'), /\t2026-10-28 to 2026-11-03 \(America\/New_York\)\n/, 'west of UTC the last day is still the site\'s (its last moment is 4 Nov in UTC)');
}

// 3. The workbench itself: its server and its terminal, with a stand-in for the database's API on this machine (as in
// [removed when published: a note that named a real site or a private business detail]
{
  const { spawn, execFile } = await import('node:child_process'), { createServer } = await import('node:http'), { mkdtempSync } = await import('node:fs');
  const PORT = sparePort(process.env.WB_CHECK_PORT, 3199) + 2, HOME = mkdtempSync(`${(await import('node:os')).tmpdir()}/wb-check-days-`);
  const d1 = new Date(Date.now() + 4 * H).toISOString().slice(0, 10), on = (t) => F.dateLong(Date.parse(`${t}T12:00:00Z`)); // [removed when published: a note that named a real site or a private business detail]
  let waiting = [];
  const api = createServer((req, res) => {
    let sent = '';
    req.on('data', (c) => { sent += c; });
    req.on('end', () => {
      const sql = JSON.parse(sent).query, n = Number(/\(x\.d1 - (\d+)\)/.exec(sql)?.[1]) / 2;
      const rows = /from workspaces/.test(sql) ? [{ id: WS, name: 'Fernhill Bikes', site_url: 'https://fernhill.example' }]
        : /from wb_visitor_day_state/.test(sql) ? [{ ...ON, d1, edges: dubai(d1, n) }]
          : /from wb_visitor_day_dirty/.test(sql) ? waiting.map((d) => ({ d })) : [empty(sql)];
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rows));
    });
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const env = { ...process.env, PORT, HOME, WB_NO_LIVE: '1', WB_CHECK_DB: `http://127.0.0.1:${api.address().port}` };
  const server = spawn(process.execPath, ['serve.mjs'], { cwd: import.meta.dirname, env });
  try {
    await new Promise((resolve) => server.stdout.once('data', resolve));
    const wb = (...args) => new Promise((resolve) => execFile(process.execPath, ['wb.mjs', ...args], { cwd: import.meta.dirname, env: { ...env, WB_URL: `http://127.0.0.1:${PORT}` }, encoding: 'utf8' }, (err, out, errs) => resolve(out + errs)));
    const got = await (await fetch(`http://127.0.0.1:${PORT}/api/answer?question=${encodeURIComponent(`#/workbench?src=live&ws=${WS}&range=7d`)}`)).json();
    assert.deepEqual([got.days, got.from], [{ zone: 'Asia/Dubai', source: 'day tables', why: null }, new Date(dubai(d1, 7)[7]).toISOString()], 'the API answer carries the days');
    assert.match(await wb('site', 'Fernhill Bikes'), new RegExp(`\\[LIVE data, Fernhill Bikes\\]\\nDays are the site's, Asia/Dubai: ${on(dayPlus(d1, -7))} to ${on(dayPlus(d1, -1))}\\. Read from the day tables\\.\\n`), 'the terminal says whose days, which, and where they were read');
    waiting = [dayPlus(d1, -2)];
    assert.match(await wb('range', '3d'), new RegExp(`\\nDays are the site's, Asia/Dubai: ${on(dayPlus(d1, -3))} to ${on(dayPlus(d1, -1))}\\. 1 day is not built yet, so those were read from visits and the rest from the day tables\\.\\n`), 'and why, when it was the slower way');
    assert.match(await wb('compare', 'on'), new RegExp(`\\nBefore \\(${on(dayPlus(d1, -6))} to ${on(dayPlus(d1, -4))}\\): `), 'the period before is named by the site\'s dates');
    assert.match(await wb('funnel', 'page:/', 'page:/pricing'), new RegExp(`^Funnel on 0 users \\(live, Fernhill Bikes\\), ${dayPlus(d1, -3)} to ${dayPlus(d1, -1)} Asia/Dubai\\n`), 'a funnel names them too');
    assert.match(await wb('save', 'Three days', 'kept'), new RegExp(`\\n  ${dayPlus(d1, -3)} to ${dayPlus(d1, -1)}: 0 users`), 'and a saved analysis records the site\'s dates');
  } finally {
    server.kill();
    api.close();
  }
}

if (process.env.WB_CHECK_PG_URL) await (await import('./check-days-pg.mjs')).run(process.env.WB_CHECK_PG_URL);
console.log(`ok: site days: an unswitched site reads as before; a switched-on site reads its own days from the day tables, from visits for the days that wait, or wholly from visits, and the server and the terminal say which${process.env.WB_CHECK_PG_URL ? '; both agree on Postgres' : ' (the Postgres half was not run: no WB_CHECK_PG_URL)'}`);
