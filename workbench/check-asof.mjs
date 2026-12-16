// CVL-994 A5: every answer says how fresh it is (audit 30 Nov, item 3): the days it counts and their zone, the moment
// the data is complete through, where it was read and when. The same stamp reaches the screen (/api/model), the
// terminal and scripts (/api/answer, wb), an AI through MCP (wb text), a funnel, and the CSV's heading.
// Run: node check-asof.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { SAMPLE_COPIED, asOf, asOfLine } from './format.js';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const T = (s) => Date.parse(s);

await ok('the stamp: days and zone, complete through, where and when it was read', () => {
  const live = asOf({ from: T('2026-11-23T00:00:00Z'), to: T('2026-11-30T00:00:00Z'), zone: null, source: 'live', days: null, readAt: T('2026-11-30T19:40:12Z') });
  assert.deepEqual(live, { from_day: '2026-11-23', to_day: '2026-11-29', zone: 'UTC', complete_through: '2026-11-29T23:59:59Z', read_from: 'the visit table', read_at: '2026-11-30T19:40:12Z' });
  assert.equal(asOfLine(live), 'As of: complete through 29 Nov 2026, 23:59 UTC (whole days 23 Nov to 29 Nov, UTC); read from the visit table at 30 Nov 2026, 19:40 UTC.');
  const zoned = asOf({ from: T('2026-11-22T13:00:00Z'), to: T('2026-11-29T13:00:00Z'), source: 'live', days: { zone: 'Australia/Sydney', source: 'day tables' }, readAt: T('2026-11-30T19:40:12Z') });
  assert.equal(zoned.zone, 'Australia/Sydney');
  assert.equal(zoned.read_from, 'the day tables');
  assert.equal(zoned.from_day, '2026-11-23');
  assert.equal(zoned.to_day, '2026-11-29');
  assert.equal(asOfLine(zoned), 'As of: complete through 29 Nov 2026, 23:59 Australia/Sydney (whole days 23 Nov to 29 Nov, Australia/Sydney); read from the day tables at 30 Nov 2026, 19:40 UTC.');
  const sample = asOf({ from: T('2026-10-24T00:00:00Z'), to: T('2026-11-21T00:00:00Z'), source: 'sample', days: null, readAt: T('2026-11-30T19:40:12Z') });
  assert.equal(sample.read_from, 'the sample data');
  assert.equal(sample.read_at, new Date(SAMPLE_COPIED).toISOString().replace('.000Z', 'Z'), 'sample is as of its copy, not of the read');
});

await ok('live: the stamp is when the read began, kept with the answer; an opened number is as old as its older read', async () => {
  const { WS, fakeDb } = await import('./check-fake-db.mjs');
  const { createAnswers } = await import('./answer.js'), { createLive } = await import('./live.js'), { createSample } = await import('./sample.js');
  const real = Date.now, t0 = Date.UTC(2026, 10, 30, 19, 0, 0);
  let clock = t0;
  Date.now = () => clock;
  try {
    const answers = createAnswers({ sample: createSample(), live: createLive(fakeDb()) }), q = `#/workbench?src=live&ws=${WS}&range=7d`;
    const first = await answers.answer(q);
    assert.equal(first.asOf.read_at, '2026-11-30T19:00:00Z');
    assert.equal(first.asOf.read_from, 'the visit table');
    clock = t0 + 20000;
    assert.equal((await answers.answer(q)).asOf.read_at, '2026-11-30T19:00:00Z', 'an answer kept from a moment ago keeps its read\'s time');
    clock = t0 + 30000;
    const opened = await answers.answer(`${q}&open=1&o=device:is:Desktop`);
    assert.equal(opened.asOf.read_at, '2026-11-30T19:00:00Z', 'the totals (read at 19:00:00) and the users behind the number (19:00:30): the older');
    clock = t0 + 120000;
    assert.equal((await answers.answer(q)).asOf.read_at, '2026-11-30T19:02:00Z', 'after a minute it is read again, and says so');
  } finally { Date.now = real; }
});

// The same stamp from every door of a workbench started here (sample data, spare port).
const PORT = 3189, BASE = `http://127.0.0.1:${PORT}`, HOME = mkdtempSync(`${tmpdir()}/wb-asof-`);
const server = spawn(process.execPath, ['serve.mjs'], { cwd: import.meta.dirname, env: { PATH: process.env.PATH, PORT, WB_NO_LIVE: '1', HOME, WB_TMUX_SESSION: `wb-asof-${PORT}` }, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', reject); setTimeout(() => reject(new Error('no start')), 20000); });
  const get = async (p) => (await fetch(BASE + p)).json();
  await ok('the screen, scripts and a funnel carry it', async () => {
    const model = await get('/api/model'), plain = await get('/api/answer'), funnel = await get('/api/funnel?step=page:/&step=event:purchase');
    for (const [name, x] of [['model', model.asOf], ['answer', plain.as_of], ['funnel', funnel.as_of]]) {
      assert.ok(x, `${name} has the stamp`);
      assert.match(x.complete_through, /^\d{4}-\d{2}-\d{2}T23:59:59Z$/, name);
      assert.equal(x.read_from, 'the sample data', name);
    }
    assert.deepEqual(plain.as_of, model.asOf, 'one stamp for one question');
  });
  await ok('the terminal and MCP print it', async () => {
    for (const name of ['workbench_where', 'workbench_answer']) {
      const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }) });
      const text = (await r.json()).result.content[0].text;
      assert.match(text, /As of: complete through \d{1,2} \w{3} \d{4}, 23:59 UTC/, name);
    }
  });
} finally {
  server.kill();
  rmSync(HOME, { recursive: true, force: true });
}

await ok('the CSV heading and the funnel line carry it', () => {
  assert.match(readFileSync(new URL('./export.js', import.meta.url), 'utf8'), /asOfLine\(model\.asOf\)/);
  assert.match(readFileSync(new URL('./wb.mjs', import.meta.url), 'utf8'), /asOfLine\(f\.as_of\)/);
  assert.match(readFileSync(new URL('./results.js', import.meta.url), 'utf8'), /asOfLine\(model\.asOf\)/, 'the status line shows it on hover');
});

console.log(`check-asof: ${passed} checks passed`);
