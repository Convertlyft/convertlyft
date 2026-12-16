// Today so far (owner, 7 Dec 2026): range=today reads today from midnight up to now, hour by hour, from visits; it is
// labelled NOT complete everywhere and is never compared or fixed. Run: node check-today.mjs
import assert from 'node:assert/strict';
import { asOf, asOfLine } from './format.js';
import { createLive } from './live.js';
import { createAnswers } from './answer.js';
import { createSample } from './sample.js';
import { WS, fakeDb } from './check-fake-db.mjs';
import { move, parse, rangeLabel, toHash } from './state.js';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const T = (s) => Date.parse(s), NOW = T('2026-12-07T15:28:00Z');

await ok('the question: today is never compared or fixed, and is read by the hour', () => {
  const st = parse(`#/workbench?src=live&ws=${WS}&range=today&cmp=1&to=2026-12-01&grain=day`);
  assert.equal(st.range, 'today');
  assert.equal(st.compare, false);
  assert.equal(st.to, null);
  assert.equal(st.grain, 'hour');
  assert.equal(rangeLabel('today'), 'Today so far');
  assert.throws(() => move(st, 'compare', 'on'), /not complete/);
  assert.throws(() => move(st, 'fix', '2026-12-01'), /always ends now/);
  const week = move(move(parse(`#/workbench?src=live&ws=${WS}&range=7d`), 'compare', 'on'), 'fix', '2026-12-01');
  const moved = move(week, 'range', 'today');
  assert.deepEqual([moved.compare, moved.to, moved.grain], [false, null, 'hour'], 'moving to today turns compare and fixed days off');
  assert.equal(move(st, 'show', 'cmp=1').compare, false, 'a shown question keeps today and drops compare');
  assert.match(toHash(moved), /range=today/);
});

await ok('the live window: UTC midnight up to now, rounded up to the next hour', () => {
  const w = createLive(null, { now: NOW }).window('today');
  assert.deepEqual(w, { from: T('2026-12-07T00:00:00Z'), to: T('2026-12-07T16:00:00Z'), today: true });
  assert.equal(createLive(null, { now: T('2026-12-07T00:00:00Z') }).window('today').to, T('2026-12-07T01:00:00Z'), 'just after midnight: one hour');
});

await ok('a site that counts its own days: its own midnight, read from visits', async () => {
  const dubaiMidnight = T('2026-12-06T20:00:00Z');
  const db = { query: async (sql) => {
    assert.match(sql, /from wb_visitor_day_state/);
    return { rows: [{ zone: 'Asia/Dubai', d1: '2026-12-07', fresh: true, through_ok: true, edges: [dubaiMidnight - 2 * 864e5, dubaiMidnight - 864e5, dubaiMidnight] }] };
  } };
  const w = await createLive(db, { now: NOW }).windowFor({ ws: WS, range: 'today', to: null, grain: 'hour', compare: false });
  assert.equal(w.from, dubaiMidnight);
  assert.equal(w.to, dubaiMidnight + 20 * 36e5, '19:28 in Dubai rounds up to 20:00');
  assert.deepEqual([w.zone, w.d0, w.d1, w.built, w.per, w.today], ['Asia/Dubai', '2026-12-07', '2026-12-08', false, 0, true]);
  assert.match(w.days.why, /today is still filling/);
});

await ok('the stamp says NOT complete and ends at the read', () => {
  const a = asOf({ from: T('2026-12-07T00:00:00Z'), to: T('2026-12-07T16:00:00Z'), source: 'live', days: null, readAt: NOW, today: true });
  assert.equal(a.partial, true);
  assert.equal(a.complete_through, '2026-12-07T15:28:00Z');
  assert.equal(asOfLine(a), 'As of: today so far, NOT complete (7 Dec from 00:00 to 15:28 UTC; still filling, so it is not compared with earlier days); read from the visit table at 7 Dec 2026, 15:28 UTC.');
  assert.equal(asOf({ from: 0, to: 864e5, source: 'sample', days: null, readAt: NOW, today: true }).partial, undefined, 'sample data is never partial');
});

await ok('a live answer for today: hour buckets, no period before, the stamp partial', async () => {
  const real = Date.now;
  Date.now = () => NOW;
  try {
    const a = await createAnswers({ sample: createSample(), live: createLive(fakeDb()) }).answer(`#/workbench?src=live&ws=${WS}&range=today&cmp=1`);
    assert.equal(a.buckets.length, 16, '00:00 to 16:00 UTC');
    assert.equal(a.prev, null);
    assert.equal(a.asOf.partial, true);
  } finally { Date.now = real; }
});

console.log(`check-today: ${passed} checks passed`);
