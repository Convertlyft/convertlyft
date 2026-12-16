// The workbench test of 7 Dec 2026 (ten questions asked through the terminal), and what it asked to change:
//   1. a move on a grouped question prints its top rows, not only the totals;
//   2. wb events lists a site's event names, and a funnel says when a step names no such event or keeps almost nobody;
//   3. wb sort orders the table (a move, as the screen's headings make);
//   4. a rate on fewer than 20 conversions is marked *, with a note saying what that means;
//   5. live channel codes read as the screen names them (paid_search → Paid search), and can be typed so;
//   6. an earlier period with no users says from when the data starts, instead of dashes;
//   7. a funnel gives counts per step; the people who dropped only with --people.
// Sample data on a workbench started here, and live-shaped answers from a stand-in server for what only live has.
// Run: node check-terminal.mjs
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { FEW_NOTE, fewConversions, valueLabel } from './format.js';
import { describe as words, move, parse } from './state.js';
import { sparePort } from './target.js';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const run = promisify(execFile);
const wb = async (base, ...args) => (await run(process.execPath, ['wb.mjs', ...args], { cwd: import.meta.dirname, env: { PATH: process.env.PATH, WB_URL: base } })).stdout;
/** The printed table: its heading's names and each row's cells, by name (cells are split on two or more spaces). */
const tableOf = (out) => {
  const lines = out.split('\n'), at = lines.findIndex((l, i) => /^-+( +-+)+$/.test(lines[i + 1] || ''));
  if (at < 0) return [];
  const head = lines[at].split(/ {2,}/);
  const body = lines.slice(at + 2);
  return body.slice(0, body.findIndex((l) => !l.trim() || /^(\.\.\.|\*|No workbench)/.test(l)) >>> 0).map((l) => Object.fromEntries(l.split(/ {2,}/).map((c, i) => [head[i], c])));
};
const rateOf = (cell) => Number(/^(\d+\.\d\d)%/.exec(cell)[1]);
const wbFails = (base, ...args) => run(process.execPath, ['wb.mjs', ...args], { cwd: import.meta.dirname, env: { PATH: process.env.PATH, WB_URL: base } }).then(() => null, (e) => e.stderr);

await ok('sort is a move: a measure, the group or the change, high to low unless asc; anything else is refused', () => {
  const st = parse('#/workbench?g=first_channel');
  assert.deepEqual(move(st, 'sort', 'rate').sort, { key: 'rate', dir: 'desc' });
  assert.deepEqual(move(st, 'sort', 'group', 'asc').sort, { key: 'g0', dir: 'asc' });
  assert.throws(() => move(st, 'sort', 'colour'), /Sort by a measure/);
  assert.throws(() => move(st, 'sort', 'rate', 'up'), /desc/);
  assert.throws(() => move(parse('#/workbench'), 'sort', 'group'), /no group/);
  assert.throws(() => move(st, 'sort', 'change'), /compare first/);
  assert.deepEqual(move(move(st, 'compare', true), 'sort', 'change').sort, { key: 'delta', dir: 'desc' });
});

await ok('a filter on a live channel code reads as the screen names it', () => {
  assert.equal(words(parse('#/workbench?f=first_channel:is:paid_search&f=first_channel:is:ai')), 'Last 28 days · First channel is Paid search or AI assistants');
  assert.equal(valueLabel('paid_search', 'first_campaign'), 'paid_search', 'a campaign keeps its own name');
});

await ok('a rate is a hint below 20 conversions; a row with no users has no rate to mark', () => {
  assert.equal(fewConversions({ users: 151, converted: 6 }), true);
  assert.equal(fewConversions({ users: 151, converted: 19 }), true);
  assert.equal(fewConversions({ users: 151, converted: 20 }), false);
  assert.equal(fewConversions({ users: 0, converted: 0 }), false);
  assert.match(FEW_NOTE, /^\* rests on fewer than 20 conversions/);
});

await ok('10c. a story fills the page of an event that names none with the visit\'s page at that moment; channels read as names', async () => {
  const { createLive } = await import('./live.js');
  const V = 'aaaaaaaa-0000-4000-8000-000000000001', S = '22222222-0000-4000-8000-000000000001', s1 = 'v1', s2 = 'v2';
  const ev = (session_id, at, event_key, path) => ({ session_id, occurred_at: `2026-12-01T10:${at}:00Z`, event_key, path });
  const story = { born: '2026-11-01T00:00:00Z', events_total: 6,
    visits: [{ session_id: s1, started_at: '2026-12-01T10:00:00Z', entry_channel_detail: 'paid_search', entry_device: 'desktop', entry_path: '/find', event_count: 4 },
      { session_id: s2, started_at: '2026-12-01T10:30:00Z', entry_channel_detail: 'ai', entry_device: 'mobile', entry_path: '/', event_count: 2 }],
    events: [ev(s1, '00', 'pageview', '/find'), ev(s1, '01', 'click', null), ev(s1, '02', 'pageview', '/checkout'), ev(s1, '03', 'purchase', null),
      ev(s2, '30', 'form_start', null), ev(s2, '31', 'pageview', '/pricing')] };
  const live = createLive({ query: async () => ({ rows: [{ story }], ms: 1 }) });
  const got = await live.story({ ws: S }, { from: Date.parse('2026-12-01'), to: Date.parse('2026-12-02') }, V);
  assert.deepEqual(got.events.map((e) => e.path), ['/find', '/find', '/checkout', '/checkout', '/', '/pricing'], 'each visit\'s own page, from its landing on');
  assert.equal(got.facts.find(([k]) => k === 'First channel in the period')[1], 'Paid search');
  assert.match(got.events[4].label, /^AI assistants · mobile$/);
});

// ---- the sample, through wb, on a workbench started here ----
const PORT = sparePort(process.env.WB_TERMINAL_PORT, 3491), BASE = `http://127.0.0.1:${PORT}`, HOME = mkdtempSync(`${tmpdir()}/wb-terminal-`);
const server = spawn(process.execPath, ['serve.mjs'], { cwd: import.meta.dirname, env: { PATH: process.env.PATH, PORT, WB_NO_LIVE: '1', HOME, WB_TMUX_SESSION: `wb-terminal-${PORT}` }, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', reject); setTimeout(() => reject(new Error('no start')), 20000); });
  const answer = async () => (await fetch(`${BASE}/api/answer`)).json();

  await ok('1. wb group prints the top rows at once, with the channel names the screen uses', async () => {
    const out = await wb(BASE, 'group', 'first_channel');
    assert.match(out, /^First channel +Users +Visits/m, 'the table follows the totals');
    assert.match(out, /^Paid search +[\d,]+/m);
    assert.equal(tableOf(out).length, (await answer()).rows.length, 'every channel: there are 10 at most');
  });

  await ok('3. wb sort orders the table, and the move prints it in that order', async () => {
    const out = await wb(BASE, 'sort', 'rate');
    const rates = (await answer()).rows.map((r) => r.rate);
    assert.deepEqual(rates, [...rates].sort((x, y) => y - x), 'high to low');
    const shown = tableOf(out).map((r) => rateOf(r.Rate));
    assert.ok(shown.length > 3);
    assert.deepEqual(shown, [...shown].sort((x, y) => y - x), 'the printed rows too');
    await wb(BASE, 'sort', 'rate', 'asc');
    const up = (await answer()).rows.map((r) => r.rate);
    assert.deepEqual(up, [...up].sort((x, y) => x - y), 'low to high');
    assert.match(await wbFails(BASE, 'sort', 'colour'), /Sort by a measure/);
  });

  await ok('4. rates on fewer than 20 conversions are marked, and only those', async () => {
    const out = await wb(BASE, 'group', 'city'), a = await answer();
    const few = a.rows.filter(fewConversions);
    assert.ok(few.length && few.length < a.rows.length, 'the sample has both kinds of city');
    assert.ok(a.rows.length > 10);
    assert.match(out, new RegExp(`\\.\\.\\. ${a.rows.length - 10} more rows\\. All of them: wb answer --all`), 'a long table: its top 10');
    assert.equal(out.includes(FEW_NOTE), tableOf(out).some((r) => r.Rate.endsWith('*')), 'the note only when a printed row is marked');
    const all = await wb(BASE, 'answer', '--all'), shown = tableOf(all);
    assert.ok(all.includes(FEW_NOTE), 'the full table has marked rows, and the note');
    assert.equal(shown.length, a.rows.length);
    for (const r of shown) assert.equal(r.Rate.endsWith('*'), fewConversions(a.rows.find((x) => x.group_values.city === r.City)), r.City);
  });

  await ok('2. wb events lists the event names; a funnel step that names none says so', async () => {
    await wb(BASE, 'reset');
    const ev = await wb(BASE, 'events');
    assert.match(ev, /^Event +Events$/m);
    assert.match(ev, /^pageview +[\d,]+$/m);
    assert.match(ev, /^checkout_start +[\d,]+$/m);
    const f = await wb(BASE, 'funnel', 'page:/', 'event:check_out');
    assert.match(f, /Note: Step 2: no event called "check_out" was sent in these days\..* The most sent: pageview \([\d,]+\), .*checkout_start/);
    assert.match(f, /Did you mean checkout_start \([\d,]+\)\?/, 'a near name is offered first');
    const thin = await wb(BASE, 'funnel', 'page:/', 'event:form_submit');
    assert.match(thin, /Note: Step 2 keeps [\d,]+ of the [\d,]+ people of step 1 \(\d+\.\d%\)\. "form_submit" was sent [\d,]+ times in these days/);
    const fine = await wb(BASE, 'funnel', 'event:checkout_start', 'event:purchase');
    assert.doesNotMatch(fine, /Note:/, 'a step that keeps most people has nothing to say');
    assert.match(fine, /^Dropped before step 2: [\d,]+ people$/m, '7. counts, not people');
  });

  await ok('6. an earlier period with no users says from when the data starts', async () => {
    await wb(BASE, 'range', '7d');
    await wb(BASE, 'fix', '2026-09-28');
    const out = await wb(BASE, 'compare', 'on'), a = await answer();
    assert.equal(a.before.users, 0);
    assert.equal(a.first_day.slice(0, 10), '2026-09-22');
    assert.match(out, /Before \(15 Sept 2026 to 21 Sept 2026\): no users\. This data has none before 22 Sept 2026, so there is nothing to compare with\./);
    await wb(BASE, 'fix', '2026-10-28');
    const later = await wb(BASE, 'compare', 'on');
    assert.doesNotMatch(later, /no users/);
    assert.equal((await answer()).first_day, null, 'read only when the period before is empty');
  });
} finally {
  server.kill();
  rmSync(HOME, { recursive: true, force: true });
}

// ---- live-shaped answers from a stand-in: what only live has (codes for channels, the dropped people) ----
const WS = '11111111-2222-4333-8444-555555555555', Q = `#/workbench?src=live&ws=${WS}&range=7d&g=first_channel`;
const row = (ch, users, converted) => ({ group_values: { first_channel: ch }, users, visits: users, events: users * 3, converted, rate: converted / users, revenue: {} });
const LIVE = {
  question: Q, source: 'live', sample: false, site: 'shop.example', unit: 'user', range: '7d', fixed_to: null, group: ['first_channel'], filters: [], compare: false, measure: 'users', revenue_read: true,
  dropped: [], total: { users: 400, visits: 400, events: 1200, converted: 30, rate: 0.075, revenue: {} }, before: null, rows: [row('paid_search', 250, 24), row('ai', 150, 6), row('direct', 40, 0)],
  open: null, from: '2026-11-30T00:00:00.000Z', to: '2026-12-07T00:00:00.000Z', days: null, as_of: null, first_day: null,
};
const FUNNEL = { source: 'live', site: 'shop.example', from: Date.parse('2026-11-30'), to: Date.parse('2026-12-07'), days: null, users: 400, recordings: 'read', notes: [],
  steps: [{ label: 'Viewed /find', users: 300, ofFirst: 1, ofPrevious: null }, { label: 'Event purchase', users: 12, ofFirst: 0.04, ofPrevious: 0.04 }],
  dropped: [[{ id: 'aaaaaaaa-0000-4000-8000-000000000001', recorded: 1, recording: 'https://example.invalid/r/1' }, { id: 'aaaaaaaa-0000-4000-8000-000000000002', recorded: 0, recording: null }]] };
const VALUES = { field: 'first_channel', values: [{ value: 'paid_search', n: 250 }, { value: 'ai', n: 150 }], known: ['paid_search', 'ai'] };
const moves = [];
const stub = createServer(async (req, res) => {
  let body = '';
  for await (const c of req) body += c;
  const path = new URL(req.url, 'http://x').pathname;
  if (req.method === 'POST' && path === '/api/question') moves.push(JSON.parse(body));
  const out = { '/api/question': { question: Q, screens: 1 }, '/api/answer': LIVE, '/api/funnel': FUNNEL, '/api/values': VALUES, '/api/fields': { source: 'live', fields: [{ key: 'first_channel' }] } }[path];
  res.writeHead(out ? 200 : 404, { 'content-type': 'application/json' });
  res.end(JSON.stringify(out ?? { error: 'no' }));
});
const SP = sparePort(process.env.WB_TERMINAL_STUB_PORT, 3492);
await new Promise((r) => stub.listen(SP, '127.0.0.1', r));
const STUB = `http://127.0.0.1:${SP}`;
try {
  await ok('5. live channel codes print as names, in the table and the values; a name can be typed', async () => {
    const out = await wb(STUB, 'answer');
    assert.match(out, /^Paid search +250 +250 +750 +24 +9\.60%$/m, 'a rate on 24 conversions is not marked');
    assert.match(out, /^AI assistants +150 +150 +450 +6 +4\.00%\*$/m, 'on 6 it is');
    assert.ok(out.includes(FEW_NOTE));
    assert.doesNotMatch(out, /paid_search/);
    assert.match(out, /^Direct +40 /m, 'a one-word code is a name too');
    const v = await wb(STUB, 'values', 'first_channel');
    assert.match(v, /250 {2}Paid search {2}\(paid_search\)/);
    await wb(STUB, 'only', 'first_channel', 'Paid search');
    assert.deepEqual(moves.at(-1).args, ['first_channel', 'paid_search'], 'the stored value is what moves');
  });

  await ok('7. a live funnel gives counts; the people and their recordings only with --people', async () => {
    const plain = await wb(STUB, 'funnel', 'page:/find', 'event:purchase');
    assert.match(plain, /^Dropped before step 2: 288 people$/m);
    assert.doesNotMatch(plain, /aaaaaaaa-/);
    assert.match(plain, /add --people/);
    const people = await wb(STUB, 'funnel', 'page:/find', 'event:purchase', '--people');
    assert.match(people, /aaaaaaaa-0000-4000-8000-000000000001 {2}https:\/\/example\.invalid\/r\/1/);
    assert.doesNotMatch(people, /^Dropped before step 2: 288 people$/m);
  });
} finally {
  stub.close();
}

console.log(`\n${passed} checks passed.`);
