// The checks the workbench must never fail: the roll-up agrees with the raw
// events, and a number agrees with the list behind it.
// Run: node check.mjs
import assert from 'node:assert/strict';
import { buildData, CONVERTS, DAY, END } from './data.js';
import { createEngine } from './engine.js';
import { timeline } from './rollup.js';
import { DIMENSIONS } from './defs.js';
import { createLive, quietNow } from './live.js';
import { createSample } from './sample.js';
import { createAnswers, plain } from './answer.js';
import { move, parse, toHash, describe, sealed } from './state.js';
import { change, showChange, showDelta, tick } from './format.js';
import { createAccess } from './access.mjs';
import { parseStep, parseSteps, walk } from './funnel.js';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { createNotes } from './notes.mjs';
import { canExport, tableText } from './export.js';
import { fill, notesSuite } from './check-notes.mjs';
import { join as joinTitle, projectName, projectsOf, split as splitTitle } from './project.js';
import { WS, fakeDb } from './check-fake-db.mjs';

const data = buildData();
const e = createEngine(data);
const from = END - 28 * DAY, to = END;
const T = e.table(from, to);
const all = e.select(T);
const total = e.measure(T, all);
assert.ok(total.users > 15000, 'the sample has users in the last 28 days');

// 1. The roll-up agrees with a plain recount of the raw events.
const ev = data.events, people = new Set(), buyers = new Set(), visitsSeen = new Set();
let rawEvents = 0;
for (let i = 0; i < ev.n; i++) {
  if (ev.ts[i] < from || ev.ts[i] >= to) continue;
  rawEvents++;
  people.add(ev.user[i]);
  visitsSeen.add(ev.visit[i]);
  if (CONVERTS[ev.type[i]]) buyers.add(ev.user[i]);
}
assert.equal(total.users, people.size, 'one row per user who had an event');
assert.equal(total.events, rawEvents, 'every event is counted once');
assert.equal(total.visits, visitsSeen.size, 'every visit is counted once');
assert.equal(total.converted, buyers.size, 'converted users match the raw conversions');

// 2. Every grouped number equals its own list, and each user lands in exactly one group.
for (const keys of [['first_channel'], ['site', 'device'], ['browser'], ['step', 'country']]) {
  let sum = 0;
  for (const g of e.group(T, all, keys)) {
    const list = e.select(T, keys.map((dim, j) => ({ dim, op: 'is', value: g.values[j] })));
    assert.equal(list.length, g.rows.length, `${keys}: ${g.values} list equals its number`);
    sum += g.rows.length;
  }
  assert.equal(sum, total.users, `${keys}: groups add up to the total`);
}

// 3. "is" and "is not" split the users exactly in two.
const is = e.select(T, [{ dim: 'device', op: 'is', value: 'Mobile' }]);
const not = e.select(T, [{ dim: 'device', op: 'not', value: 'Mobile' }]);
assert.equal(is.length + not.length, total.users, 'is + is not = all');
const tablet = e.select(T, [{ dim: 'device', op: 'is', value: 'Tablet' }]);
assert.equal(e.select(T, [{ dim: 'device', op: 'is', value: 'Mobile' }, { dim: 'device', op: 'is', value: 'Tablet' }]).length, is.length + tablet.length, 'two kept values on one field: Mobile or Tablet');

// 4. Over time: events and visits add up to the total; a day's users equal the list behind that day.
const days = e.activity(T, all, from, DAY, 28)[0];
assert.equal(days.reduce((s, m) => s + m.events, 0), total.events, 'daily events add up');
assert.equal(days.reduce((s, m) => s + m.visits, 0), total.visits, 'daily visits add up');
assert.ok(days.reduce((s, m) => s + m.users, 0) > total.users, 'some users were active on more than one day');
for (const d of [0, 13, 27]) {
  assert.equal(e.usersIn(T, all, from + d * DAY, from + (d + 1) * DAY).length, days[d].users, `day ${d}: the user list equals the number`);
  assert.equal(e.usersIn(T, all, from + d * DAY, from + (d + 1) * DAY, true).length, days[d].converted, `day ${d}: the converted list equals the number`);
}
assert.equal(e.usersIn(T, all, from, to).length, total.users, 'everyone in the table had an event in the dates');

// 5. A split chart loses nobody: the lines add up to the whole for events.
const lineOf = new Int16Array(T.n);
e.group(T, all, ['device']).forEach((g, i) => { for (const r of g.rows) lineOf[r] = i; });
const split = e.activity(T, all, from, DAY, 28, lineOf, 3);
assert.equal(split.flat().reduce((s, m) => s + m.events, 0), total.events, 'split lines add up');

// 6. Facet counts equal the list, for every field in the definition file.
const facets = e.facets(T, all, DIMENSIONS.map((d) => d.key));
for (const d of DIMENSIONS) {
  assert.ok(T.dims[d.key], `${d.key}: the roll-up fills this field`);
  assert.equal(facets[d.key].reduce((s, v) => s + v.n, 0), total.users, `${d.key}: facet counts add up`);
  const top = facets[d.key][0];
  assert.equal(e.select(T, [{ dim: d.key, op: 'is', value: top.value }]).length, top.n, `${d.key}: top value count equals its list`);
}

// 7. One user's row agrees with that user's own events.
const row = all[Math.floor(all.length / 2)], story = timeline(data, T.id[row], from, to);
assert.equal(story.length, T.events[row], 'a user row counts that user\'s events');
assert.equal(new Set(story.map((s) => s.visit)).size, T.visits[row], 'and their visits');
assert.equal(new Set(story.map((s) => Math.floor(s.ts / DAY))).size, T.days[row], 'and their active days');

// 8. Revenue is never added across currencies, and the sample is the same on every load.
assert.equal(total.currency, 'mixed');
assert.equal(total.revenue, null);
assert.equal(buildData().n, data.n);

// 9. The moves, without a server: every change a click or a command makes, made one way.
{
  const st = parse('#/workbench?g=first_channel&f=device:is:Mobile&open=1&on=5&o=first_channel:is:Direct');
  assert.deepEqual(move(st, 'only', 'device', 'Desktop').filters, [{ dim: 'device', op: 'is', value: 'Desktop' }], 'only replaces the earlier pick on that field');
  assert.deepEqual(move(st, 'exclude', 'device', 'Tablet').filters, [{ dim: 'device', op: 'not', value: 'Tablet' }], 'exclude drops the "is" pick and leaves the value out');
  assert.deepEqual(move(st, 'flip', 'device', 'is').filters, [{ dim: 'device', op: 'not', value: 'Mobile' }], 'flip turns is into is not');
  const both = move(st, 'also', 'device', 'Tablet');
  assert.deepEqual(both.filters, [{ dim: 'device', op: 'is', value: 'Mobile' }, { dim: 'device', op: 'is', value: 'Tablet' }], 'also keeps a second value on the field: Mobile or Tablet');
  assert.equal(both.open, null, 'and closes the open number, as any change of who is counted does');
  assert.deepEqual(move(both, 'also', 'device', 'Tablet').filters, both.filters, 'keeping a kept value again changes nothing');
  assert.deepEqual(move(move(st, 'exclude', 'device', 'Tablet'), 'also', 'device', 'Tablet').filters.filter((f) => f.value === 'Tablet'), [{ dim: 'device', op: 'is', value: 'Tablet' }], 'also takes the value off the list left out');
  assert.deepEqual(move(both, 'exclude', 'device', 'Mobile').filters, [{ dim: 'device', op: 'is', value: 'Tablet' }], 'exclude takes one of several kept values out of the kept list');
  const out2 = move(move(st, 'exclude', 'device', 'Tablet'), 'exclude', 'device', 'Desktop');
  assert.deepEqual(move(out2, 'flip', 'device', 'not').filters, [{ dim: 'device', op: 'is', value: 'Tablet' }, { dim: 'device', op: 'is', value: 'Desktop' }], 'flip keeps every value: is not Tablet or Desktop becomes is Tablet or Desktop');
  assert.deepEqual(move(move(out2, 'flip', 'device', 'not'), 'flip', 'device', 'is').filters, out2.filters, 'and flipping back restores the question');
  assert.equal(move(move(st, 'exclude', 'country', 'France'), 'drop', 'country', 'not').filters.length, 1, 'drop takes one operator off a field');
  assert.equal(move(st, 'drop').filters.length, 0, 'drop with nothing takes every filter off');
  assert.deepEqual(move(st, 'group', ['device', 'country', 'city']).group, ['device', 'country'], 'group sets at most two fields');
  assert.deepEqual(move(st, 'group', ['device'], true).group, ['first_channel', 'device'], 'a click adds a field');
  assert.deepEqual(move(st, 'group', ['first_channel'], true).group, [], 'a second click takes it away');
  assert.deepEqual(move(st, 'group', ['none']).group, [], 'group none');
  const live = move(st, 'source', 'live');
  assert.equal(toHash(live), '#/workbench?src=live', 'live starts clean, on its own default range');
  assert.equal(live.range, '7d', 'which is 7 days');
  assert.equal(move(live, 'source', 'sample').range, '28d', 'and sample on 28');
  const WS = '00000000-0000-4000-8000-000000000001';
  assert.equal(toHash(move(st, 'site', WS)), `#/workbench?src=live&ws=${WS}`, 'a site from sample switches to live');
  assert.equal(move({ ...live, ws: WS, filters: [{ dim: 'device', op: 'is', value: 'Mobile' }] }, 'site', WS).filters.length, 0, 'a new site clears the filters');
  assert.equal(toHash(move(move(st, 'range', '45d'), 'reset')), '#/workbench', 'reset is the starting question for the source');
  assert.equal(move(st, 'range', '1d').grain, 'hour', 'a range brings a grain that fits it');
  assert.throws(() => move(st, 'range', '5000d'), (e) => e.code === 400, 'a range past three years is refused');
  assert.throws(() => move(st, 'measure', 'profit'), (e) => e.code === 400, 'an unknown measure is refused');
  assert.throws(() => move(st, 'rm', '-rf'), (e) => e.code === 400, 'an unknown move is refused');
  assert.throws(() => move(st, 'toString'), (e) => e.code === 400, 'so is a name every object has');
  assert.equal(move(st, 'compare', 'on').compare, true);
  assert.equal(move({ ...live, range: '14d' }, 'show', 'g=device&m=rate').range, '14d', 'show keeps the range unless the text names one');
  assert.equal(move(live, 'show', 'g=device&range=90d').range, '90d', 'and takes it when it does');
  // The users behind an open number stay open while the question around them does not change who is counted.
  for (const [name, ...args] of [['measure', 'visits'], ['compare', true], ['group', ['device']]]) assert.ok(move(st, name, ...args).open, `${name} keeps the open number`);
  for (const [name, ...args] of [['only', 'device', 'Tablet'], ['range', '7d'], ['drop'], ['reset']]) assert.equal(move(st, name, ...args).open, null, `${name} closes it`);
  assert.equal(describe(st), 'Last 28 days · grouped by First channel · Device is Mobile');
  assert.equal(describe(move(st, 'also', 'device', 'Tablet')), 'Last 28 days · grouped by First channel · Device is Mobile or Tablet', 'several values on a field read as one cut, as on the screen');
}

// 10. One Answer module for both sources. A fake database stands in for live, with
//     realistic non-empty counts; production is never touched. It counts its reads.

{
  const db = fakeDb(), sample = createSample();
  const answers = createAnswers({ sample, live: createLive(db) });
  // Shapes: every key on one side is on the other, all the way down. A null on one side (no site on sample) is allowed, and so is an empty list or map.
  const same = (x, y, path) => {
    if (x == null || y == null) return;
    if (Array.isArray(x)) { assert.ok(Array.isArray(y), `${path} is a list in both`); if (x.length && y.length) same(x[0], y[0], `${path}[0]`); return; }
    if (typeof x === 'object' && (!Object.keys(x).length || !Object.keys(y).length)) return; // a map keyed by data (revenue by currency) may be empty
    if (typeof x === 'object') { assert.deepEqual(Object.keys(x).sort(), Object.keys(y).sort(), `${path} has the same keys`); for (const k of Object.keys(x)) same(x[k], y[k], `${path}.${k}`); return; }
    assert.equal(typeof x, typeof y, `${path} is the same type`);
  };
  for (const q of ['', 'g=first_channel', 'g=first_channel&g=device&cmp=1', 'f=device:is:Mobile&m=rate', 'cmp=1&sort=delta.desc', 'range=1d', 'open=1&on=2&o=first_channel:is:Direct', 'g=device&open=1&ow=converted']) {
    const s = await answers.answer(`#/workbench?range=7d&${q}`), l = await answers.answer(`#/workbench?src=live&ws=${WS}&${q}`);
    same(s, l, `answer(${q || 'plain'})`);
    same(plain(s), plain(l), `plain(${q || 'plain'})`);
    assert.equal(l.series.length, l.view.group.length ? 5 : l.view.compare ? 2 : 1, `${q}: live lines are the top four and Other`);
    assert.equal(l.table.length, l.view.group.length ? (l.view.group.length === 2 ? 12 : 6) : l.buckets.length, `${q}: live table rows`);
    if (l.view.group.length) assert.equal(l.table.reduce((n, r) => n + r.m.users, 0), l.table.length === 6 ? 1500 : 2400, `${q}: rows are read from the groups`);
  }
  assert.equal((await answers.answer(`#/workbench?src=live&ws=${WS}&g=first_channel`)).series[4].name, 'Other (2)', 'the rest fold into Other');

  // The screen's question and the terminal's question are one read: the screen asks for its
  // address, the program holds the checked question, the terminal reads that. A measure, a sort
  // and "show all" cost nothing more, and the field list is a read of its own, also kept.
  db.calls.main = 0; db.calls.values = 0;
  const screen = `#/workbench?src=live&ws=${WS}&range=14d&g=device&f=first_channel:is:Direct`;
  const held = answers.check(screen).question;
  const [onScreen, terminal] = await Promise.all([answers.answer(screen), answers.answer(held).then(plain)]);
  assert.equal(db.calls.main, 1, 'the screen and the terminal cost one live read');
  assert.equal(terminal.total.users, onScreen.total.users, 'and read the same number');
  await answers.answer(`${screen}&m=rate`);
  await answers.answer(`${screen}&sort=visits.desc&all=1`);
  assert.equal(db.calls.main, 1, 'a measure, a sort and show-all cost no read');
  assert.doesNotMatch(db.calls.sql[0], /'facets'|partition by k/, 'the field lists are not in the answer read');
  await Promise.all([answers.values(screen, 'device'), answers.values(`${screen}&m=rate`, 'device'), answers.values(held, 'device')]);
  assert.equal(db.calls.values, 1, 'one field list is one read, shared');
  assert.equal(db.calls.main, 1, 'and it never re-reads the answer');
  const either = '&g=device&f=device:is:Mobile&f=device:is:Tablet&open=1&o=device:is:Tablet', inside = await answers.answer(`#/workbench?range=7d${either}`);
  assert.equal(inside.drill.count, inside.table.find((r) => r.values[0] === 'Tablet').m.users, 'a row opened inside "Mobile or Tablet" lists that row\'s users, not both values');
  await answers.answer(`#/workbench?src=live&ws=${WS}&range=7d${either}`);
  assert.match(db.calls.sql.at(-1), /from f where device in \('Tablet'\)/, 'live narrows the question\'s users to the row the same way');
  const kept = await answers.values(`${screen}&f=device:is:Mobile`, 'device');
  assert.deepEqual(kept.known, ['Mobile', 'Desktop', 'Tablet'], 'a field list is counted without its own filter, so the other values can be kept too');
  assert.equal(db.calls.values, 1, 'and it is the same read as the list without that filter');
  await answers.answer(`${screen}&f=device:is:Mobile&f=device:is:Tablet`);
  assert.match(db.calls.sql.at(-1), /device in \('Mobile', 'Tablet'\)/, 'live reads two kept values on one field as A or B');
  const reads = db.calls.main;
  await answers.answer(screen.replace('14d', '28d'));
  assert.equal(db.calls.main, reads + 1, 'a new range is a new read');
  assert.equal(answers.fields(`#/workbench?src=live`).fields.length, 16, 'the live field list needs no read'); // CVL-994 A7: step; CVL-1057: browser, os

  // A cut live cannot make is taken out and reported, and the rows are indexed by what was answered.
  db.calls.main = 0;
  const odd = await answers.answer(`#/workbench?src=live&ws=${WS}&g=language&f=currency:is:USD&f=device:is:Mobile&m=revenue`); // CVL-1057: browser and OS are live fields now
  // CVL-994 B4: revenue is a live measure now, so only the grouping and the filter live lacks are taken out.
  assert.deepEqual(odd.dropped.map((d) => d.what), ['group', 'filter'], 'the grouping and the filter it lacks are reported; revenue is kept');
  assert.equal(odd.view.measure, 'revenue', 'revenue is answered live');
  assert.equal(odd.question, `#/workbench?src=live&ws=${WS}&m=revenue&f=device%3Ais%3AMobile`, 'the answer says which question it answered');
  assert.equal(odd.table[0].t != null && odd.view.group.length === 0, true, 'the table is by day, as answered, not grouped as asked');
  assert.doesNotMatch(db.calls.sql.at(-1), /language|'USD'/, 'the field it lacks never reaches the database');
  await assert.rejects(createLive(db).counts(parse('#/workbench?src=live&g=language'), { from: 0, to: 1, step: 1, count: 1 }), /cannot group or filter by language/, 'behind that, live itself refuses a field it lacks');
  assert.equal(quietNow(Date.UTC(2026, 0, 1, 5, 0)), true, '05:00 UTC is in the quiet window');
  assert.equal(quietNow(Date.UTC(2026, 0, 1, 6, 30)), false, '06:30 UTC is not');
  // CVL-1065: a funnel of more than 28 days is refused for its length at any hour. In the quiet window the hours used
  // to answer first ("wait until 06:30"), and after 06:30 the same funnel was refused for its 28 days anyway. Any
  // other read of more than 28 days still waits there. The clock is pinned: live reads Date.now for the hour.
  { const clock = Date.now, long = parse(`#/workbench?src=live&ws=${WS}&range=90d`), win = { from: 0, to: 1, step: 1, count: 1 };
    try {
      for (const [hour, when] of [[5, 'in the quiet window'], [12, 'at noon']]) {
        Date.now = () => Date.UTC(2026, 0, 1, hour, 0);
        await assert.rejects(createLive(db).funnel(long, win, ['page:/', 'event:purchase']), (x) => x.code === 422 && /at most 28 days/.test(x.message), `${when} a funnel of 90 days is told its 28 days`);
      }
      Date.now = () => Date.UTC(2026, 0, 1, 5, 0);
      await assert.rejects(createLive(db).counts(long, win), (x) => x.code === 503 && /04:45 and 06:30 UTC/.test(x.message), 'another read of 90 days still waits in the quiet window');
      // And only there (Bugs Lead's, from the review): nothing held that the window ends, so a window of all day went unseen.
      Date.now = () => Date.UTC(2026, 0, 1, 12, 0);
      await assert.doesNotReject(createLive(db).counts(long, win), 'at noon a read of 90 days is answered, not told to wait');
    } finally { Date.now = clock; } }

  // Revenue sorts by one currency, never across: rows without that currency go last.
  const rev = await answers.answer('#/workbench?g=country&m=revenue&sort=revenue.desc');
  assert.equal(rev.sort.key, 'rev:USD', 'a revenue sort is a sort by one currency');
  const usd = rev.table.map((r) => r.m.byCurrency.find(([c]) => c === 'USD')?.[1] ?? null);
  assert.ok(usd.every((v, i) => i === 0 || v == null || (usd[i - 1] != null && usd[i - 1] >= v)), 'USD amounts fall down the table, rows with none at the end');
  const aed = await answers.answer('#/workbench?g=country&m=revenue&sort=rev:AED.desc');
  assert.equal(aed.table[0].values[0], 'United Arab Emirates', 'sorting by AED ranks AED amounts');

  // Fixed days and an opened user live in the question, never in a plain address: the page seals them.
  const pinned = parse('#/workbench?range=7d&to=2026-11-10&open=1&ou=u_123');
  assert.deepEqual([pinned.to, pinned.open.user], ['2026-11-10', 'u_123'], 'a fixed day and an opened user are read');
  assert.deepEqual(parse(toHash(pinned)), pinned, 'and written back the same');
  assert.equal(parse('#/workbench?to=2026-02-30').to, null, 'a day that does not exist is dropped');
  assert.equal(parse('#/workbench?open=1&ou=%3Cb%3E').open.user, null, 'so is a user id that is not one');
  assert.equal(sealed(pinned) && !sealed(parse('#/workbench?range=7d&open=1')), true, 'only fixed days or an opened user need a sealed link');
  assert.equal(move(pinned, 'fix', null).to, null, 'fix with nothing lets the days roll');
  assert.throws(() => move(pinned, 'fix', '10 Nov'), /YYYY-MM-DD/, 'a fixed day is YYYY-MM-DD');
  assert.equal(move(pinned, 'only', 'device', 'Mobile').open, null, 'a new cut closes the opened user');
  assert.equal(move(pinned, 'show', 'g=device').to, '2026-11-10', 'show keeps the fixed day, as it keeps the range');
  const fixed = await answers.answer('#/workbench?range=7d&to=2026-11-10');
  assert.deepEqual([new Date(fixed.from).toISOString(), new Date(fixed.to).toISOString(), fixed.buckets.length], ['2026-11-04T00:00:00.000Z', '2026-11-11T00:00:00.000Z', 7], 'the days end on the fixed day');
  assert.equal(createSample().window('7d', '2030-01-01').to, END, 'a fixed day never runs past the data');
  assert.ok(createLive(db).window('7d', '2030-01-01').to <= Date.now(), 'nor past yesterday on live');
  db.calls.main = 0;
  const who = `#/workbench?src=live&ws=${WS}&range=21d&open=1`;
  await answers.answer(who); await answers.answer(`${who}&ou=u_1`); await answers.answer(`${who}&ou=u_2`);
  assert.equal(db.calls.main, 1, 'opening one user after another costs no read');
  const mob = parse('#/workbench?range=7d&f=device:is:Mobile'), devices = await answers.values(toHash(mob), 'device'), plainList = await answers.values('#/workbench?range=7d', 'device');
  assert.deepEqual(devices.values, plainList.values, 'on sample too, a field list ignores its own filter');
  assert.ok((await answers.values(toHash(mob), 'first_channel')).values[0].n < plainList.values.reduce((n, v) => n + v.n, 0), 'but other fields are counted among the users kept');
  await answers.values(`#/workbench?range=7d&to=2026-11-10`, 'device');
  assert.notDeepEqual((await answers.values('#/workbench?range=7d&to=2026-11-10', 'device')).values, (await answers.values('#/workbench?range=7d', 'device')).values, 'a field list follows the fixed days');

  // An open number's users are read apart from the rest: opening a number on a question already
  // read, or paging its users, reads only the users; closing it reads nothing. A link that opens a
  // number at once is still one read, and closing that number reads nothing either.
  {
    db.calls.main = 0; db.calls.users = 0;
    const shut = `#/workbench?src=live&ws=${WS}&range=12d&g=device&cmp=1`, opened = `${shut}&open=1&on=2&o=device:is:Mobile`;
    const before = await answers.answer(shut), a = await answers.answer(opened);
    assert.deepEqual([db.calls.main, db.calls.users], [1, 1], 'opening a number reads only its users');
    assert.doesNotMatch(db.calls.sql.at(-1), /'groups'|'time'|'prev'/, 'that read skips the groups, the time series and the period before');
    assert.deepEqual([a.drill.count, a.table, a.total], [2, before.table, before.total], 'the users land beside the same table and totals');
    await answers.answer(opened, 50);
    assert.deepEqual([db.calls.main, db.calls.users], [1, 2], 'the next page of users reads only that page');
    await answers.answer(`${opened}&ou=u_1&m=rate`); await answers.answer(shut);
    assert.deepEqual([db.calls.main, db.calls.users], [1, 2], 'opening a user, a measure and closing the number read nothing');
    const link = `#/workbench?src=live&ws=${WS}&range=13d&open=1&o=device:is:Mobile`;
    await answers.answer(link); await answers.answer(link.replace(/&open=.*/, '')); await answers.answer(link);
    assert.deepEqual([db.calls.main, db.calls.users], [2, 2], 'a link with a number open is one read; closing and reopening it read nothing');
    const s1 = await answers.answer('#/workbench?range=12d&g=device'), s2 = await answers.answer('#/workbench?range=12d&g=device&open=1&o=device:is:Mobile');
    assert.equal(s2.drill.count, s1.table.find((r) => r.values[0] === 'Mobile').m.users, 'on sample too, a number read apart equals its list');
    same(s2, a, 'answer with users read apart');
    assert.deepEqual(a.drill.rows.map((r) => [r.landing, r.is_new]), [['/pricing', true], ['/pricing', false]], 'a user row carries the first landing page and whether they are new');
    assert.match(db.calls.sql.at(-1), /first_landing, case when \(select v\.created_at from visitors v where v\.id = f\.visitor_id\) >= [^)]+ then 'New in this period' else 'Seen before' end as is_new/, 'both are read with the list: the landing page from the roll-up, is_new looked up for the page alone');
  }

  // A read nobody waits for any more is withdrawn and forgotten; one that someone still waits for runs on.
  {
    const seen = [];
    const slow = { query: (sql, signal) => new Promise((resolve, reject) => {
      if (/from workspaces/.test(sql)) return resolve({ rows: [{ id: WS, name: 'Fernhill Bikes', site_url: '' }] });
      if (/from wb_visitor_day_state/.test(sql)) return resolve({ rows: [] });
      const t = setTimeout(() => { seen.push('done'); resolve(fakeDb().query(sql)); }, 150);
      signal?.addEventListener('abort', () => { clearTimeout(t); seen.push('stopped'); reject(Object.assign(new Error('x'), { name: 'AbortError' })); });
    }) };
    const quick = createAnswers({ sample, live: createLive(slow) });
    const q1 = `#/workbench?src=live&ws=${WS}&range=9d`;
    const a = new AbortController(), p = quick.answer(q1, 0, a.signal);
    setTimeout(() => a.abort(), 20);
    await assert.rejects(p, { name: 'AbortError' }, 'the asker that left stops waiting at once');
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(seen, ['stopped'], 'and the read is stopped, since nobody else wanted it');
    seen.length = 0;
    await quick.answer(q1);
    assert.deepEqual(seen, ['done'], 'asked again, it is read afresh: a withdrawn read is not kept');
    seen.length = 0;
    const q2 = `#/workbench?src=live&ws=${WS}&range=10d`, b = new AbortController();
    const left = quick.answer(q2, 0, b.signal), stays = quick.answer(q2); // the terminal asks the same, with no signal
    setTimeout(() => b.abort(), 20);
    await assert.rejects(left, { name: 'AbortError' });
    assert.equal((await stays).total.users, 2000, 'a read someone still waits for runs to the end');
    assert.deepEqual(seen, ['done'], 'and is not stopped');
  }

  // The public address: only a token Cloudflare Access signed for this app, still valid, opens it.
  {
    const pair = generateKeyPairSync('rsa', { modulusLength: 2048 }), other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const jwk = { ...pair.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
    const gate = createAccess({ host: 'wb.example.com', team: 'team.example.com', aud: 'AUD1', certs: async () => ({ keys: [jwk] }) });
    const now = Math.floor(Date.now() / 1000);
    const jwt = (claims, key = pair.privateKey, kid = 'k1') => {
      const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const body = `${enc({ alg: 'RS256', kid })}.${enc({ iss: 'https://team.example.com', aud: ['AUD1'], exp: now + 600, email: 'owner@example.com', ...claims })}`;
      return `${body}.${createSign('RSA-SHA256').update(body).sign(key).toString('base64url')}`;
    };
    const ask = (token, how = 'header') => gate.who({ headers: how === 'header' ? { 'cf-access-jwt-assertion': token } : { cookie: `a=b; CF_Authorization=${token}` } });
    assert.equal(await ask(jwt({})), 'owner@example.com', 'a good token opens it');
    assert.equal(await ask(jwt({}), 'cookie'), 'owner@example.com', 'from the cookie too');
    assert.equal(await ask(jwt({ aud: ['OTHER'] })), null, 'a token for another app does not');
    assert.equal(await ask(jwt({ iss: 'https://evil.example.com' })), null, 'nor one from another team');
    assert.equal(await ask(jwt({ exp: now - 5 })), null, 'nor an expired one');
    assert.equal(await ask(jwt({}, other.privateKey)), null, 'nor one signed with another key');
    const good = jwt({});
    assert.equal(await ask(good.replace(/\.([^.]+)\./, (m, p) => `.${Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), email: 'x@evil.com' })).toString('base64url')}.`)), null, 'nor a changed one');
    assert.equal(await gate.who({ headers: {} }), null, 'and no token, no entry');
    assert.equal(gate.isPublic({ headers: { host: 'WB.example.com' } }) && !gate.isPublic({ headers: { host: 'localhost:3000' } }), true, 'only the public name is checked');
    assert.equal(createAccess({ host: '', team: '', aud: '' }), null, 'no public address unless it is set up');
  }

  // Funnels: steps are checked; a user moves on one step at a time, in time order, strictly later.
  {
    assert.deepEqual(parseStep('page:/products/*'), { kind: 'page', value: '/products/', prefix: true }, 'a page prefix');
    assert.deepEqual(parseStep('event:add_to_cart'), { kind: 'event', value: 'add_to_cart', prefix: false }, 'an event');
    for (const odd of ['add_to_cart', 'page:/*', 'page:checkout', 'page:/a b', 'event:drop table', 'page:/a*b*']) assert.throws(() => parseStep(odd), (e) => e.code === 400, `"${odd}" is refused`);
    assert.throws(() => parseSteps(['page:/']), /2 to 8 steps/, 'one step is not a funnel');
    const S = parseSteps(['page:/', 'event:add_to_cart', 'event:purchase']);
    const ev = (user, ts, key, path = '/x') => ({ user, ts, key, path });
    assert.deepEqual(walk(S, [
      ev(1, 1, 'pageview', '/'), ev(1, 2, 'add_to_cart'), ev(1, 3, 'purchase'), // all three, in order
      ev(2, 5, 'purchase'), ev(2, 6, 'pageview', '/'), ev(2, 7, 'add_to_cart'), // bought before: only two in order
      ev(3, 9, 'add_to_cart'), ev(3, 8, 'pageview', '/'), // given out of order, still in time order
      ev(4, 4, 'pageview', '/other'), ev(4, 5, 'add_to_cart'), // never saw the first page
      ev(5, 3, 'pageview', '/'), ev(5, 3, 'add_to_cart'), // the same moment is not "later"
    ]), [4, 3, 1], 'each user goes as far as the order allows');
    const f = await createAnswers({ sample, live: null }).funnel('#/workbench', ['page:/', 'event:add_to_cart', 'event:checkout_start', 'event:purchase']);
    assert.ok(f.steps.every((s, i) => i === 0 || s.users <= f.steps[i - 1].users) && f.steps[0].users <= f.users, 'a funnel never grows down its steps');
    assert.ok(f.steps[3].users > 0, 'and sample buyers reach the end');
  }

  // Change figures are plain text: an arrow, never a colour.
  assert.deepEqual([showDelta(0.123), showDelta(-0.5), showDelta(2.5)], ['▲ 12.3%', '▼ 50.0%', '▲ 250%'], 'change is written with an arrow');
  assert.deepEqual([showDelta(0), showDelta(-0.0004)], ['0.0%', '0.0%'], 'no change, or none that shows, has no arrow');
  // A rate moves in percentage points, never as a share of itself: 4.90% to 4.45% is 0.45 points down, not 9.2%.
  assert.ok(Math.abs(change('rate', 0.0445, 0.049) + 0.0045) < 1e-12, 'a rate change is the difference');
  assert.equal(showChange('rate', change('rate', 0.0445, 0.049)), '▼ 0.45 pts', 'and is written in points');
  assert.deepEqual([showChange('rate', 0.0012), showChange('rate', 0), showChange('rate', null)], ['▲ 0.12 pts', '0.00 pts', ''], 'up, no change, nothing to compare');
  assert.equal(showChange('users', change('users', 31769, 25121)), '▲ 26.5%', 'every other measure moves as a share of the earlier value');
  assert.equal(change('users', 5, 0), null, 'and has no change from nothing');
  {
    const rate = await answers.answer('#/workbench?g=country&m=rate&cmp=1&sort=delta.desc');
    const pts = rate.table.map((r) => (r.prev && r.m.rate != null && r.prev.rate != null ? r.m.rate - r.prev.rate : null));
    assert.ok(pts.some((d) => d != null) && pts.every((d, i) => i === 0 || d == null || (pts[i - 1] != null && pts[i - 1] >= d)), 'a rate table sorted by change is sorted by points');
    const days = await answers.answer('#/workbench?range=7d&cmp=1');
    assert.deepEqual([days.buckets[0].full, days.buckets[0].was], ['Sat 14 Nov', 'Sat 7 Nov'], 'each day names the earlier day it is set against');
    assert.equal(plain(days).rows[0].before.users, days.table[0].prev.users, 'and the terminal reads the same earlier numbers');
  }
  // Axis decimals follow the step: whole percents for a 2% step, two places for 0.25%.
  assert.deepEqual([0, 0.02, 0.04, 0.06].map((v) => tick('rate', v, 0.06, null, 0.02)), ['0%', '2%', '4%', '6%'], 'a 2% step has no decimals');
  assert.deepEqual([tick('rate', 0.005, 0.01, null, 0.005), tick('rate', 0.0075, 0.01, null, 0.0025), tick('rate', 0.06000000000000001, 0.06, null, 0.02)], ['0.5%', '0.75%', '6%'], 'a smaller step keeps the places it needs');

  // "Other" stays, flagged when the folded rest outweighs a line drawn on its own.
  for (const q of ['#/workbench?g=country', '#/workbench?g=device', `#/workbench?src=live&ws=${WS}&g=first_channel`]) {
    const a = await answers.answer(q), other = a.series.find((se) => se.other);
    if (!other) continue;
    const drawn = new Set(a.series.filter((se) => !se.other).map((se) => se.name));
    const users = a.table.filter((r) => !drawn.has(r.values[0])).reduce((n, r) => n + r.m.users, 0);
    const beats = a.table.filter((r) => drawn.has(r.values[0]) && r.m.users < users).length;
    assert.deepEqual(other.flag, beats ? { groups: a.table.length - drawn.size, users, beats } : null, `${q}: Other is flagged exactly when it outweighs a drawn line`);
    assert.deepEqual(plain(a).other_flag, other.flag, `${q}: the terminal sees the same flag`);
  }

  // A file is written for sample data only; live rows go to the clipboard. Either way the question and its days head the rows.
  {
    const sam = await answers.answer('#/workbench?g=device'), liv = await answers.answer(`#/workbench?src=live&ws=${WS}&g=first_channel`);
    assert.equal(canExport(sam), true, 'sample data can be exported to a file');
    assert.equal(canExport(liv), false, 'live data is never exported to a file');
    assert.equal(canExport(null), false, 'no answer, no file');
    const csv = tableText(sam).split('\n'), tsv = tableText(liv, '\t').split('\n');
    assert.equal(csv[0], `Question: ${sam.question},${new Date(sam.from).toISOString().slice(0, 10)} to ${new Date(sam.to - 1).toISOString().slice(0, 10)} (UTC)`, 'the CSV starts with its question and days');
    assert.match(csv[1], /^"?As of: complete through .* read from the sample data at /, 'then how fresh it is (CVL-994 A5)');
    assert.equal(csv.length, sam.table.length + 3, 'then a head and one line per row');
    assert.ok(tsv[0].startsWith(`Question: ${liv.question}\t`) && tsv[1].startsWith('As of: ') && tsv.length === liv.table.length + 3 && tsv[3].endsWith('\tlive, Fernhill Bikes'), 'the copied live table carries its question and says live');
  }

  // The notebook rules, on the memory store (check-notes.mjs runs the same on Postgres).
  await notesSuite(createNotes('', { fill }));
}

// Notebook projects (project.js): a folder is the front of the title, and never anything else.
assert.deepEqual(splitTitle('[Chainstore SEO] Mobile converts worse'), { project: 'Chainstore SEO', name: 'Mobile converts worse' });
assert.deepEqual(splitTitle('Ask: which channel converts?'), { project: null, name: 'Ask: which channel converts?' }, 'a plain title has no project');
assert.deepEqual(splitTitle('[] x'), { project: null, name: '[] x' }, 'empty brackets are not a project');
assert.equal(joinTitle('Chainstore SEO', 'Mobile converts worse'), '[Chainstore SEO] Mobile converts worse');
assert.equal(joinTitle(null, ' A note '), 'A note', 'no project: the name alone');
assert.equal(joinTitle('a]b[c', 'x'), '[abc] x', 'brackets cannot be smuggled into a project name');
assert.equal(joinTitle('P', 'x'.repeat(300)).length, 200, 'a title never outgrows the notebook’s 200 characters');
assert.equal(projectName('   '), null);
assert.equal(projectName('a'.repeat(90)).length, 60, 'a project name is at most 60 characters');
for (const t of ['[P] name', 'name', '[P Q] [not] a second project']) assert.equal(joinTitle(splitTitle(t).project, splitTitle(t).name), t, `"${t}" survives a round trip`);
assert.deepEqual(projectsOf([{ title: '[b] 1' }, { title: 'loose' }, { title: '[a] 2' }, { title: '[b] 3' }]), ['a', 'b'], 'projects are listed once, A to Z');
// Renaming an entry keeps its project and never touches the body: the change sent is the title alone.
assert.equal(joinTitle(splitTitle('[P] Ask: old').project, 'New name'), '[P] New name');

// CVL-1001 (Data Cost Wind-down, 24 Nov): every read through operator.click_targets or operator.page_scroll is bounded on
// received_at, the column events_v2 is partitioned by. Without it a read plans every partition the site ever wrote to
// [removed when published: a note that named a real site or a private business detail]
{
  const { createHeat } = await import('./heat.js');
  const sent = [];
  const heat = createHeat({ query: async (sql) => { sent.push(sql); return { rows: [{ pages: [], heat: { elements: [] }, hosts: [], reach: { reached: [] } }], ms: 0 }; } }, () => ({ from: END - 28 * DAY, to: END }));
  const v = { src: 'live', ws: '00000000-0000-4000-8000-000000000000', range: '28d' };
  for (const read of [() => heat.pages(v), () => heat.clicks(v, { path: '/' }), () => heat.clicks(v, { path: '/', device: 'mobile' }), () => heat.outbound(v),
    () => heat.outbound(v, { path: '/' }), () => heat.scroll(v, { path: '/' }), () => heat.friction(v), () => heat.recordedFor(v, [v.ws]), () => heat.recordedVisits(v, ['s'])]) await read();
  const raw = sent.flatMap((q) => [...q.matchAll(/from operator\.(click_targets|page_scroll)\b([\s\S]{0,600})/g)].map((m) => [m[1], m[2]]));
  assert.deepEqual([...new Set(raw.map(([view]) => view))].sort(), ['click_targets', 'page_scroll'], 'heat.js reads both raw views (names, scroll), and nothing else does here');
  for (const [view, rest] of raw) assert.match(rest, /^\s+where [\s\S]*?received_at >= '[^']+'(::\w+)? and received_at < '[^']+'/, `the ${view} read is bounded on received_at`);
}

console.log(`ok: ${total.users} users rolled up from ${rawEvents} events in the last 28 days (${data.n} sample events in all), ${DIMENSIONS.length} fields checked; moves, one answer shape for both sources, one read per question, notebook, no live file`);
