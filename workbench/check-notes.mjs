// One set of notebook checks, run against both stores, so the memory store and
// the database store keep the same rules. check.mjs runs it on memory every
// time. To run it on Postgres too, point it at a throwaway local database:
//   WB_CHECK_PG_URL=postgres://postgres:x@127.0.0.1:55439/postgres node check-notes.mjs
// It drops and creates public.sessions, visitors, events_v2 and operator.recordings
// there, and creates operator.workbench_notes and empties it, so it refuses any
// database that is not on this machine, before it connects.
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createNotes } from './notes.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const pause = () => new Promise((r) => setTimeout(r, 15)); // so "newest first" has a real order to show
// What the Answer module would record for a question; the real one is checked through the program in check-control.mjs.
export const FILLED = { site_id: null, from_date: '2026-10-24', to_date: '2026-11-20', totals: { users: 31769, visits: 39265, converted: 1414, rate: 0.0445 } };
export const fill = async (q) => ({ question: q.replace('&open=1', ''), ...structuredClone(FILLED) });

export async function notesSuite(notes) {
  const refused = (p, what) => assert.rejects(p, (e) => e.code === 400, what);

  // A plain note: checked, given an id, open, by whoever wrote it, with no dates.
  const n = await notes.add({ kind: 'note', title: 'Safari checkout', body: 'Looks broken', created_by: 'claude' });
  assert.match(n.id, UUID, 'a note gets a UUID');
  assert.equal(n.status, 'open', 'a new note is open');
  assert.equal(n.created_by, 'claude');
  assert.equal(n.from_date, null, 'a plain note has no dates');
  assert.match(n.created_at, /^\d{4}-\d{2}-\d{2}T.*Z$/, 'moments are ISO text');
  await pause();

  // An analysis is filled in from its question by the notebook, not by the client.
  const a = await notes.add({ kind: 'analysis', title: 'Mobile converts worse', body: null, next_step: 'Check the checkout', question: '#/workbench?g=device&open=1', created_by: 'owner' });
  assert.equal(a.question, '#/workbench?g=device', 'the analysis keeps the question the answer gave');
  assert.equal(a.from_date, FILLED.from_date, 'it pins the first day it saw');
  assert.equal(a.to_date, FILLED.to_date, 'and the last');
  assert.deepEqual(a.totals, FILLED.totals, 'and its headline totals');
  assert.equal(a.next_step, 'Check the checkout');

  // Refused at the door, the same way in both stores.
  await refused(notes.add({ kind: 'analysis', title: 'x', question: '#/workbench', totals: { users: 1 } }), 'totals are never sent in');
  await refused(notes.add({ kind: 'analysis', title: 'x', question: '#/workbench', from_date: '2026-01-01' }), 'dates are never sent in');
  await refused(notes.add({ kind: 'analysis', title: 'x' }), 'an analysis needs its question');
  await refused(notes.add({ kind: 'essay', title: 'x' }), 'an unknown kind');
  await refused(notes.add({ kind: 'note', title: '' }), 'a note needs a title');
  await refused(notes.add({ kind: 'note', title: 'x'.repeat(201) }), 'a title is short');
  await refused(notes.add({ kind: 'note', title: 'x', question: 'https://example.com' }), 'a question is a workbench address');
  await refused(notes.add({ kind: 'note', title: 'x', secret_key: 'y' }), 'unknown fields');
  await refused(notes.add({ kind: 'note', title: 'x', created_by: 'mallory' }), 'only the owner or claude write');
  await refused(notes.add([]), 'a note is an object');
  await pause();

  // Changes: kept, refused the same way, and an id that is not there is simply not found.
  const done = await notes.change(n.id, { status: 'done', next_step: 'Fix the Safari button' });
  assert.equal(done.status, 'done', 'progress is kept');
  assert.equal(done.next_step, 'Fix the Safari button');
  assert.ok(done.updated_at > n.updated_at, 'a change moves the note up');
  await refused(notes.change(n.id, { status: 'maybe' }), 'an unknown status');
  await refused(notes.change(a.id, { totals: { users: 1 } }), 'saved totals are not edited');
  assert.equal(await notes.change('not-an-id', { status: 'done' }), null, 'a non-UUID id is not found');
  assert.equal(await notes.change('00000000-0000-4000-8000-000000000000', { status: 'done' }), null, 'a missing id is not found');
  assert.equal((await notes.change(a.id, {})).id, a.id, 'an empty change returns the note as it is');
  // A rename changes the title alone: the text, the kind and who wrote it stay. A project is the front of the title (project.js).
  const renamed = await notes.change(n.id, { title: '[Checkout] Safari checkout, renamed' });
  assert.equal(renamed.title, '[Checkout] Safari checkout, renamed', 'a rename is kept, project and all');
  assert.deepEqual([renamed.body, renamed.kind, renamed.created_by, renamed.status], ['Looks broken', 'note', 'claude', 'done'], 'and nothing else about the note moves');
  await refused(notes.change(n.id, { title: '' }), 'a rename to nothing');
  await refused(notes.change(n.id, { title: 'x'.repeat(201) }), 'a rename past 200 characters');

  // The list: newest change first, at most 500, the same row shape in both stores.
  const list = await notes.list();
  assert.deepEqual(list.slice(0, 2).map((x) => x.id), [n.id, a.id], 'newest change first');
  assert.equal(list.find((x) => x.id === a.id).from_date, FILLED.from_date, 'dates come back as YYYY-MM-DD');
  // A funnel keeps its steps, checked.
  const fn = await notes.add({ kind: 'funnel', title: 'Home to purchase', steps: ['page:/', 'event:purchase'], question: '#/workbench' });
  assert.deepEqual(fn.steps, ['page:/', 'event:purchase'], 'a funnel keeps its steps');
  await refused(notes.add({ kind: 'funnel', title: 'Bad', steps: ['purchase'] }), 'a funnel step that is not page: or event:');
  await refused(notes.add({ kind: 'funnel', title: 'Short', steps: ['page:/'] }), 'a funnel of one step');
  await notes.remove(fn.id);
  // Delete: for good, only a real id, and only once.
  const gone = await notes.add({ kind: 'note', title: 'to delete' });
  assert.equal(await notes.remove(gone.id), true, 'a note can be deleted');
  assert.equal((await notes.list()).some((x) => x.id === gone.id), false, 'and is gone from the list');
  assert.equal(await notes.remove(gone.id), false, 'a second delete finds nothing');
  assert.equal(await notes.remove('not-an-id'), false, 'a non-UUID id deletes nothing');
  assert.equal((await notes.list()).length, list.length, 'the other notes stay');
  for (let i = 0; i < 505; i++) await notes.add({ kind: 'note', title: `n${i}` });
  assert.equal((await notes.list()).length, 500, 'the list stops at 500');
  return { checked: true };
}

// Run directly: memory always, and Postgres when a local throwaway database is named.
if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  await notesSuite(createNotes('', { fill }));
  console.log('ok: notebook checks pass on the memory store');
  const url = process.env.WB_CHECK_PG_URL;
  // Before any statement: the checks below drop and create sessions, visitors, events_v2 and recordings, and empty the notebook.
  // CVL-1026: the address is read as the driver reads it (pg-connection-string, which pg itself uses), not by a pattern: a
  // second @ or a host in the query sends pg elsewhere. A host named in the query is refused even when it is this machine.
  if (url && (/[?&]host(addr)?=/i.test(url) || !['127.0.0.1', 'localhost'].includes((await import('pg-connection-string')).default.parse(url).host))) {
    throw new Error('WB_CHECK_PG_URL must be a database on this machine: the checks drop and create tables in it.');
  }
  // The live door, on the same throwaway Postgres: a withdrawn read is cancelled on the database itself.
  if (url) {
    process.env.WORKBENCH_READER_DB_URL = url;
    const { createDb } = await import('./db.js');
    const door = createDb({ via: 'login' }), watch = new (await import('pg')).default.Client({ connectionString: url });
    await watch.connect();
    assert.deepEqual((await door.query("select 1::bigint as n, '2026-11-20'::date as d, '2026-11-20T10:00:00Z'::timestamptz as t")).rows[0], { n: 1, d: '2026-11-20', t: '2026-11-20T10:00:00.000Z' }, 'rows come back shaped like the management API');
    await assert.rejects(door.query('select 1; select 2'), /single SELECT/, 'one plain SELECT only');
    const ctl = new AbortController(), started = Date.now(), p = door.query('select pg_sleep(5)', ctl.signal);
    setTimeout(() => ctl.abort(), 300);
    await assert.rejects(p, { name: 'AbortError' }, 'a withdrawn read rejects');
    assert.ok(Date.now() - started < 2000, 'at once, not after the 5 s the read would take');
    const still = (await watch.query("select count(*)::int n from pg_stat_activity where query = 'select pg_sleep(5)' and state = 'active'")).rows[0].n;
    assert.equal(still, 0, 'and the database stopped it');
    const queued = [1, 2, 3, 4].map(() => door.query('select pg_sleep(0.4)')), late = new AbortController();
    const waits = door.query('select pg_sleep(3)', late.signal); // a fifth read waits for a free place
    late.abort();
    await assert.rejects(waits, { name: 'AbortError' }, 'a read withdrawn while it waits never starts');
    await Promise.all(queued);
    // The live funnel SQL, on small tables shaped like production's: it must count exactly what walk() counts.
    const { createLive } = await import('./live.js'), { parseSteps: steps, walk: stepWalk } = await import('./funnel.js');
    const W = '00000000-0000-4000-8000-0000000000aa', DAYMS = 864e5, from = Date.UTC(2026, 10, 10), to = from + 7 * DAYMS;
    await watch.query(`drop table if exists public.sessions, public.visitors, public.events_v2 cascade;
      create table public.visitors (id text primary key, workspace_id uuid, created_at timestamptz);
      create table public.sessions (workspace_id uuid, visitor_id text, started_at timestamptz, last_at timestamptz, event_count int, converted bool, had_exception bool,
        entry_channel_detail text, entry_device text, entry_utm_source text, entry_utm_campaign text, entry_referring_domain text, entry_path text, country text, city text,
        is_visit bool default true, likely_bot bool default false, is_internal bool default false);
      create table public.events_v2 (id uuid default gen_random_uuid(), workspace_id uuid, session_id text, visitor_id text, occurred_at timestamptz,
        received_at timestamptz, event_key text, path text, stage_id uuid, is_internal boolean default false, properties jsonb);
      -- CVL-994 B4: the funnel reads revenue per step through 0613's views (check-revenue-0613.sql), as production does.
      drop table if exists public.funnels, public.stages;
      create table public.funnels (id uuid primary key, workspace_id uuid, kind text, created_at timestamptz);
      create table public.stages (id uuid primary key, funnel_id uuid, key text);
      ${(await import('node:fs')).readFileSync(new URL('./check-revenue-0613.sql', import.meta.url), 'utf8')}`);
    let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    const KEYS = ['pageview', 'pageview', 'pageview', 'add_to_cart', 'checkout_start', 'purchase', 'scroll'], PATHS = ['/', '/products/a', '/products/b', '/cart', '/checkout'];
    const evs = [];
    for (let v = 0; v < 120; v++) {
      const id = `v${v}`, device = v % 3 ? 'Mobile' : 'Desktop', start = from + Math.floor(rnd() * 6 * DAYMS);
      await watch.query(`insert into public.visitors values ($1, $2, $3)`, [id, W, new Date(from - DAYMS)]);
      await watch.query(`insert into public.sessions (workspace_id, visitor_id, started_at, last_at, event_count, converted, had_exception, entry_channel_detail, entry_device, country, city)
        values ($1, $2, $3, $3, 1, false, false, 'Direct', $4, 'X', 'Y')`, [W, id, new Date(start), device]);
      const n = 2 + Math.floor(rnd() * 12);
      for (let k = 0; k < n; k++) {
        const ts = start + Math.floor(rnd() * 3600_000) * (rnd() < 0.1 ? 40 : 1), key = KEYS[Math.floor(rnd() * KEYS.length)], path = PATHS[Math.floor(rnd() * PATHS.length)];
        evs.push({ user: id, ts, key, path, device });
        await watch.query(`insert into public.events_v2 (workspace_id, visitor_id, occurred_at, received_at, event_key, path) values ($1, $2, $3, $3, $4, $5)`, [W, id, new Date(ts), key, path]);
      }
    }
    const live = createLive(createDb({ via: 'login' })), win = { from, to };
    for (const [list, filters] of [[['page:/', 'event:add_to_cart', 'event:purchase'], []], [['page:/products/*', 'page:/cart', 'event:checkout_start', 'event:purchase'], []], [['page:/products/*', 'event:purchase'], [{ dim: 'device', op: 'is', value: 'Mobile' }]]]) {
      const view = { src: 'live', ws: W, range: '7d', to: null, group: [], filters, open: null };
      const got = await live.funnel(view, win, list);
      const mine = evs.filter((e) => e.ts >= from && e.ts < to && (!filters.length || e.device === 'Mobile'));
      assert.deepEqual(got.steps, stepWalk(steps(list), mine), `live funnel SQL equals walk(): ${list.join(' ')}`);
    }
    await watch.query('drop table public.sessions, public.visitors, public.events_v2, public.funnels, public.stages cascade');
    // CVL-1024: the people behind the newest recordings, read from the recordings themselves. operator.recordings is a
    // table here (a view in production, migration 0607); sessions has the columns the read names.
    {
      const { createHeat, playerLink, RECORDED_LOOK } = await import('./heat.js');
      const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, at = (days) => new Date(from + days * DAYMS).toISOString();
      const W2 = '00000000-0000-4000-8000-0000000000bb';
      await watch.query(`create schema if not exists operator;
        drop table if exists public.sessions, operator.recordings;
        create table public.sessions (workspace_id uuid, session_id text, visitor_id uuid, started_at timestamptz, is_visit bool default true, likely_bot bool default false, is_internal bool default false);
        create table operator.recordings (workspace_id uuid, session_id text, started_at timestamptz, last_at timestamptz, truncated bool default false, playable bool);`);
      // [site, visit, person, day the visit began, recording: true = plays, false = stored but does not play, null = none,
      //  what makes it not a real visit, day the recording began when not the visit's]. The dates are days 0 to 7.
      const visits = [[W, 'a-new', 1, 6, true], [W, 'a-old', 1, 2, true], [W, 'b', 2, 5, true], [W, 'no-play', 3, 4, false], [W, 'none', 4, 3, null],
        [W, 'nobody', null, 5.8, true], [W, 'bot', 5, 5.5, true, 'likely_bot'], [W, 'own', 6, 5.5, true, 'is_internal'], [W, 'ping', 7, 5.5, true, 'not_visit'],
        [W, 'before', 8, -1, true], [W, 'after', 12, 7.5, true], [W, 'began-before', 11, -0.01, true, null, 0.01], [W, 'began-after', 13, 7.01, true, null, 6.99],
        // On the edges: the first instant of the dates is inside them, the instant they end is not.
        [W, 'edge-from', 15, 0, true], [W, 'edge-to-rec', 16, 6.99, true, null, 7], [W, 'edge-to-visit', 17, 7, true, null, 6.995],
        [W2, 'other-site', 9, 6, true], [W2, 'nobody', 14, 5.8, null]];
      for (const [ws, session, person, day, rec, odd, recDay = day] of visits) {
        await watch.query('insert into public.sessions values ($1, $2, $3, $4, $5, $6, $7)', [ws, session, person && id(person), at(day), odd !== 'not_visit', odd === 'likely_bot', odd === 'is_internal']);
        if (rec != null) await watch.query('insert into operator.recordings values ($1, $2, $3, $3, false, $4)', [ws, session, at(recDay), rec]);
      }
      // A visit id is only its own within one site: another site's recording of the same id is not this visit's.
      await watch.query('insert into operator.recordings values ($1, $2, $3, $3, false, true)', [W2, 'none', at(3)]);
      const heat = createHeat(createDb({ via: 'login' }), () => ({ from, to })), view = { src: 'live', ws: W, range: '7d', to: null };
      let got = await heat.recorded(view);
      assert.deepEqual(got.users, [{ id: id(1), recorded: 2, recording: playerLink(W, 'a-new') }, { id: id(2), recorded: 1, recording: playerLink(W, 'b') }, { id: id(15), recorded: 1, recording: playerLink(W, 'edge-from') }],
        'recorded: only real visits of this site that began in the dates, with a recording that plays, the newest person first, each with the newest link');
      // a-new, a-old, b, nobody, bot, own, ping, began-before, began-after, edge-from, edge-to-visit: this site's recordings
      // that play and began in the dates.
      assert.deepEqual([got.looked, got.cap], [11, RECORDED_LOOK], 'recorded: it says how many recordings it looked at, and the most it looks at');
      // The list holds the newest 50 people and no more, and says that number.
      await watch.query(`insert into public.sessions select $1, 'p-' || g, ('00000000-0000-4000-8000-' || lpad((100 + g)::text, 12, '0'))::uuid, $2::timestamptz + g * interval '1 second' from generate_series(1, 60) g`, [W, at(6.1)]);
      await watch.query(`insert into operator.recordings select $1, 'p-' || g, $2::timestamptz + g * interval '1 second', now(), false, true from generate_series(1, 60) g`, [W, at(6.1)]);
      got = await heat.recorded(view);
      assert.deepEqual([got.users.length, got.people, got.users[0].id, got.users[49].id, got.looked], [50, 50, id(160), id(111), 71], 'recorded: the newest 50 people and no more');
      // The bound: it looks at the newest RECORDED_LOOK recordings and no further. These have no visit row, as when the
      // visit's own events never arrived, so they list nobody.
      await watch.query(`insert into operator.recordings select $1, 'late-' || g, $2::timestamptz + g * interval '1 second', now(), false, true from generate_series(1, ${RECORDED_LOOK}) g`, [W, at(6.5)]);
      got = await heat.recorded(view);
      assert.deepEqual([got.users, got.looked], [[], RECORDED_LOOK], 'recorded: a recording older than the newest ones it looks at is not listed');
      await watch.query('drop table public.sessions, operator.recordings');
    }
    await watch.end(); await door.end();
    delete process.env.WORKBENCH_READER_DB_URL;
    console.log('ok: the live door cancels a withdrawn read on the database');
  }
  if (url) {
    const pg = (await import('pg')).default, setup = new pg.Client({ connectionString: url });
    await setup.connect();
    await setup.query(`create schema if not exists operator;
      create table if not exists operator.workbench_notes (
        id uuid primary key default gen_random_uuid(),
        kind text not null check (kind in ('analysis', 'funnel', 'note')), title text not null,
        question text, site_id uuid, from_date date, to_date date, body text,
        status text not null default 'open' check (status in ('open', 'done', 'acted')), next_step text,
        steps jsonb, totals jsonb, created_by text not null default 'owner' check (created_by in ('owner', 'claude')),
        created_at timestamptz not null default now(), updated_at timestamptz not null default now());
      truncate operator.workbench_notes;`);
    await setup.end();
    const db = createNotes(url, { fill });
    assert.equal(db.store, 'database');
    try { await notesSuite(db); } finally { await db.end(); }
    console.log('ok: notebook checks pass on the Postgres store');
  }
}
