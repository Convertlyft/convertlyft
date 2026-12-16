// CVL-994 B4: live revenue and the average order, per currency, as the product counts revenue.
//   1. The read: the site's purchase stage (operator.purchase_stage, 0613), a revenue, internal events left out, the
//      product's received_at bounds; each purchase goes to its user. A currency that could not be read is kept as
//      "currency unknown" (CVL-1061, part 4 below).
//   2. The answer: the total is the product's (every purchase of the dates) when there is no filter, and what no counted
//      user made is its own last row, so the rows add up to it; never added across currencies; the average order is a
//      currency's amount over its orders. With a filter, the total is the filtered users' purchases and there is no such row.
//   3. Per funnel step: what the people who reached it bought. Per hour or day: a purchase whose bucket has no visit row
//      still counts. The sample data gives the average order too. The copied table has both.
// The same numbers on a real Postgres, against the product's own statement: check-revenue-pg.mjs (needs WB_CHECK_PG_URL).
// Run: node check-revenue.mjs
import assert from 'node:assert/strict';
import { createLive } from './live.js';
import { createAnswers, GAP_ROW, plain } from './answer.js';
import { createSample } from './sample.js';
import { firstRows, tableText } from './export.js';
import * as F from './format.js';
import { NO_CURRENCY } from './defs.js';

const WS = '00000000-0000-4000-8000-000000000001', D = 864e5;
const sample = createSample();
const M = (users, conv = 0) => ({ users, visits: users, events: users * 3, converted: conv });

/** A database that answers every site-data read with `model` (and `funnel`), and records the SQL. */
function standIn(model, funnel = null) {
  const sql = [];
  return { sql, query: async (q) => {
    if (/from wb_visitor_day_state|from wb_visitor_day_dirty/.test(q)) return { rows: [] };
    if (/from workspaces/.test(q)) return { rows: [{ id: WS, name: 'Fernhill Bikes', site_url: 'https://fernhill.example' }] };
    sql.push(q);
    return { rows: [{ model: structuredClone(model), funnel: structuredClone(funnel), facet: { values: [], count: 0 } }], ms: 1 };
  } };
}
const BASE = { in_range: 9, total: M(9, 3), prev: null, groups: [], groups_prev: [], time: [], time_prev: [], drill: null,
  rev: [['EUR', 30.5, 2], ['USD', 5, 1]], rev_all: [['EUR', 40.5, 3], ['USD', 5, 1]], rev_prev: [], rev_all_prev: [],
  groups_rev: [], groups_rev_prev: [], time_rev: [], time_rev_prev: [] };
const Q = `#/workbench?src=live&ws=${WS}&range=7d&to=2026-11-20`;

// 1. The read.
{
  const db = standIn(BASE), live = createLive(db);
  assert.ok(live.measures.includes('revenue') && live.measures.includes('aov'), 'live answers revenue and the average order');
  const win = { ...live.window('7d', '2026-11-20'), step: D, count: 7 };
  await live.counts({ src: 'live', ws: WS, range: '7d', to: '2026-11-20', grain: 'day', group: [], filters: [], compare: false, open: null }, win);
  const q = db.sql[0];
  assert.match(q, /from operator\.event_props p\s+join operator\.purchase_stage ps on ps\.workspace_id = p\.workspace_id and ps\.stage_id = p\.stage_id/, 'the purchase stage, as the product picks it');
  assert.match(q, /p\.revenue is not null and not p\.is_internal/, 'a revenue; internal events left out');
  // CVL-1061: a purchase whose currency could not be read is kept, under its own key, and none is left out for it.
  assert.match(q, /select p\.visitor_id, coalesce\(p\.currency, 'currency unknown'\) as currency, p\.revenue, p\.occurred_at from operator\.event_props p/, 'a currency that could not be read has its own key');
  assert.doesNotMatch(q, /p\.currency is not null/, 'no purchase is left out for its currency');
  assert.ok(q.includes(`p.occurred_at >= '${new Date(win.from).toISOString()}'`) && q.includes(`p.occurred_at < '${new Date(win.to).toISOString()}'`), 'the dates of the question');
  assert.ok(q.includes(`p.received_at >= '${new Date(win.from - D).toISOString()}'`) && q.includes(`p.received_at < '${new Date(win.to + 31 * D).toISOString()}'`), 'the product\'s received_at bounds');
  assert.match(q, /p p join f f using \(visitor_id\)/, 'each purchase goes to its user');
  assert.doesNotMatch(q, /properties/, 'the events\' free-form properties are never named');
}

// 2. The answer, grouped by device, no filter.
{
  const model = { ...BASE, groups: [{ g0: 'Mobile', g1: null, ...M(5, 2) }, { g0: 'Desktop', g1: null, ...M(4, 1) }],
    groups_rev: [['Mobile', null, 'EUR', 20.5, 1], ['Desktop', null, 'EUR', 10, 1], ['Desktop', null, 'USD', 5, 1]] };
  const a = await createAnswers({ sample, live: createLive(standIn(model)) }).answer(`${Q}&g=device&m=revenue`);
  assert.deepEqual(a.total.byCurrency, [['USD', 5, 1], ['EUR', 40.5, 3]], 'the total is every purchase of the dates, per currency (USD first)');
  assert.equal(a.total.currency, 'mixed', 'two currencies are never one number');
  assert.equal(a.total.revenue, null);
  assert.equal(a.total.aov, null, 'nor one average order');
  assert.deepEqual(F.aovParts(a.total), ['$5', 'EUR 14'], 'the average order per currency: 40.5 over 3 orders');
  const last = a.table.at(-1);
  assert.equal(last.gap, true, 'the purchases no counted user made are the last row');
  assert.equal(last.label, GAP_ROW);
  assert.deepEqual(last.m.byCurrency, [['EUR', 10, 1]]);
  for (const [c, amount, orders] of a.total.byCurrency) {
    const sum = (i) => a.table.reduce((n, r) => n + (r.m.byCurrency.find(([x]) => x === c)?.[i] || 0), 0);
    assert.equal(sum(1), amount, `the rows add up to the total in ${c}`);
    assert.equal(sum(2), orders, `and to its orders in ${c}`);
  }
  const mobile = a.table.find((r) => r.values?.[0] === 'Mobile');
  assert.equal(mobile.m.aov, 20.5, 'one currency, one average order');
  const sortedRows = a.table.slice(0, -1).map((r) => r.values[0]);
  const byAov = await createAnswers({ sample, live: createLive(standIn(model)) }).answer(`${Q}&g=device&m=aov&sort=aov:EUR.desc`);
  assert.deepEqual(byAov.table.slice(0, -1).map((r) => r.values[0]), ['Mobile', 'Desktop'], 'the table sorts on one currency\'s average order');
  assert.ok(byAov.table.at(-1).gap && sortedRows.length === 2, 'and the row of the rest stays last');
  assert.deepEqual(firstRows(a.table, 1).map((r) => r.gap ? 'rest' : r.values[0]), ['Mobile', 'rest'], 'a long table cut short keeps the row of the rest');
  const text = tableText(a, '\t');
  assert.match(text, /Revenue USD\tRevenue EUR\tAverage order USD\tAverage order EUR/, 'the copied table has a column per currency for each');
  assert.match(text, new RegExp(`${GAP_ROW.replace(/[()]/g, '\\$&')}\\t0\\t0\\t0\\t0\\t\\t\\t10\\.00\\t\\t10\\.00`), 'and the row of the rest');
}

// 2c. The period before, grouped: its total is every purchase of those dates, and what no counted user bought then is the
// row of the rest's period before. The average order is amount over orders (here 10 and 20, not 30 and 20), the table
// sorts on it (not on the amount) and the copied table has it.
{
  const model = { ...BASE, rev: [['EUR', 50, 4]], rev_all: [['EUR', 60, 5]],
    groups: [{ g0: 'Mobile', g1: null, ...M(5, 2) }, { g0: 'Desktop', g1: null, ...M(4, 1) }],
    groups_rev: [['Mobile', null, 'EUR', 30, 3], ['Desktop', null, 'EUR', 20, 1]],
    prev: M(8, 2), groups_prev: [{ g0: 'Mobile', g1: null, ...M(4, 1) }, { g0: 'Desktop', g1: null, ...M(4, 1) }],
    rev_prev: [['EUR', 20, 2]], rev_all_prev: [['EUR', 30, 3]], groups_rev_prev: [['Mobile', null, 'EUR', 20, 2]] };
  const a = await createAnswers({ sample, live: createLive(standIn(model)) }).answer(`${Q}&g=device&m=aov&sort=aov:EUR.desc&cmp=1`);
  assert.deepEqual(a.prev.byCurrency, [['EUR', 30, 3]], 'the period before\'s total is every purchase of those dates');
  assert.equal(a.prev.aov, 10, 'its average order is 30 over 3 orders');
  assert.equal(a.total.aov, 12, 'and this period\'s is 60 over 5');
  const rest = a.table.at(-1);
  assert.ok(rest.gap && rest.prev, 'the row of the rest has a period before');
  assert.deepEqual(rest.prev.byCurrency, [['EUR', 10, 1]], 'what no counted user bought then');
  assert.deepEqual(a.table.filter((r) => !r.gap).map((r) => r.values[0]), ['Desktop', 'Mobile'], 'sorted on the average order (20, 10), not the amount (20, 30)');
  const lines = tableText(a, '\t').split('\n'), head = lines.findIndex((l) => l.startsWith('Device\t'));
  const col = lines[head].split('\t').indexOf('Average order EUR'), mobile = lines.find((l) => l.startsWith('Mobile\t')).split('\t');
  assert.equal(mobile[col], '10.00', 'the copied table\'s average order is amount over orders');
}

// 2b. With a filter: the filtered users' purchases, and no row of the rest.
{
  const a = await createAnswers({ sample, live: createLive(standIn(BASE)) }).answer(`${Q}&f=device:is:Mobile`);
  assert.deepEqual(a.total.byCurrency, [['USD', 5, 1], ['EUR', 30.5, 2]], 'a filter: the total is the filtered users\' purchases');
  assert.ok(!a.table.some((r) => r.gap), 'and there is no row of the rest');
}

// 3a. By day: a purchase on a day none of the buyer's visits began on still counts.
{
  const from = Date.parse('2026-11-14T00:00:00Z'); // 7 days ending with 20 Nov
  const model = { ...BASE, time: [{ b: 0, line: null, ...M(9, 3) }], time_rev: [[0, null, 'EUR', 20.5, 1], [2, null, 'EUR', 10, 1], [2, null, 'USD', 5, 1]] };
  const a = await createAnswers({ sample, live: createLive(standIn(model)) }).answer(Q);
  assert.equal(a.from, from);
  const day = (i) => a.table.find((r) => r.t && r.t.from === from + i * D);
  assert.deepEqual(day(0).m.byCurrency, [['EUR', 20.5, 1]]);
  assert.deepEqual(day(2).m.byCurrency, [['USD', 5, 1], ['EUR', 10, 1]], 'a day with purchases and no visit row');
  assert.equal(day(2).m.users, 0);
  assert.equal(a.table.at(-1).gap, true, 'by day too, the rest is its own last row');
  assert.equal(plain(a).rows.at(-1).period, GAP_ROW, 'and the terminal and MCP form names it');
  assert.ok(tableText(a, '\t').split('\n').some((l) => l.startsWith(`${GAP_ROW}\t`)), 'and so does the copied table');
}

// 3b. Per funnel step.
{
  const funnel = { users: 9, steps: [9, 4, 2], dropped: [[], []], revenue: [[['EUR', 40.5, 3]], [['EUR', 30.5, 2]], []] };
  const f = await createAnswers({ sample, live: createLive(standIn(BASE, funnel)) }).funnel(Q, ['page:/', 'event:add_to_cart', 'event:purchase']);
  assert.deepEqual(f.steps.map((s) => s.revenue), [
    [{ currency: 'EUR', amount: 40.5, orders: 3, aov: 13.5 }], [{ currency: 'EUR', amount: 30.5, orders: 2, aov: 15.25 }], []], 'each step: what its people bought');
  const fs = await createAnswers({ sample, live: null }).funnel('#/workbench', ['page:/', 'event:purchase']);
  assert.ok(fs.steps.every((s) => s.revenue === null), 'the sample funnel has no revenue per step');
}

// 3c. The sample data: the average order is revenue over orders.
{
  const a = await createAnswers({ sample, live: null }).answer('#/workbench?m=aov');
  const t = a.total;
  assert.ok(t.byCurrency.length > 0 && t.byCurrency.every(([, v, n]) => v > 0 && n > 0), 'sample revenue carries its orders');
  if (t.currency !== 'mixed') assert.equal(t.aov, t.revenue / t.byCurrency[0][2]);
  assert.deepEqual(F.aovParts(t), t.byCurrency.map(([c, v, n]) => F.money(v / n, c)));
}

// 4. CVL-1061 (the owner, 2 Dec 2026): a revenue whose currency could not be read is "currency unknown": its own line
// and column, after every currency, never added to one. The words are the key, so every screen and tool names it alike.
{
  assert.equal(NO_CURRENCY, 'currency unknown', "the owner's words");
  const model = { ...BASE, rev: [[NO_CURRENCY, 71, 1], ['EUR', 30, 2], ['USD', 5, 1]], rev_all: [[NO_CURRENCY, 143, 2], ['EUR', 40, 3], ['USD', 5, 1]],
    groups: [{ g0: 'Mobile', g1: null, ...M(5, 2) }, { g0: 'Desktop', g1: null, ...M(4, 1) }],
    groups_rev: [['Mobile', null, NO_CURRENCY, 71, 1], ['Mobile', null, 'EUR', 30, 2], ['Desktop', null, 'USD', 5, 1]] };
  const answers = () => createAnswers({ sample, live: createLive(standIn(model)) });
  const a = await answers().answer(`${Q}&g=device&m=revenue`);
  assert.deepEqual(a.total.byCurrency, [['USD', 5, 1], ['EUR', 40, 3], [NO_CURRENCY, 143, 2]], 'its own line, after every currency');
  assert.equal(a.total.currency, 'mixed', 'never one number with a currency');
  assert.deepEqual(F.revenueParts(a.total), ['$5', 'EUR 40', 'currency unknown 143'], 'named in the totals');
  assert.deepEqual(a.table.find((r) => r.values?.[0] === 'Mobile').m.byCurrency, [['EUR', 30, 2], [NO_CURRENCY, 71, 1]], 'in a group too, last');
  assert.deepEqual(a.table.at(-1).m.byCurrency, [['EUR', 10, 1], [NO_CURRENCY, 72, 1]], 'and in the row of the rest');
  assert.match(tableText(a, '\t'), /Revenue USD\tRevenue EUR\tRevenue currency unknown\t/, 'its own column in the copied table, last');
  assert.deepEqual(plain(a).total.revenue, { USD: 5, EUR: 40, [NO_CURRENCY]: 143 }, 'and its own key for the terminal and the tools');
  const sorted = await answers().answer(`${Q}&g=device&m=revenue&sort=${encodeURIComponent(`rev:${NO_CURRENCY}`)}.desc`);
  assert.equal(sorted.sort.key, `rev:${NO_CURRENCY}`, 'the table sorts on it');
  assert.deepEqual(sorted.table.slice(0, -1).map((r) => r.values[0]), ['Mobile', 'Desktop']);
  // Alone, it is still not a currency's number, but it is one amount.
  const alone = await createAnswers({ sample, live: createLive(standIn({ ...BASE, rev: [[NO_CURRENCY, 71, 1]], rev_all: [[NO_CURRENCY, 71, 1]] })) }).answer(`${Q}&m=revenue`);
  assert.deepEqual([alone.total.currency, alone.total.revenue, F.show('revenue', alone.total)], [NO_CURRENCY, 71, 'currency unknown 71']);
  // Per funnel step.
  const funnel = { users: 9, steps: [9, 4], dropped: [[]], revenue: [[[NO_CURRENCY, 71, 1], ['EUR', 40, 3]], [[NO_CURRENCY, 71, 1]]] };
  const f = await createAnswers({ sample, live: createLive(standIn(BASE, funnel)) }).funnel(Q, ['page:/', 'event:purchase']);
  assert.deepEqual(f.steps.map((s) => s.revenue.map((x) => [x.currency, x.amount])), [[['EUR', 40], [NO_CURRENCY, 71]], [[NO_CURRENCY, 71]]], 'a funnel step names it too, after the currencies');
}

if (process.env.WB_CHECK_PG_URL) await (await import('./check-revenue-pg.mjs')).run(process.env.WB_CHECK_PG_URL);
console.log(`ok: revenue: live reads the purchase stage as the product does, per currency, with the rest in its own row; the average order is amount over orders; per funnel step and per day${process.env.WB_CHECK_PG_URL ? '; equal to the product\'s on Postgres' : ' (the Postgres half was not run: no WB_CHECK_PG_URL)'}`);
