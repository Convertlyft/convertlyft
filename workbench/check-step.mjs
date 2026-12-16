// CVL-994 A7: the furthest step on live data. A user's step is Converted when any visit in the period converted, else
// Started checkout or Added to cart by the site's own event keys (the product's names for them), else Looked only.
// Offline (always): step is a live field, and only a question that uses it reads the events (events_v2).
// On Postgres (WB_CHECK_PG_URL=postgres://…@127.0.0.1:…/postgres): every way of reading a site gives the same steps as a
// count made here from the rows themselves: a UTC site from visits, and a site with its own days from its day tables
// and from visits. Read through the workbench's own door, as a role holding what workbench_reader holds.
// Run: node check-step.mjs     (and with WB_CHECK_PG_URL for the Postgres half)
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LIVE_FIELDS, STEP_KEYS, createLive } from './live.js';
import { parse } from './state.js';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const STEPS = ['Looked only', 'Added to cart', 'Started checkout', 'Converted'];

await ok('step is a live field, with the product\'s own event keys', () => {
  assert.ok('step' in LIVE_FIELDS);
  assert.deepEqual(STEP_KEYS, { 1: ['add_to_cart', 'product_added_to_cart'], 2: ['begin_checkout', 'checkout_started', 'payment_info_submitted'] });
});

await ok('only a question that uses step reads the events', async () => {
  const seen = [];
  const db = { query: async (sql) => { seen.push(sql); return { rows: [{ answer: { in_range: 0, totals: [], time: [], groups: [], facet: null }, facet: { values: [], count: 0 }, drill: { count: 0, rows: [] } }], ms: 1 }; } };
  const live = createLive(db), win = { from: Date.UTC(2026, 10, 1), to: Date.UTC(2026, 10, 8), step: 864e5, count: 7 };
  const q = (more) => parse(`#/workbench?src=live&ws=00000000-0000-4000-8000-000000000001${more}`);
  const reads = async (fn) => { seen.length = 0; await fn().catch(() => {}); return seen.join('\n'); };
  assert.doesNotMatch(await reads(() => live.counts(q('&g=device'), win)), /events_v2/, 'a question without step');
  assert.match(await reads(() => live.counts(q('&g=step'), win)), /from events_v2/, 'grouped by step');
  assert.match(await reads(() => live.counts(q('&f=step:is:Started checkout'), win)), /from events_v2/, 'filtered by step');
  assert.match(await reads(() => live.values(q(''), win, 'step')), /from events_v2/, 'the values of step');
  assert.doesNotMatch(await reads(() => live.values(q(''), win, 'city')), /events_v2/, 'the values of another field');
});

if (process.env.WB_CHECK_PG_URL) await ok('on Postgres: every way of reading gives the steps counted from the rows', () => pgRun(process.env.WB_CHECK_PG_URL));
else console.log('  --  the Postgres half is skipped (set WB_CHECK_PG_URL to a database on this machine)');

console.log(`check-step: ${passed} checks passed`);

async function pgRun(url) {
  const at = (await import('pg-connection-string')).default.parse(url);
  if (/[?&]host(addr)?=/i.test(url) || !['127.0.0.1', 'localhost'].includes(at.host)) throw new Error('WB_CHECK_PG_URL must be a database on this machine.');
  const pg = (await import('pg')).default, DB = 'wb_check_step', READER = 'wb_check_step_reader';
  const mine = (db, user = null) => { const u = new URL(url); u.pathname = `/${db}`; if (user) { u.username = user; u.password = 'x'; } return u.href; };
  const UTC_WS = '00000000-0000-4000-8000-0000000000a1', NY_WS = '00000000-0000-4000-8000-0000000000a2', ZONE = 'America/New_York';
  const NOW = Date.parse('2026-11-20T08:00:00Z');
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`drop database if exists ${DB} with (force)`);
  await admin.query(`create database ${DB}`);
  const setup = new pg.Client({ connectionString: mine(DB) });
  await setup.connect();
  let door = null;
  try {
    // 40 people, 1–3 visits each in 1–14 Nov 2026; some add to cart, some start checkout, some convert; one bot visit
    // with a checkout event (its visitor is real elsewhere), events outside the days, and keys that mean nothing here.
    let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const person = (i) => `00000000-0000-4000-8000-${String(2000 + i).padStart(12, '0')}`;
    const sessions = [], events = [];
    for (let i = 0; i < 40; i++) {
      for (let v = 0, n = 1 + rnd(3); v < n; v++) {
        const t = Date.UTC(2026, 10, 1 + rnd(14), rnd(24), rnd(60)), sid = `p${i}v${v}`, bot = i === 7 && v === 0;
        sessions.push({ session_id: sid, visitor_id: person(i), started_at: t, converted: !bot && rnd(9) === 0, likely_bot: bot });
        events.push({ sid, vid: person(i), at: t, key: 'pageview' });
        const r = rnd(10);
        if (r < 3) events.push({ sid, vid: person(i), at: t + 60e3, key: pickKey(1, rnd) });
        if (r < 1 || bot) events.push({ sid, vid: person(i), at: t + 120e3, key: pickKey(2, rnd) });
        if (r === 9) events.push({ sid, vid: person(i), at: t + 60e3, key: 'newsletter_signup' });
      }
      if (i % 11 === 0) events.push({ sid: 'late', vid: person(i), at: Date.UTC(2026, 10, 18), key: 'begin_checkout' }); // after the days asked
    }
    // At the edges of the days asked (4–10 Nov): a checkout at 02:00 UTC on 11 Nov is inside New York's 10 Nov, not UTC's;
    // a cart at 04:00 UTC on 4 Nov is inside UTC's 4 Nov, not New York's; a cart that happened late on 3 Nov but was
    // received on 4 Nov is in neither; a checkout late on 10 Nov received the next morning, after the days end in UTC and
    // in New York, is in both (the read allows a day for events that arrive late); and a cart from a device whose clock runs
    // ahead (it says 06:00 UTC on 4 Nov, received at 23:00 UTC on 3 Nov, before the days begin in either) is in both too. Each belongs to someone with one plain visit on 6 Nov.
    for (const [i, at, rec, key] of [[40, Date.UTC(2026, 10, 11, 2), null, 'begin_checkout'], [41, Date.UTC(2026, 10, 4, 4), Date.UTC(2026, 10, 4, 6), 'add_to_cart'],
      [42, Date.UTC(2026, 10, 3, 23), Date.UTC(2026, 10, 4, 0, 10), 'add_to_cart'], [43, Date.UTC(2026, 10, 10, 22), Date.UTC(2026, 10, 11, 9), 'begin_checkout'],
      [44, Date.UTC(2026, 10, 4, 6), Date.UTC(2026, 10, 3, 23), 'add_to_cart']]) {
      sessions.push({ session_id: `edge${i}`, visitor_id: person(i), started_at: Date.UTC(2026, 10, 6, 12), converted: false, likely_bot: false });
      events.push({ sid: `edge${i}`, vid: person(i), at, rec, key });
    }
    const lit = (v) => (v == null ? 'null' : typeof v === 'string' ? `'${v}'` : String(v));
    const iso = (t) => `'${new Date(t).toISOString()}'`;
    await setup.query(`
      create table workspaces (id uuid primary key, name text, site_url text, report_timezone text, secret text);
      create table visitors (id uuid primary key, workspace_id uuid, created_at timestamptz, email text);
      create table sessions (workspace_id uuid, session_id text, visitor_id uuid, started_at timestamptz, last_at timestamptz, event_count int, engaged_ms bigint,
        converted boolean, crashed boolean, had_exception boolean, is_visit boolean, likely_bot boolean, is_internal boolean, entry_channel text, entry_channel_detail text,
        entry_device text, entry_utm_source text, entry_utm_campaign text, entry_referring_domain text, entry_path text, country text, city text);
      -- CVL-994 B4: the live counts read revenue through 0613's views (check-revenue-0613.sql), as production does.
      create table funnels (id uuid primary key, workspace_id uuid, kind text, created_at timestamptz);
      create table stages (id uuid primary key, funnel_id uuid, key text);
      create table events_v2 (id uuid default gen_random_uuid(), workspace_id uuid, session_id text, visitor_id uuid, occurred_at timestamptz, received_at timestamptz, event_key text, path text, stage_id uuid, is_internal boolean, properties jsonb);
      ${readFileSync(new URL('./check-days-0606.sql', import.meta.url), 'utf8')}
      ${readFileSync(new URL('./check-revenue-0613.sql', import.meta.url), 'utf8')}
      insert into workspaces values ('${UTC_WS}', 'Utc Shop', 'https://utc.example', null, 'x'), ('${NY_WS}', 'Ny Shop', 'https://ny.example', '${ZONE}', 'x');
      insert into visitors select v, w, '2026-09-01', 'a@b.example' from (values ${Array.from({ length: 45 }, (_, i) => `('${person(i)}'::uuid)`).join(', ')}) p(v), (values ('${UTC_WS}'::uuid), ('${NY_WS}'::uuid)) s(w) on conflict do nothing;
      ${[UTC_WS, NY_WS].map((w) => `insert into sessions (workspace_id, session_id, visitor_id, started_at, last_at, event_count, converted, crashed, had_exception, is_visit, likely_bot, is_internal, entry_device)
        values ${sessions.map((s) => `('${w}', ${lit(s.session_id)}, '${s.visitor_id}', ${iso(s.started_at)}, ${iso(s.started_at)}, 3, ${s.converted}, false, false, true, ${s.likely_bot}, false, 'Desktop')`).join(', ')};
      insert into events_v2 (workspace_id, session_id, visitor_id, occurred_at, received_at, event_key, path, is_internal)
        values ${events.map((e) => `('${w}', ${lit(e.sid)}, '${e.vid}', ${iso(e.at)}, ${iso(e.rec ?? e.at + 5000)}, ${lit(e.key)}, '/', false)`).join(', ')};`).join('\n')}
      select wb_visitor_day_fix('${NY_WS}', '${ZONE}', '2026-10-25', '2026-11-20');
      insert into wb_visitor_day_state (workspace_id, zone, through) values ('${NY_WS}', '${ZONE}', '${new Date(NOW).toISOString()}');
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
    const { createAnswers } = await import('./answer.js'), { createSample } = await import('./sample.js');
    const answers = () => createAnswers({ sample: createSample(), live: createLive(door, { now: NOW }) });

    // The steps counted here from the rows: real visits that began in the days, events that happened in them.
    const expect = (from, to) => {
      const real = sessions.filter((s) => !s.likely_bot && s.started_at >= from && s.started_at < to), people = new Set(real.map((s) => s.visitor_id));
      const by = new Map([...people].map((p) => [p, 0]));
      for (const e of events) if (by.has(e.vid) && e.at >= from && e.at < to) { const k = STEP_KEYS[2].includes(e.key) ? 2 : STEP_KEYS[1].includes(e.key) ? 1 : 0; by.set(e.vid, Math.max(by.get(e.vid), k)); }
      for (const s of real) if (s.converted) by.set(s.visitor_id, 3);
      const n = Object.fromEntries(STEPS.map((x) => [x, 0]));
      for (const k of by.values()) n[STEPS[k]]++;
      return Object.fromEntries(Object.entries(n).filter(([, v]) => v));
    };
    const got = (a) => Object.fromEntries(a.table.map((r) => [r.values[0], r.m.users]));
    const mark = (...d) => setup.query(`delete from wb_visitor_day_dirty; ${d.map((x) => `insert into wb_visitor_day_dirty (workspace_id, day) values ('${NY_WS}', '${x}');`).join(' ')}`);

    const utc = await answers().answer(`#/workbench?src=live&ws=${UTC_WS}&range=7d&to=2026-11-10&g=step`);
    assert.equal(utc.days, null);
    assert.deepEqual(got(utc), expect(utc.from, utc.to), 'a UTC site, from visits');
    assert.ok(Object.keys(got(utc)).length >= 3, 'the fixture has several steps');
    await mark();
    const built = await answers().answer(`#/workbench?src=live&ws=${NY_WS}&range=7d&to=2026-11-10&g=step`);
    assert.equal(built.days?.source, 'day tables');
    assert.deepEqual(got(built), expect(built.from, built.to), 'a site with its own days, from its day tables');
    await mark('2026-11-09');
    const mixed = await answers().answer(`#/workbench?src=live&ws=${NY_WS}&range=7d&to=2026-11-10&g=step`);
    assert.equal(mixed.days?.source, 'day tables and visits');
    assert.deepEqual(got(mixed), got(built), 'and with its waiting days from visits: the same steps');
    await mark(...Array.from({ length: 10 }, (_, i) => `2026-11-${String(2 + i).padStart(2, '0')}`));
    const visits = await answers().answer(`#/workbench?src=live&ws=${NY_WS}&range=7d&to=2026-11-10&g=step`);
    assert.equal(visits.days?.source, 'visits');
    assert.deepEqual(got(visits), got(built), 'and wholly from visits: the same steps');
    await mark();
    const only = await answers().answer(`#/workbench?src=live&ws=${UTC_WS}&range=7d&to=2026-11-10&f=step:is:Started checkout&f=step:is:Added to cart`);
    const e = expect(utc.from, utc.to);
    assert.equal(only.total.users, (e['Started checkout'] ?? 0) + (e['Added to cart'] ?? 0), 'a filter on step: reached the cart or checkout and did not buy');
    const facet = await answers().values(`#/workbench?src=live&ws=${UTC_WS}&range=7d&to=2026-11-10`, 'step');
    assert.deepEqual(Object.fromEntries(facet.values.map((v) => [v.value, v.n])), e, 'the values of step');
  } finally {
    await door?.end?.();
    await setup.end();
    await admin.query(`drop database if exists ${DB} with (force)`);
    await admin.query(`drop role if exists ${READER}`);
    await admin.end();
  }
}

function pickKey(step, rnd) { const k = STEP_KEYS[step]; return k[rnd(k.length)]; }
