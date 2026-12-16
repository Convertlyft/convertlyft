// CVL-1030, the Postgres half of check-days.mjs. On a throwaway local database, with the product's own function filling
// the day tables (check-days-0606.sql), a switched-on site's answers are the same whether they are read from the day
// tables or from visits: counts, groups, the period before, weeks, the users behind a number and their order, a field's
// values, a funnel's people. The site is in New York and the days span the night the clocks go back (1 Nov 2026).
// Everything is read through the workbench's own door, as a role that holds exactly what workbench_reader holds.
// Run: WB_CHECK_PG_URL=postgres://postgres:x@127.0.0.1:55439/postgres node check-days.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLive } from './live.js';
import { createAnswers, plain } from './answer.js';
import { createSample } from './sample.js';

// The check's clock: 03:00 in New York on 20 Nov 2026, three hours after the site's midnight. The workbench is given
// this moment as now and every job mark is set from it, so no step depends on the hour the check runs at.
const NOW = Date.parse('2026-11-20T08:00:00Z'), AT = `'${new Date(NOW).toISOString()}'::timestamptz`;
const PURCHASE_FUNNEL = '00000000-0000-4000-8000-0000000f0001', PURCHASE = '00000000-0000-4000-8000-0000000f0002';
const WS = '00000000-0000-4000-8000-000000000001', CRASHED = '00000000-0000-4000-8000-00000000c0de', ZONE = 'America/New_York', H = 36e5, DB = 'wb_check_days', READER = 'wb_check_days_reader';
const ny = (d) => Date.parse(`${d}T00:00:00Z`) + (d < '2026-11-02' ? 4 : 5) * H; // midnight in New York: UTC-4 until 1 Nov 2026, UTC-5 after
const sqlText = (v) => (v == null ? 'null' : typeof v === 'string' ? `'${v.replace(/'/g, "''")}'` : String(v));

/** About 900 visits of 60 people, 8 Oct to 9 Nov 2026, crowded around the site's midnights and the UTC ones, with every awkward value. */
function visits() {
  let seed = 20261101;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
  const pick = (list) => list[rnd(list.length)];
  const person = (i) => `00000000-0000-4000-8000-${String(i + 1000).padStart(12, '0')}`;
  const days = Array.from({ length: 33 }, (_, i) => new Date(Date.UTC(2026, 9, 8 + i)).toISOString().slice(0, 10));
  const near = [-3 * H, -30 * 60e3, -1000, 0, 1000, 30 * 60e3, 3 * H];
  const rows = [];
  for (let k = 0; k < 900; k++) {
    const d = pick(days), at = k % 3 === 0 ? ny(d) + pick(near) : k % 3 === 1 ? Date.parse(`${d}T00:00:00Z`) + pick(near) : Date.parse(`${d}T00:00:00Z`) + rnd(24 * 3600) * 1000;
    rows.push({ session_id: `s${String(k).padStart(4, '0')}`, visitor_id: k % 29 === 0 ? null : person(rnd(60)), started_at: at,
      last_at: k % 5 === 0 ? null : at + rnd(2 * 3600) * 1000, event_count: k % 7 === 0 ? null : 1 + rnd(30), engaged_ms: rnd(90000),
      converted: k % 9 === 0 ? null : rnd(6) === 0, crashed: k % 23 === 0 ? null : rnd(11) === 0, had_exception: k % 19 === 0 ? null : rnd(8) === 0,
      is_visit: k % 13 !== 0, likely_bot: rnd(10) === 0, is_internal: rnd(17) === 0,
      entry_channel: pick(['organic', 'paid', null]), entry_channel_detail: pick(['Organic search', 'Paid search', 'Direct', 'Email', null]), entry_device: pick(['Mobile', 'Desktop', 'Tablet', null]),
      entry_utm_source: pick(['google', 'news', null]), entry_utm_campaign: pick(['autumn', null]), entry_referring_domain: pick(['a.example', 'b.example', null]),
      entry_path: pick(['/', '/pricing', '/blog/one', null]), country: pick(['United States', 'Canada', null]), city: pick(['New York', 'Toronto', "O'Fallon", null]),
      // CVL-1057: by the visit's number, not the draw, so every other value is as it was. null: before recording began.
      entry_browser: ['chrome', 'safari', 'edge', 'firefox', 'opera', 'ios_webview', 'other', null][k % 8], entry_os: ['windows', 'macos', 'ios', 'android', 'linux', 'other', null][k % 7] });
  }
  // Two visits of one person that begin at the same moment: which is first, and which last, falls to the visit's id.
  for (const r of rows.filter((x) => x.visitor_id && x.is_visit && !x.likely_bot && !x.is_internal).slice(0, 40)) {
    rows.push({ ...r, session_id: `${r.session_id}t`, entry_channel_detail: r.entry_channel_detail === 'Direct' ? 'Email' : 'Direct', entry_path: '/tie', city: 'Tie Town' });
  }
  // One person whose only visit crashed without an exception: an error in the day tables, so an error everywhere on such a site.
  rows.push({ ...rows[0], session_id: 'crash-only', visitor_id: CRASHED, started_at: ny('2026-11-06') + 9 * H, last_at: null, converted: false, crashed: true, had_exception: false, is_visit: true, likely_bot: false, is_internal: false });
  const born = ['2026-09-01T00:00:00Z', '2026-10-25T00:30:00Z', '2026-10-25T03:59:59Z', '2026-10-25T04:00:00Z', '2026-10-11T03:59:59Z', '2026-10-11T04:00:00Z', '2026-11-01T05:30:00Z'];
  return { rows, people: [{ id: CRASHED, created_at: born[0] }, ...Array.from({ length: 60 }, (_, i) => ({ id: person(i), created_at: born[i % born.length] }))] };
}

export async function run(url) {
  // Before any connection: this check drops and creates a database of its own, so the server must be on this machine.
  // The address is read as the driver reads it (check-notes.mjs has the reasons).
  const at = (await import('pg-connection-string')).default.parse(url);
  if (/[?&]host(addr)?=/i.test(url) || !['127.0.0.1', 'localhost'].includes(at.host)) throw new Error('WB_CHECK_PG_URL must be a database on this machine: the check drops and creates a database and a role on it.');
  const pg = (await import('pg')).default, mine = (db, user = null) => { const u = new URL(url); u.pathname = `/${db}`; if (user) { u.username = user; u.password = 'x'; } return u.href; };
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`drop database if exists ${DB} with (force)`);
  await admin.query(`create database ${DB}`);
  const setup = new pg.Client({ connectionString: mine(DB) });
  await setup.connect();
  let door = null;
  try {
    const { rows, people } = visits(), cols = Object.keys(rows[0]);
    await setup.query(`
      create table workspaces (id uuid primary key, name text, site_url text, report_timezone text, secret text);
      create table visitors (id uuid primary key, workspace_id uuid, created_at timestamptz, email text);
      create table sessions (workspace_id uuid, session_id text, visitor_id uuid, started_at timestamptz, last_at timestamptz, event_count int, engaged_ms bigint,
        converted boolean, crashed boolean, had_exception boolean, is_visit boolean, likely_bot boolean, is_internal boolean, entry_channel text, entry_channel_detail text,
        entry_device text, entry_utm_source text, entry_utm_campaign text, entry_referring_domain text, entry_path text, country text, city text, entry_browser text, entry_os text);
      create table funnels (id uuid primary key, workspace_id uuid, kind text, created_at timestamptz);
      create table stages (id uuid primary key, funnel_id uuid, key text);
      create table events_v2 (id uuid default gen_random_uuid(), workspace_id uuid, session_id text, visitor_id uuid, occurred_at timestamptz, received_at timestamptz, event_key text, path text, stage_id uuid, is_internal boolean, properties jsonb);
      ${readFileSync(new URL('./check-revenue-0613.sql', import.meta.url), 'utf8')}
      ${readFileSync(new URL('./check-days-0606.sql', import.meta.url), 'utf8')}
      insert into workspaces values ('${WS}', 'Fernhill Bikes', 'https://fernhill.example', '${ZONE}', 'not for the reader');
      insert into visitors select (x->>'id')::uuid, '${WS}', (x->>'created_at')::timestamptz, 'a@b.example' from jsonb_array_elements(${sqlText(JSON.stringify(people))}::jsonb) x;
      insert into sessions (workspace_id, ${cols.join(', ')}) values ${rows.map((r) => `('${WS}', ${cols.map((c) => (c.endsWith('_at') && r[c] != null ? `'${new Date(r[c]).toISOString()}'` : sqlText(r[c]))).join(', ')})`).join(',\n')};
      insert into events_v2 (workspace_id, session_id, visitor_id, occurred_at, received_at, event_key, path, is_internal)
        select workspace_id, session_id, visitor_id, started_at, started_at, 'pageview', entry_path, false from sessions where visitor_id is not null;
      -- CVL-994 B4: purchases of the site's purchase stage, some minutes into converted visits (a few past the site's midnight
      -- or in an internal or bot visit), so revenue is held equal between the two sources too.
      insert into funnels values ('${PURCHASE_FUNNEL}', '${WS}', 'stage_model', '2026-01-01');
      insert into stages values ('${PURCHASE}', '${PURCHASE_FUNNEL}', 'purchase');
      insert into events_v2 (workspace_id, session_id, visitor_id, occurred_at, received_at, event_key, stage_id, is_internal, properties)
        select workspace_id, session_id, visitor_id, started_at + interval '7 minutes', started_at + interval '7 minutes', 'purchase', '${PURCHASE}', coalesce(is_internal, false),
          jsonb_build_object('revenue', 10 + length(session_id) * 3 + (ascii(right(session_id, 1)) % 40), 'currency', case when right(session_id, 1) = '7' then 'CAD' else 'USD' end)
        from sessions where converted and visitor_id is not null;
      -- And one by a person with no visit at all (a purchase the tracker saw without its visit): it is in the site's total only.
      insert into events_v2 (workspace_id, session_id, visitor_id, occurred_at, received_at, event_key, stage_id, is_internal, properties)
        values ('${WS}', 'gone', '00000000-0000-4000-8000-0000000b0700', '2026-11-03T12:00:00Z', '2026-11-03T12:00:00Z', 'purchase', '${PURCHASE}', false, '{"revenue": 99, "currency": "USD"}');
      select wb_visitor_day_fix('${WS}', '${ZONE}', '2026-10-01', '2026-11-20');
      insert into wb_visitor_day_state (workspace_id, zone, through) values ('${WS}', '${ZONE}', ${AT});
      -- The reader of this check holds what workbench_reader holds on production (migrations 0603, 0604, 0606, 0607, 0609), and no more.
      drop role if exists ${READER}; create role ${READER} login password 'x';
      alter table wb_visitor_day enable row level security; alter table wb_visitor_day_state enable row level security; alter table wb_visitor_day_dirty enable row level security;
      create policy r on wb_visitor_day for select to ${READER} using (true); create policy r on wb_visitor_day_state for select to ${READER} using (true);
      create policy r on wb_visitor_day_dirty for select to ${READER} using (true);
      grant select on sessions, wb_visitor_day, wb_visitor_day_state to ${READER};
      grant select (id, name, site_url, report_timezone) on workspaces to ${READER}; grant select (id, workspace_id, created_at) on visitors to ${READER};
      grant select (workspace_id, session_id, visitor_id, occurred_at, received_at, event_key, path) on events_v2 to ${READER};
      grant select (workspace_id, day) on wb_visitor_day_dirty to ${READER};
      grant usage on schema operator to ${READER}; grant select on operator.event_props, operator.purchase_stage to ${READER};`);

    process.env.WORKBENCH_READER_DB_URL = mine(DB, READER);
    door = (await import('./db.js')).createDb({ via: 'login' });
    const live = createLive(door, { now: NOW }), base = `#/workbench?src=live&ws=${WS}&to=2026-11-07`;
    // Each question is answered afresh: nothing is kept between two asks here.
    const sample = createSample(), fresh = () => createAnswers({ sample, live: createLive(door, { now: NOW }) });
    const ask = (more = '&range=14d', page = 0) => fresh().answer(`${base}${more}`, page);
    const mark = (...utcDays) => setup.query(`delete from wb_visitor_day_dirty; ${utcDays.map((d) => `insert into wb_visitor_day_dirty (workspace_id, day) values ('${WS}', '${d}');`).join(' ')}`);
    // The as-of stamp (CVL-994 A5) says where and when each was read, which differ by design: the rest of it must not.
    const numbers = ({ days, ms, cached, ...rest }) => JSON.parse(JSON.stringify(rest, (k, v) => (k === 'ms' || k === 'cached' || k === 'read_from' || k === 'read_at' ? undefined : v)));

    // The days themselves, worked out by Postgres: fourteen New York days to 7 Nov, the fourteen before, one of them 25 hours long.
    await mark();
    const built = await ask();
    assert.deepEqual(built.days, { zone: ZONE, source: 'day tables', why: null });
    const edges = Array.from({ length: 29 }, (_, i) => ny(new Date(Date.UTC(2026, 9, 11 + i)).toISOString().slice(0, 10)));
    assert.deepEqual((await live.windowFor(built.view)).edges, edges, 'the edges are the site\'s midnights, in UTC-4 and then in UTC-5');
    assert.deepEqual([built.from, built.to, built.buckets.length], [edges[14], edges[28], 14]);
    const sun = built.buckets.find((b) => b.full === 'Sun 1 Nov');
    assert.equal(sun.to - sun.from, 25 * H);
    assert.ok(built.total.users > 30 && built.total.converted > 5 && built.timeUsers[7] > 5, 'there is something to compare, on the long day too');

    // The numbers themselves, counted here from the moments the days begin and end, so the two sources are not wrong together.
    const counted = async (lo, hi) => (await setup.query(`select count(distinct s.visitor_id)::int as users, count(*)::int as visits, coalesce(sum(s.event_count), 0)::int as events,
        (count(distinct s.visitor_id) filter (where s.converted))::int as converted, (count(distinct s.visitor_id) filter (where v.created_at >= $1))::int as born
      from sessions s join visitors v on v.id = s.visitor_id where s.is_visit and not s.likely_bot and not s.is_internal and s.started_at >= $1 and s.started_at < $2`, [new Date(lo), new Date(hi)])).rows[0];
    const now = await counted(edges[14], edges[28]), was = await counted(edges[0], edges[14]), cut = await ask('&range=14d&cmp=1&g=is_new');
    assert.deepEqual([cut.total.users, cut.total.visits, cut.total.events, cut.total.converted], [now.users, now.visits, now.events, now.converted], 'the fourteen days');
    assert.deepEqual([cut.prev.users, cut.prev.visits, cut.prev.events, cut.prev.converted], [was.users, was.visits, was.events, was.converted], 'the fourteen days before them');
    assert.equal(cut.table.find((r) => r.values[0] === 'New in this period').m.users, now.born, 'new means first seen since the site\'s midnight, not the UTC one');
    assert.ok(now.born > 0 && now.born < now.users && was.users > 30);

    // Which days wait. A mark names a UTC day, which in New York overlaps two site days.
    const why = async (utcDays, more) => { await mark(...utcDays); return (await ask(more)).days.why; };
    assert.equal(await why(['2026-10-30']), '2 days are not built yet, so those were read from visits and the rest from the day tables');
    assert.equal(await why(['2026-11-08']), '1 day is not built yet, so those were read from visits and the rest from the day tables', '7 Nov waits; 8 Nov is not asked for');
    assert.equal(await why(['2026-10-25']), '1 day is not built yet, so those were read from visits and the rest from the day tables', '25 Oct waits; 24 Oct is not asked for');
    assert.equal(await why(['2026-10-25'], '&range=14d&cmp=1'), '2 days are not built yet, so those were read from visits and the rest from the day tables', 'with the period before, 24 Oct is asked for');
    assert.equal(await why(['2026-11-09', '2026-10-24', '2026-10-10']), null, 'marks outside the days asked for do not count');
    assert.equal(await why(['2026-10-11'], '&range=14d&cmp=1'), '1 day is not built yet, so those were read from visits and the rest from the day tables', 'the first day of the period before (11 Oct) waits; 10 Oct is not asked for');
    assert.equal(await why(['2026-10-10'], '&range=14d&cmp=1'), null, 'a mark before the period before does not count');
    assert.equal(await why(['2026-10-30', '2026-10-30', '2026-10-31']), '3 days are not built yet, so those were read from visits and the rest from the day tables', 'a day marked twice is one day');

    // The same answer three ways. Each question is asked with every day built; with a mark waiting on its last two days,
    // which are then read from visits and the rest from the day tables (CVL-994 mixed read); and with the tables not
    // trusted at all (a stale job), so wholly from visits.
    const visitsOnly = async (more, page) => {
      await setup.query("update wb_visitor_day_state set through = through - interval '2 days'");
      try { return await ask(more, page); } finally { await setup.query(`update wb_visitor_day_state set through = ${AT}`); }
    };
    const both = async (label, more, page = 0) => {
      await mark(); const a = await ask(more, page), c = await visitsOnly(more, page);
      await mark('2026-11-07'); const b = await ask(more, page);
      assert.deepEqual([a.days.source, c.days.source], ['day tables', 'visits'], label);
      assert.ok(['day tables and visits', 'visits'].includes(b.days.source), `${label}: ${b.days.source}`);
      assert.deepEqual(numbers(a), numbers(c), `${label}: the day tables and visits give the same answer`);
      assert.deepEqual(numbers(b), numbers(c), `${label}: the day tables and visits mixed give the same answer`);
      return a;
    };
    // The mixed read matters where one person has visits on both sides: built days and days that wait (6-7 Nov).
    const across = (await setup.query(`select count(distinct a.visitor_id)::int n from sessions a join sessions b using (visitor_id)
      where a.started_at >= $1 and a.started_at < $2 and b.started_at >= $3 and b.started_at < $2`, [new Date(edges[14]), new Date(edges[28]), new Date(edges[26])])).rows[0].n;
    assert.ok(across > 3, `people with visits in built days and in waiting days: ${across}`);
    {
      await mark('2026-11-07'); const m = await ask('&range=14d&cmp=1');
      assert.deepEqual(m.days, { zone: ZONE, source: 'day tables and visits', why: '2 days are not built yet, so those were read from visits and the rest from the day tables' }, 'two days of 28 wait: only those come from visits');
      assert.equal(m.asOf.read_from, 'the day tables and the visit table');
      await mark();
    }
    const fourteen = await both('fourteen days', '&range=14d');
    // CVL-994 B4: revenue is in what the two sources agree on, in two currencies, with the purchases of uncounted visits apart.
    assert.deepEqual(fourteen.total.currencies, ['USD', 'CAD'], 'purchases in two currencies');
    assert.ok(fourteen.table.at(-1).gap && fourteen.table.at(-1).m.byCurrency.length > 0, 'and some made outside the counted visits');
    await both('with the period before', '&range=14d&cmp=1');
    for (const g of ['device', 'first_channel', 'last_channel', 'first_source', 'first_campaign', 'first_referrer', 'first_landing', 'country', 'city', 'is_new', 'visits_band', 'converted', 'hit_error']) await both(`grouped by ${g}`, `&range=14d&g=${g}&cmp=1`);
    await both('two groups and filters', '&range=14d&g=device&g=is_new&cmp=1&f=country:not:Canada&f=hit_error:is:No');
    await both('weeks', '&range=28d&grain=week&cmp=1');
    await both('two days', '&range=2d&cmp=1');
    // CVL-994 B4: each answer's rows and its row of the rest add up to its total, per currency, in amount and orders, for the
    // dates asked and for the period before, by weeks, days, one or two groups and hours (the review's identity probe).
    {
      const add = (m, list) => { for (const [c, v, n] of list || []) { const x = m.get(c) || [0, 0]; m.set(c, [Math.round((x[0] + v) * 100) / 100, x[1] + n]); } return m; };
      const per = (list) => JSON.stringify([...add(new Map(), list)].sort());
      const rows = (table, pick) => JSON.stringify([...table.reduce((m, r) => add(m, pick(r)?.byCurrency), new Map())].sort());
      for (const [label, more] of [['weeks', '&range=28d&grain=week&cmp=1'], ['days', '&range=14d&cmp=1'], ['one group', '&range=14d&g=device&cmp=1'],
        ['two groups', '&range=14d&g=device&g=is_new&cmp=1'], ['hours', '&range=1d'], ['hours, period before', '&range=1d&cmp=1']]) {
        await mark(); const a = await ask(more);
        assert.ok(a.total.byCurrency.length > 0, `${label}: there are purchases to add up`);
        assert.equal(rows(a.table, (r) => r.m), per(a.total.byCurrency), `${label}: the rows and the rest add up to the total`);
        if (more.includes('cmp=1')) assert.equal(rows(a.table, (r) => r.prev), per(a.prev.byCurrency), `${label}: and in the period before`);
      }
    }
    // A single day is drawn by the hour, so it is read from visits: its total is that day's row of the day tables.
    await mark();
    const one = await ask('&range=1d');
    assert.deepEqual([one.days.why, numbers(one).total], ['hours are read from visits', numbers(built).table.filter((r) => !r.gap).at(-1).m]);
    const day = `&range=14d&open=1&ot=${edges[21]}-${edges[22]}`; // Sun 1 Nov, the 25-hour day
    const list = await both('the users of the long day', day);
    assert.ok(list.drill.count > 5 && list.drill.rows.length === list.drill.count, 'a list worth comparing');
    assert.equal(list.drill.count, list.timeUsers[7], 'the list of a day is as long as that day\'s number');
    await both('those who converted that day', `${day}&ow=converted`);
    await both('the users of a week, second page', `&range=28d&grain=week&open=1&ot=${edges[14]}-${edges[21]}`, 50);
    await both('every user, latest first', '&range=28d&open=1');
    // New in this period, in a list that does not ask is_new (its own page's lookup): what the visitor records say.
    for (const more of ['&range=14d&open=1', '&range=28d&open=1&g=is_new']) {
      const all = await ask(more), ids = all.drill.rows.map((r) => r.id);
      const born = new Set((await setup.query('select id::text from visitors where id = any($1::uuid[]) and created_at >= $2', [ids, new Date(all.from)])).rows.map((r) => r.id));
      assert.deepEqual(all.drill.rows.map((r) => r.is_new), ids.map((id) => born.has(id)), `${more}: each listed person's is_new`);
      assert.ok(born.size > 0 && born.size < ids.length, `${more}: new and seen people both listed (${born.size} of ${ids.length})`);
    }
    // CVL-1057: browser and OS, from visits (the day tables hold neither), as each person's first visit in the days has
    // them, counted here straight from the visits; a visit with none is Not recorded.
    {
      const { FAMILY } = await import('./days.js');
      await mark();
      for (const k of ['browser', 'os']) {
        const a = await ask(`&range=14d&g=${k}`);
        assert.deepEqual(a.days, { zone: ZONE, source: 'visits', why: 'browser and OS are read from visits' }, `${k}: read from visits`);
        const truth = (await setup.query(`select entry_${k} as v, count(*)::int as n from (select distinct on (visitor_id) visitor_id, entry_${k} from sessions
            where is_visit and not likely_bot and not is_internal and visitor_id is not null and started_at >= $1 and started_at < $2 order by visitor_id, started_at, session_id) x group by 1`, [new Date(a.from), new Date(a.to)])).rows;
        const want = Object.fromEntries(truth.map((r) => [r.v == null ? 'Not recorded' : FAMILY[k][r.v], r.n]));
        assert.deepEqual(Object.fromEntries(a.table.filter((r) => !r.gap).map((r) => [r.values[0], r.m.users])), want, `${k}: each person's first visit, by name`);
        assert.ok(want['Not recorded'] > 0 && Object.keys(want).length > 4, `${k}: families and Not recorded both counted`);
        const v = await fresh().values(`${base}&range=14d`, k);
        assert.deepEqual(Object.fromEntries(v.values.map((x) => [x.value, x.n])), want, `${k}: its values`);
      }
      const safari = (await ask('&range=14d&g=browser')).table.find((r) => r.values[0] === 'Safari').m.users;
      assert.equal((await ask('&range=14d&g=os&f=browser:is:Safari')).total.users, safari, 'picked by browser: the same people as its row');
      assert.equal((await door.query('select entry_browser, entry_os from sessions limit 1')).rows.length, 1, 'the reader reads both columns (its grant on sessions is the table\'s, 0603)');
    }
    // CVL-994 (Orch, 1 Dec): asked without revenue (rev=0), the same people and figures, and no purchase is read: a reader
    // without the operator grants still answers it, and is refused only the question that asks for revenue.
    {
      await mark();
      const figs = (a) => [a.total, a.prev, a.table.filter((r) => !r.gap).map((r) => [r.values, r.m.users, r.m.visits, r.m.events, r.m.converted])].map((x) => JSON.stringify(x, (k, v) => (['byCurrency', 'currencies', 'revenue', 'currency', 'aov'].includes(k) ? undefined : v)));
      for (const more of ['&range=14d&cmp=1&g=device', '&range=28d&grain=week&f=hit_error:is:No']) {
        const wet = await ask(more), dry = await ask(`${more}&rev=0`);
        assert.deepEqual(figs(dry), figs(wet), `${more}: the same figures without revenue`);
        assert.deepEqual([wet.revenueRead, wet.currencies.length > 0, dry.revenueRead, dry.currencies], [true, true, false, []], `${more}: revenue read only when asked`);
      }
      await setup.query(`revoke usage on schema operator from ${READER}`);
      try {
        assert.equal((await ask('&range=14d&g=device&rev=0')).revenueRead, false, 'a reader without the operator grants answers a question without revenue');
        await assert.rejects(ask('&range=14d&g=device'), /permission denied for schema operator/, 'and only a question with revenue is refused');
      } finally { await setup.query(`grant usage on schema operator to ${READER}`); }
    }
    // CVL-994 (Orch, 1 Dec): the page reads (heat.js) cover the site's own days, as the roll-up does. Hourly rows sit an
    // [removed when published: a note that named a real site or a private business detail]
    // 1 to 7 Nov begin at 31 Oct 20:00 UTC and end at 7 Nov 20:00 UTC. Kolkata (+5:30) cannot be cut on whole hours: it
    // reads whole UTC days (1 Nov 00:00 to 8 Nov 00:00) and says so.
    {
      const { createHeat } = await import('./heat.js'), { parse } = await import('./state.js');
      const DUBAI = '00000000-0000-4000-8000-0000000000d4', KOLKATA = '00000000-0000-4000-8000-0000000000c5';
      const at = ['2026-10-31T19:00:00Z', '2026-10-31T20:00:00Z', '2026-11-01T00:00:00Z', '2026-11-07T19:00:00Z', '2026-11-07T20:00:00Z', '2026-11-08T00:00:00Z'], n = [1, 10, 100, 1000, 10000, 100000];
      await setup.query(`
        create table operator.heat_rollup (workspace_id uuid, grain text, k1 text, k2 text, k3 text, hour timestamp, n int, ids text[], ids_cut boolean);
        create table operator.outbound_hour (workspace_id uuid, path text, host text, hour timestamp, n int);
        grant select on operator.heat_rollup, operator.outbound_hour to ${READER};
        insert into workspaces values ('${DUBAI}', 'Dune Tiles', 'https://dune.example', 'Asia/Dubai', 'x'), ('${KOLKATA}', 'Kite Teas', 'https://kite.example', 'Asia/Kolkata', 'x');
        insert into wb_visitor_day_state (workspace_id, zone, through) values ('${DUBAI}', 'Asia/Dubai', ${AT}), ('${KOLKATA}', 'Asia/Kolkata', ${AT});
        ${[DUBAI, KOLKATA].flatMap((w) => at.map((h, i) => `insert into operator.heat_rollup values ('${w}', 'heat_sessions', '/', 'desktop', 'click', ('${h}'::timestamptz at time zone 'UTC'), ${n[i]}, null, false), ('${w}', 'friction', 'rageclick', '/', 'desktop', ('${h}'::timestamptz at time zone 'UTC'), ${n[i]}, null, false);
          insert into operator.outbound_hour values ('${w}', '/', 'x.example', ('${h}'::timestamptz at time zone 'UTC'), ${n[i]});`)).join('\n')}`);
      const lv = createLive(door, { now: NOW }), heat = createHeat(door, lv.window, lv.windowFor);
      for (const [label, ws, zone, sum] of [['Dubai (+4)', DUBAI, 'Asia/Dubai', 10 + 100 + 1000], ['Kolkata (+5:30)', KOLKATA, 'UTC', 100 + 1000 + 10000]]) {
        const view = parse(`#/workbench?src=live&ws=${ws}&range=7d&to=2026-11-07`);
        const p = await heat.pages(view), f = await heat.friction(view), o = await heat.outbound(view);
        assert.deepEqual([p.pages[0]?.clicks, f.pages[0]?.rage, o.hosts[0]?.clicks], [sum, sum, sum], `${label}: the hours of its days, and only those`);
        assert.deepEqual([p.zone, f.zone, o.zone], [zone, zone, zone], `${label}: and the answer names the zone used`);
      }
    }
    // The person whose visit crashed is listed with an error from both sources, and their own page says the same.
    const two = await both('the users of two days', '&range=2d&open=1');
    assert.equal(two.drill.rows.find((r) => r.id === CRASHED).error, true, 'a crash is an error in the list');
    assert.equal((await fresh().story(`${base}&range=2d`, CRASHED)).facts.find(([k]) => k === 'Hit an error')[1], 'Yes', 'and on the person\'s own page');

    // An open hour under a chart of days: the numbers from the day tables, the list from visits (two reads), and the
    // list is the one the hour chart gives.
    await mark();
    const hourOpen = `&open=1&ot=${edges[21] + 5 * H}-${edges[21] + 6 * H}`, under = await ask(`&range=7d${hourOpen}`), hours = await ask(`&range=7d&grain=hour${hourOpen}`);
    assert.deepEqual([under.days.source, hours.days.source], ['day tables', 'visits']);
    assert.deepEqual(numbers(under).drill, numbers(hours).drill, 'the users of an hour do not depend on the grain of the chart');
    assert.deepEqual(numbers(hours).total, numbers(await ask('&range=7d')).total, 'hours and days count the same people over the same window');
    assert.equal(hours.buckets.length, 7 * 24 + 1, 'a week with the long day has 169 hours');
    // The period before a week with the long day is an hour shorter: it begins at its own first midnight (25 Oct), and
    // its hours are counted from there.
    assert.equal(plain(await ask('&range=14d&cmp=1')).before_from, new Date(edges[0]).toISOString(), 'the fourteen days before begin at the site\'s midnight');
    const hoursCmp = await ask('&range=7d&grain=hour&cmp=1'), firstHours = [0, 1, 20, 23, 24, 167];
    assert.equal(hoursCmp.buckets[0].was, 'Sun 25 Oct, 00:00');
    const earlier = [];
    for (const i of firstHours) earlier.push(await counted(edges[14] + i * H, edges[14] + (i + 1) * H));
    assert.deepEqual(firstHours.map((i) => hoursCmp.table[i].prev.visits), earlier.map((c) => c.visits), 'each hour is set against the same hour of the week before');
    assert.ok(earlier[0].visits > 0 && earlier.some((c) => c.visits !== earlier[0].visits), 'and those hours differ, so a shift would show');

    // A field's values and a funnel's people.
    for (const field of ['city', 'first_landing', 'is_new', 'visits_band', 'hit_error', 'last_channel']) {
      await mark(); const a = await fresh().values(`${base}&range=14d&f=device:not:Tablet`, field);
      await mark('2026-11-07'); const b = await fresh().values(`${base}&range=14d&f=device:not:Tablet`, field);
      assert.deepEqual([a.values, a.count], [b.values, b.count], `the values of ${field}`);
      assert.ok(a.count > 1);
    }
    await mark(); const f1 = await fresh().funnel(`${base}&range=14d`, ['page:/', 'page:/pricing']);
    await mark('2026-11-07'); const f2 = await fresh().funnel(`${base}&range=14d`, ['page:/', 'page:/pricing']);
    assert.deepEqual([f1.days.source, f2.days.source, f1.users, f1.steps.map((s) => s.users)], ['day tables', 'day tables and visits', f2.users, f2.steps.map((s) => s.users)], 'a funnel runs on the same people');
    assert.ok(f1.steps[0].users > 5);

    // Controls. The comparison above reads the day tables: one changed row and the two answers differ.
    await setup.query(`update wb_visitor_day set visits = visits + 1 where (day, visitor_id) = (select day, visitor_id from wb_visitor_day where day = '2026-11-01' order by visitor_id limit 1)`);
    await assert.rejects(both('a changed row', '&range=14d'), /the day tables and visits give the same answer/);
    await setup.query(`select wb_visitor_day_fix('${WS}', '${ZONE}', '2026-11-01', '2026-11-01')`);
    await both('the row put right', '&range=14d');
    // And the site's days are not UTC days: the same question on whole UTC days counts other visits.
    await mark();
    await setup.query('alter table wb_visitor_day_state rename to wb_visitor_day_state_off; create table wb_visitor_day_state (like wb_visitor_day_state_off)');
    await setup.query(`alter table wb_visitor_day_state enable row level security; create policy r2 on wb_visitor_day_state for select to ${READER} using (true); grant select on wb_visitor_day_state to ${READER}`);
    const utc = await ask();
    assert.equal(utc.days, null, 'no state row: not switched on');
    assert.deepEqual([utc.from, utc.to], [Date.UTC(2026, 9, 25), Date.UTC(2026, 10, 8)], 'whole UTC days, as before');
    assert.notDeepEqual(numbers(utc).table.map((r) => r.m.visits), numbers(built).table.map((r) => r.m.visits), 'and they hold other visits than the site\'s days');
    await setup.query('drop table wb_visitor_day_state; alter table wb_visitor_day_state_off rename to wb_visitor_day_state');

    // The state row. A job that stopped, a zone that changed, a newest day the job has not passed, a site with no zone.
    const state = async (set, more) => { await setup.query(`update wb_visitor_day_state set ${set}`); const a = await ask(more); await setup.query(`update wb_visitor_day_state set zone = '${ZONE}', through = ${AT}`); return a; };
    assert.equal((await state(`through = ${AT} - interval '7 hours'`)).days.why, 'the day tables are not up to date, so this was read from visits');
    assert.equal((await state(`through = ${AT} - interval '5 hours'`)).days.why, null, 'a mark five hours old is the job\'s closed windows, not a stopped job');
    assert.deepEqual((await state("zone = 'UTC'")).days, { zone: ZONE, source: 'visits', why: 'the day tables are not up to date, so this was read from visits' }, 'built in another zone: the site\'s zone still names the days');
    // Yesterday, the site's, is built once the job has passed the site's last midnight: at that moment, not a second before.
    const midnight = `(((${AT} at time zone '${ZONE}')::date)::timestamp at time zone '${ZONE}')`;
    const yesterday = async (through) => { await setup.query(`update wb_visitor_day_state set through = ${through}, zone = '${ZONE}'`); return (await fresh().answer(`#/workbench?src=live&ws=${WS}&range=7d`)).days; };
    assert.deepEqual([(await yesterday(AT)).why, (await yesterday(midnight)).why], [null, null], 'the job has passed the site\'s last midnight');
    assert.equal((await yesterday(`${midnight} - interval '1 second'`)).why, '1 day is not built yet, so those were read from visits and the rest from the day tables', 'yesterday is built once the job has passed midnight');
    await setup.query(`update wb_visitor_day_state set through = ${AT}; update workspaces set report_timezone = null; update wb_visitor_day_state set zone = 'UTC'`);
    assert.equal((await ask()).days.zone, 'UTC', 'a switched-on site with no zone of its own counts UTC days, and says so');
    assert.equal(await why(['2026-10-24']), null, 'a UTC day is one site day there: a mark on 24 Oct is not 25 Oct');
    assert.equal(await why(['2026-10-25']), '1 day is not built yet, so those were read from visits and the rest from the day tables');
    // East of UTC a site's day begins on the UTC day before it, so a mark there counts.
    await setup.query("update workspaces set report_timezone = 'Asia/Dubai'; update wb_visitor_day_state set zone = 'Asia/Dubai'");
    assert.equal(await why(['2026-10-24']), '1 day is not built yet, so those were read from visits and the rest from the day tables', '25 Oct in Dubai begins at 20:00 UTC on 24 Oct');
    assert.equal(await why(['2026-11-07']), '1 day is not built yet, so those were read from visits and the rest from the day tables', '7 Nov waits; 8 Nov is not asked for');
    assert.equal(await why(['2026-11-08', '2026-10-23']), null);
    await setup.query(`update workspaces set report_timezone = '${ZONE}'; update wb_visitor_day_state set zone = '${ZONE}'`);
    await mark();

    // The reader's rights. With exactly its grants both small reads work (all of the above). Without the queue's two
    // columns (migration 0609 not applied) the answer is read from visits and says why; it does not fail.
    await setup.query(`revoke select (workspace_id, day) on wb_visitor_day_dirty from ${READER}`);
    assert.deepEqual((await ask()).days, { zone: ZONE, source: 'visits', why: 'the workbench cannot see which days are built, so this was read from visits' });
    await assert.rejects(door.query('select secret from workspaces'), /permission denied/, 'the check\'s reader is not a superuser');
  } finally {
    await door?.end?.();
    await setup.end();
    await admin.query(`drop database if exists ${DB} with (force)`);
    await admin.query(`drop role if exists ${READER}`);
    await admin.end();
  }
}
