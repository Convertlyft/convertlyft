// CVL-994 B6, the Postgres half of check-edits.mjs. On a throwaway local database holding migration 0615
// (check-edits-0615.sql, a copy) over stand-ins of the tables it touches, a preview made by preview.js through a reader
// login, applied by edits.mjs through an editor login that holds only what workbench_editor holds:
// - the preview's count is the function's dry run, and the edit takes exactly that many visits;
// - the editor login can do nothing else (no table, not even a read);
// - undo puts back what still holds the edit's value and leaves what changed since;
// - every kind: retag (with its events), bot (never a converted visit), internal (its events too), event (B3).
// Run: WB_CHECK_PG_URL=postgres://postgres:<password>@127.0.0.1:<port>/postgres node check-edits-pg.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createPreview } from './preview.js';
import { createEdits } from './edits.mjs';

const url = process.env.WB_CHECK_PG_URL;
if (!url) { console.log('check-edits-pg: skipped (no WB_CHECK_PG_URL)'); process.exit(0); }
const DB = 'wb_check_edits', READER = 'workbench_reader', EDITOR = 'workbench_editor';
const WS = '00000000-0000-4000-8000-0000000000e6', V = '00000000-0000-4000-8000-0000000000a1';
const FROM = Date.parse('2026-11-01T00:00:00Z'), TO = Date.parse('2026-11-15T00:00:00Z');
const OWNER = 'owner@example.com';

const pg = (await import('pg')).default;
const at = (db, user = null) => { const u = new URL(url); u.pathname = `/${db}`; if (user) { u.username = user; u.password = 'x'; } return u.toString(); };
const admin = new pg.Client({ connectionString: url });
await admin.connect();
await admin.query(`drop database if exists ${DB} with (force)`);
await admin.query(`create database ${DB}`);
for (const r of [READER, EDITOR]) {
  await admin.query(`do $$ begin if not exists (select 1 from pg_roles where rolname = '${r}') then create role ${r}; end if; end $$`);
  await admin.query(`alter role ${r} login password 'x'`); // a throwaway local cluster: its own password, never production's
}
await admin.end();

const own = new pg.Client({ connectionString: at(DB) });
await own.connect();
// The stand-ins: only the columns 0615 and the preview read or write, with the product's keys.
await own.query(`
  create table workspaces (id uuid primary key, name text);
  create table sessions (workspace_id uuid references workspaces(id), session_id text, visitor_id uuid not null, started_at timestamptz not null,
    last_at timestamptz not null, entry_channel text, entry_channel_detail text, entry_referring_domain text, entry_utm_source text,
    entry_utm_campaign text, entry_path text, entry_device text, country text, converted boolean not null default false,
    is_internal boolean not null default false, is_visit boolean not null default true, likely_bot boolean not null default false,
    primary key (workspace_id, session_id));
  create table events_v2 (workspace_id uuid not null, event_id uuid not null default gen_random_uuid(), event_key text not null, session_id text,
    stage_id uuid, occurred_at timestamptz not null, received_at timestamptz not null, channel_type text, is_internal boolean default false,
    properties jsonb, primary key (workspace_id, event_id, received_at));
  create table funnels (id uuid primary key, workspace_id uuid, kind text);
  create table stages (id uuid primary key, funnel_id uuid, key text);
  create table rollup_daily_dirty (workspace_id uuid not null, day date not null, marked_at timestamptz, primary key (workspace_id, day));
  create table wb_visitor_day_dirty (id bigserial primary key, workspace_id uuid not null, day date not null, marked_at timestamptz not null default clock_timestamp());
  create schema operator;
  insert into workspaces values ('${WS}', 'shop');
  insert into funnels values ('00000000-0000-4000-8000-0000000f0001', '${WS}', 'stage_model');
  insert into stages values ('00000000-0000-4000-8000-0000000f0002', '00000000-0000-4000-8000-0000000f0001', 'purchase');
  grant usage on schema public to ${READER};
  grant select on sessions, events_v2 to ${READER};
  grant usage on schema operator to ${READER}; -- as 0603 grants it
`);
await own.query(readFileSync(new URL('./check-edits-0615.sql', import.meta.url), 'utf8'));

// Visits on 10 Nov (closed), one still open, one bot, one converted, one internal; each with two events.
const visit = async (sid, o = {}) => {
  const start = o.at ?? '2026-11-10T12:00:00Z';
  await own.query(`insert into sessions (workspace_id, session_id, visitor_id, started_at, last_at, entry_channel, entry_channel_detail, entry_utm_source,
      converted, likely_bot, is_internal) values ($1, $2, $3, $4, $4, 'direct', 'direct', $5, $6, $7, $8)`,
  [WS, sid, V, start, o.source ?? 'fb', !!o.converted, !!o.bot, !!o.internal]);
  for (const k of o.keys ?? ['pageview', 'scroll'])
    await own.query(`insert into events_v2 (workspace_id, event_key, session_id, stage_id, occurred_at, received_at, channel_type, properties)
      values ($1, $2, $3, $4, $5, $5, 'direct', '{"channel_type":"direct"}')`, [WS, k, sid, k === 'buy' ? '00000000-0000-4000-8000-0000000f0002' : null, start]);
};
for (let i = 0; i < 5; i++) await visit(`fb${i}`);
await visit('open', { at: new Date(Date.now() - 60_000).toISOString() }); // still open: never taken
await visit('bot', { bot: true });
await visit('bought', { converted: true, keys: ['pageview', 'buy'] });
await visit('office', { internal: true });
await visit('cart', { source: 'g', keys: ['pageview', 'add_to_cart'] });

const reader = new pg.Pool({ connectionString: at(DB, READER), max: 1 });
const db = { query: async (sql) => ({ rows: (await reader.query(sql)).rows }) };
const edits = createEdits({ url: at(DB, EDITOR), allow: OWNER });
const preview = createPreview(db, { dry: edits.dry });
const view = { ws: WS, range: '14d' }, win = { from: FROM, to: TO };
const row = async (sid) => (await own.query(`select entry_channel, entry_channel_detail, likely_bot, is_internal, converted from sessions where session_id = $1`, [sid])).rows[0];
const evs = async (sid) => (await own.query(`select channel_type, properties->>'channel_type' p, is_internal from events_v2 where session_id = $1 order by event_key`, [sid])).rows;
const applyOf = async (kind, spec) => {
  const made = await preview(kind, spec, view, win, 'shop');
  assert.ok(made.edit, `${kind}: the preview gives the exact count (${made.text})`);
  const id = edits.remember({ kind: made.kind, ws: WS, site: 'shop', spec: made.spec, from: FROM, to: TO, n: made.edit.n, sentence: made.sentence });
  return { made, done: await edits.apply(id, OWNER) };
};

// The editor login can do nothing but the two functions.
const editor = new pg.Client({ connectionString: at(DB, EDITOR) });
await editor.connect();
for (const q of ['select 1 from public.sessions limit 1', 'update public.sessions set likely_bot = true', 'select 1 from operator.workbench_edits'])
  await assert.rejects(editor.query(q), /permission denied/, q);
await editor.end();

// retag: the five closed real visits with source fb, their events too; the open one, the bot and the internal one are not.
await assert.rejects(preview('retag', { source: 'fb', to: 'Paid social' }, view, win, 'shop'), (e) => e.code === 400 && /paid_social/.test(e.message));
const r1 = await applyOf('retag', { source: 'fb', to: 'paid_social' });
assert.equal(r1.made.numbers.m_visits, r1.made.edit.n, 'the preview matches what the edit takes (closed visits only)');
assert.equal(r1.made.edit.n, 6); // fb0..fb4 and the converted one (source fb): retag takes converted visits
assert.match(r1.made.text, /An edit takes exactly 6 visits/);
assert.deepEqual([r1.done.visits, r1.done.events], [6, 12]);
assert.deepEqual(await row('fb0'), { entry_channel: 'paid', entry_channel_detail: 'paid_social', likely_bot: false, is_internal: false, converted: false });
assert.deepEqual((await evs('fb0')).map((e) => [e.channel_type, e.p]), [['paid', 'paid'], ['paid', 'paid']]);
for (const s of ['open', 'bot', 'office']) assert.equal((await row(s)).entry_channel_detail, 'direct', s);
await own.query(`update sessions set entry_channel_detail = 'email', entry_channel = 'email' where session_id = 'fb4'`); // changed since
const u1 = await edits.undo(r1.done.edit_id, OWNER);
assert.deepEqual([u1.restored, u1.skipped], [5, 1]);
assert.equal((await row('fb0')).entry_channel_detail, 'direct');
assert.deepEqual((await evs('fb0')).map((e) => [e.channel_type, e.p]), [['direct', 'direct'], ['direct', 'direct']]);
assert.equal((await row('fb4')).entry_channel_detail, 'email');
await assert.rejects(edits.undo(r1.done.edit_id, OWNER), (e) => e.code === 422 && /already undone/.test(e.message));

// bot: never the converted visit, and the preview says it is left out.
const r2 = await applyOf('bot', { source: 'fb' });
assert.equal(r2.done.visits, 5);
assert.match(r2.made.text, /1 converted visits match and are left out/);
assert.equal(r2.made.numbers.m_visits, r2.made.edit.n, 'a bot preview leaves the converted visit out of its match too');
assert.equal((await row('bought')).likely_bot, false);
assert.equal((await row('fb1')).likely_bot, true);
await edits.undo(r2.done.edit_id, OWNER);

// internal: the visits and their events.
const r3 = await applyOf('internal', { source: 'g' });
assert.deepEqual([r3.done.visits, r3.done.events], [1, 2]);
assert.ok((await evs('cart')).every((e) => e.is_internal));
await edits.undo(r3.done.edit_id, OWNER);
assert.ok((await evs('cart')).every((e) => !e.is_internal));

// event (B3): past visits with add_to_cart start counting as converted; buy's visit stops only by its own event.
const r4 = await applyOf('event', { event: 'add_to_cart', as: 'conversion' });
assert.equal(r4.done.visits, 1);
assert.match(r4.made.text, /new visits with this event are not affected/);
assert.equal((await row('cart')).converted, true);
await edits.undo(r4.done.edit_id, OWNER);
const r5 = await applyOf('event', { event: 'buy', as: 'not' });
assert.equal(r5.done.visits, 1);
assert.equal((await row('bought')).converted, false);
await edits.undo(r5.done.edit_id, OWNER);
assert.equal((await row('bought')).converted, true);

// A visit still open (active in the last 30 minutes) is neither counted nor taken: a window ending now.
const nowWin = { from: Date.now() - 6 * 86_400_000, to: Date.now() + 3_600_000 };
await visit('recent-closed', { at: new Date(Date.now() - 2 * 3_600_000).toISOString(), source: 'now' });
await visit('recent-open', { at: new Date(Date.now() - 60_000).toISOString(), source: 'now' });
const recent = await preview('bot', { source: 'now' }, view, nowWin, 'shop');
assert.deepEqual([recent.numbers.m_visits, recent.edit.n], [1, 1], 'an open visit is left out of the preview and the edit');

// A count that moved between the preview and the yes is refused, and nothing is written.
const made = await preview('bot', { source: 'fb' }, view, win, 'shop');
const id = edits.remember({ kind: 'bot', ws: WS, site: 'shop', spec: made.spec, from: FROM, to: TO, n: made.edit.n, sentence: made.sentence });
await visit('late', { at: '2026-11-11T10:00:00Z' });
await assert.rejects(edits.apply(id, OWNER), (e) => e.code === 409 && /approved 5 visits; 6 now match/.test(e.message));
assert.equal((await row('fb1')).likely_bot, false);

// The audit lines the reader shows.
const lines = (await reader.query(`select kind, visits, approved_by, undone_by from operator.workbench_edits order by applied_at`)).rows;
assert.deepEqual(lines.map((l) => [l.kind, l.visits, l.approved_by, l.undone_by]),
  [['retag', 6, OWNER, OWNER], ['bot', 5, OWNER, OWNER], ['internal', 1, OWNER, OWNER], ['event', 1, OWNER, OWNER], ['event', 1, OWNER, OWNER]]);

await reader.end();
await own.end();
console.log('check-edits-pg: ok');
process.exit(0);
