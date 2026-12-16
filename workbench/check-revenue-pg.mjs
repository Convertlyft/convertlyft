// CVL-994 B4, the Postgres half of check-revenue.mjs. On a throwaway local database holding migration 0613's two views
// (check-revenue-0613.sql), the workbench's live revenue, read through its own door as a role that holds what
// workbench_reader holds, equals the product's: the statement of packages/db/src/reports.ts revenueByCurrency, copied
// below, run on the same rows. Grouped by channel, the rows and the row of the rest add up to it; per funnel step, each
// step's revenue is what the people who reached it bought.
// Run: WB_CHECK_PG_URL=postgres://postgres:x@127.0.0.1:55439/postgres node check-revenue.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createLive } from './live.js';
import { createAnswers } from './answer.js';
import { createSample } from './sample.js';
import { NO_CURRENCY } from './defs.js';

const WS = '00000000-0000-4000-8000-0000000000b4', MODEL = '00000000-0000-4000-8000-0000000f00b1', STEPS = '00000000-0000-4000-8000-0000000f00b2';
const PURCHASE = '00000000-0000-4000-8000-0000000f00c1', CART = '00000000-0000-4000-8000-0000000f00c2', STEP_BUY = '00000000-0000-4000-8000-0000000f00c3';
const DB = 'wb_check_revenue', READER = 'wb_check_revenue_reader';
const FROM = '2026-11-01T00:00:00Z', TO = '2026-11-15T00:00:00Z'; // 14 days ending with 14 Nov
const person = (i) => `00000000-0000-4000-8000-${String(i + 5000).padStart(12, '0')}`;

// The product's statement (reports.ts revenueByCurrency, with windowFilters at $3..$5 and no UTM filter), as on master.
const PRODUCT = `SELECT e.properties->>'currency' AS currency, SUM((e.properties->>'revenue')::double precision)::float8 AS amount
  FROM events_v2 e
  WHERE e.workspace_id = $1 AND e.stage_id = $2::uuid AND jsonb_typeof(e.properties->'revenue') = 'number' AND e.properties->>'currency' IS NOT NULL
    AND ($3::int = 1 OR e.is_internal = false)
    AND ($4::timestamptz IS NULL OR e.occurred_at >= $4::timestamptz) AND ($5::timestamptz IS NULL OR e.occurred_at <= $5::timestamptz)
    AND ($4::timestamptz IS NULL OR e.received_at >= $4::timestamptz - interval '1 day') AND ($5::timestamptz IS NULL OR e.received_at <= $5::timestamptz + interval '31 days')
  GROUP BY 1 ORDER BY amount DESC, currency ASC`;

/** 300 visits of 80 people over 1 to 20 Nov, a third of them buying, with every case the rule has to leave out. */
function seed() {
  let s = 994;
  const rnd = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); };
  const visits = [], events = [];
  for (let k = 0; k < 300; k++) {
    const at = Date.parse('2026-11-01T00:00:00Z') + rnd(20 * 24 * 3600) * 1000, who = person(rnd(80)), sid = `v${k}`;
    const bot = rnd(12) === 0, internal = rnd(15) === 0;
    visits.push({ sid, who, at, bot, internal, channel: ['Organic search', 'Paid search', 'Direct', 'Email'][rnd(4)] });
    if (rnd(3) !== 0) continue;
    const when = at + (5 + rnd(40)) * 60e3, cur = rnd(5) === 0 ? 'EUR' : 'AED', amount = 20 + rnd(400) + rnd(100) / 100;
    events.push({ sid, who, when, stage: PURCHASE, internal, props: { revenue: amount, currency: cur } });
    if (rnd(4) === 0) events.push({ sid, who, when: when - 60e3, stage: CART, internal, props: { revenue: 5, currency: cur } }); // another stage
  }
  const v0 = visits[0];
  // Left out by the rule: the step funnel's 'purchase' step and revenue as text. CVL-1061: no currency, and a currency the
  // view does not read as a code (0613's view: three capitals), are kept as "currency unknown".
  events.push({ sid: v0.sid, who: v0.who, when: v0.at + 60e3, stage: STEP_BUY, internal: false, props: { revenue: 70, currency: 'AED' } });
  events.push({ sid: v0.sid, who: v0.who, when: v0.at + 60e3, stage: PURCHASE, internal: false, props: { revenue: 71 } });
  events.push({ sid: v0.sid, who: v0.who, when: v0.at + 60e3, stage: PURCHASE, internal: false, props: { revenue: 72, currency: 'aed' } });
  events.push({ sid: v0.sid, who: v0.who, when: v0.at + 60e3, stage: PURCHASE, internal: false, props: { revenue: '73', currency: 'AED' } });
  // Counted by the product, made by no counted user: a person with no visit, and one with no person at all.
  events.push({ sid: 'gone', who: person(999), when: Date.parse('2026-11-05T10:00:00Z'), stage: PURCHASE, internal: false, props: { revenue: 99, currency: 'AED' } });
  events.push({ sid: 'gone2', who: null, when: Date.parse('2026-11-06T10:00:00Z'), stage: PURCHASE, internal: false, props: { revenue: 11, currency: 'EUR' } });
  // CVL-1061, in the dates for certain: no currency, two the view does not read, one internal (left out), one as text (left out).
  for (const props of [{ revenue: 31 }, { revenue: 32, currency: 'aed' }, { revenue: 34, currency: 'dirham' }, { revenue: '35' }]) events.push({ sid: 'gone3', who: person(998), when: Date.parse('2026-11-07T10:00:00Z'), stage: PURCHASE, internal: false, props });
  events.push({ sid: 'gone3', who: person(998), when: Date.parse('2026-11-07T10:00:00Z'), stage: PURCHASE, internal: true, props: { revenue: 36 } });
  return { visits, events };
}

export async function run(url) {
  const pg = (await import('pg')).default;
  const mine = (db, user = null) => { const u = new URL(url); u.pathname = `/${db}`; if (user) { u.username = user; u.password = 'x'; } return u.toString(); };
  const admin = new pg.Client({ connectionString: url });
  await admin.connect();
  await admin.query(`drop database if exists ${DB} with (force)`);
  await admin.query(`create database ${DB}`);
  const setup = new pg.Client({ connectionString: mine(DB) });
  await setup.connect();
  let door = null;
  try {
    const { visits, events } = seed(), q = (v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`), t = (ms) => `'${new Date(ms).toISOString()}'`;
    await setup.query(`
      create table workspaces (id uuid primary key, name text, site_url text, report_timezone text);
      create table visitors (id uuid primary key, workspace_id uuid, created_at timestamptz);
      create table sessions (workspace_id uuid, session_id text, visitor_id uuid, started_at timestamptz, last_at timestamptz, event_count int,
        converted boolean, had_exception boolean, is_visit boolean, likely_bot boolean, is_internal boolean, entry_channel_detail text,
        entry_device text, entry_utm_source text, entry_utm_campaign text, entry_referring_domain text, entry_path text, country text, city text);
      create table funnels (id uuid primary key, workspace_id uuid, kind text, created_at timestamptz);
      create table stages (id uuid primary key, funnel_id uuid, key text);
      create table events_v2 (id uuid default gen_random_uuid(), workspace_id uuid, session_id text, visitor_id uuid, occurred_at timestamptz, received_at timestamptz,
        event_key text, path text, stage_id uuid, is_internal boolean, properties jsonb);
      ${readFileSync(new URL('./check-revenue-0613.sql', import.meta.url), 'utf8')}
      ${readFileSync(new URL('./check-days-0606.sql', import.meta.url), 'utf8')}
      insert into workspaces values ('${WS}', 'Dunes Home', 'https://dunes.example', null);
      insert into funnels values ('${STEPS}', '${WS}', 'steps', '2025-01-01'), ('${MODEL}', '${WS}', 'stage_model', '2026-01-01');
      insert into stages values ('${STEP_BUY}', '${STEPS}', 'purchase'), ('${CART}', '${MODEL}', 'cart'), ('${PURCHASE}', '${MODEL}', 'purchase');
      insert into visitors select distinct who::uuid, '${WS}'::uuid, '2026-10-01'::timestamptz from (values ${[...new Set(visits.map((v) => v.who))].map((w) => `('${w}')`).join(', ')}) x(who);
      insert into sessions values ${visits.map((v) => `('${WS}', '${v.sid}', '${v.who}', ${t(v.at)}, ${t(v.at + 600e3)}, 3, false, false, true, ${v.bot}, ${v.internal}, ${q(v.channel)},
        'Mobile', null, null, null, '/', 'United Arab Emirates', 'Dubai')`).join(',\n')};
      insert into events_v2 (workspace_id, session_id, visitor_id, occurred_at, received_at, event_key, path, stage_id, is_internal, properties)
        select workspace_id, session_id, visitor_id, started_at, started_at, 'pageview', '/', null, is_internal, '{}' from sessions;
      insert into events_v2 (workspace_id, session_id, visitor_id, occurred_at, received_at, event_key, path, stage_id, is_internal, properties) values
        ${events.map((e) => `('${WS}', '${e.sid}', ${q(e.who)}, ${t(e.when)}, ${t(e.when + 2000)}, 'purchase', '/thanks', '${e.stage}', ${e.internal}, ${q(JSON.stringify(e.props))})`).join(',\n')};
      -- The reader holds what workbench_reader holds (0603, 0604, 0613): no grant on properties, funnels or stages.
      drop role if exists ${READER}; create role ${READER} login password 'x';
      grant select on sessions, wb_visitor_day_state to ${READER}; grant select (id, name, site_url, report_timezone) on workspaces to ${READER};
      grant select (id, workspace_id, created_at) on visitors to ${READER};
      grant select (id, workspace_id, session_id, visitor_id, occurred_at, received_at, event_key, path, stage_id, is_internal) on events_v2 to ${READER};
      grant usage on schema operator to ${READER}; grant select on operator.event_props, operator.purchase_stage to ${READER};`);

    process.env.WORKBENCH_READER_DB_URL = mine(DB, READER);
    door = (await import('./db.js')).createDb({ via: 'login' });
    const sample = createSample(), fresh = () => createAnswers({ sample, live: createLive(door) });
    const base = `#/workbench?src=live&ws=${WS}&range=14d&to=2026-11-14`;
    const product = async (from, to) => (await setup.query(PRODUCT, [WS, PURCHASE, 0, from, to])).rows.map((r) => [r.currency, r.amount]);
    const round = (list) => list.map(([c, v]) => [c, Math.round(v * 100) / 100]).sort((a, b) => a[0].localeCompare(b[0]));
    const ms = (iso) => new Date(Date.parse(iso) - 1).toISOString(); // the product's window ends inclusive

    const a = await fresh().answer(`${base}&g=first_channel&cmp=1`);
    assert.equal(a.from, Date.parse(FROM));
    const want = await product(FROM, ms(TO)), wantBefore = await product('2026-10-18T00:00:00Z', ms(FROM));
    // CVL-1061: the product's statement leaves a revenue without a currency out and lists an odd code as sent; the
    // workbench keeps both as "currency unknown". So: currency by currency the two are equal, and the workbench's
    // "currency unknown" is the purchases whose currency the view does not read, counted here from the events themselves.
    const codes = (list) => list.filter(([c]) => /^[A-Z]{3}$/.test(c)), known = (list) => list.filter(([c]) => c !== NO_CURRENCY);
    assert.ok(codes(want).length === 2 && want.every(([, v]) => v > 0), 'a site with purchases in two currencies');
    assert.deepEqual(round(known(a.total.byCurrency)), round(codes(want)), 'currency by currency, the total is the product\'s revenue');
    assert.deepEqual(round(known(a.prev.byCurrency)), round(codes(wantBefore)), 'and so is the period before\'s');
    const [odd] = (await setup.query(`select coalesce(sum((properties->>'revenue')::float8), 0)::float8 amount, count(*)::int n from events_v2 where workspace_id = $1 and stage_id = $2
      and jsonb_typeof(properties->'revenue') = 'number' and not is_internal and occurred_at >= $3 and occurred_at < $4
      and (properties->>'currency' is null or properties->>'currency' !~ '^[A-Z]{3}$')`, [WS, PURCHASE, FROM, TO])).rows;
    assert.ok(odd.n >= 3 && odd.amount >= 97, `the dates hold purchases whose currency is not read: ${JSON.stringify(odd)}`);
    const unknown = a.total.byCurrency.find(([c]) => c === NO_CURRENCY);
    assert.ok(unknown, `the total has a currency unknown line: ${JSON.stringify(a.total.byCurrency)}`);
    assert.deepEqual([Math.round(unknown[1] * 100) / 100, unknown[2]], [Math.round(odd.amount * 100) / 100, odd.n], 'currency unknown: every purchase whose currency the view does not read');
    assert.equal(a.total.byCurrency.at(-1)[0], NO_CURRENCY, 'after the currencies');
    const gap = a.table.at(-1);
    assert.ok(gap.gap && gap.m.byCurrency.length > 0, 'purchases by no counted user (no visit, no person, only a bot visit) are their own row');
    for (const [c, amount, orders] of a.total.byCurrency) {
      const sum = (i) => a.table.reduce((n, r) => n + (r.m.byCurrency.find(([x]) => x === c)?.[i] || 0), 0);
      assert.equal(Math.round(sum(1) * 100), Math.round(amount * 100), `the channels and the rest add up to the total in ${c}`);
      assert.equal(sum(2), orders, `and to its orders in ${c}`);
    }
    // The orders, the same way (one per purchase-stage event with a revenue, whatever its currency).
    const [n] = (await setup.query(`select count(*)::int n from events_v2 where workspace_id = $1 and stage_id = $2 and jsonb_typeof(properties->'revenue') = 'number'
      and not is_internal and occurred_at >= $3 and occurred_at < $4`, [WS, PURCHASE, FROM, TO])).rows;
    assert.equal(a.total.byCurrency.reduce((k, [, , o]) => k + o, 0), n.n, 'orders: every purchase-stage event with a revenue');

    // With a filter, the users who pass it: their purchases in the dates, read directly.
    const f = await fresh().answer(`${base}&f=first_channel:is:Email`);
    const direct = (await setup.query(`with s as (select visitor_id, started_at, entry_channel_detail from sessions where workspace_id = $1 and started_at >= $2 and started_at < $3
        and is_visit and not likely_bot and not is_internal),
      u as (select visitor_id from s group by visitor_id having (array_agg(entry_channel_detail order by started_at))[1] = 'Email')
      select coalesce(p.currency, '${NO_CURRENCY}') as currency, sum(p.revenue)::float8 amount from operator.event_props p join operator.purchase_stage ps using (workspace_id, stage_id)
      where p.workspace_id = $1 and p.occurred_at >= $2 and p.occurred_at < $3 and p.revenue is not null and not p.is_internal
        and p.visitor_id in (select visitor_id from u) group by 1`, [WS, FROM, TO])).rows.map((r) => [r.currency, r.amount]);
    assert.deepEqual(round(f.total.byCurrency), round(direct), 'a filter: the filtered users\' purchases');
    assert.ok(!f.table.some((r) => r.gap), 'and no row of the rest');

    // Per funnel step: the people who reached it, and their purchases in the dates.
    const fn = await fresh().funnel(base, ['page:/', 'event:purchase']);
    // Step 1 here is every counted user (each visit has a page view of /): their purchases are the total less the rest.
    const counted = a.total.byCurrency.map(([c, v]) => [c, v - (gap.m.byCurrency.find(([x]) => x === c)?.[1] || 0)]).filter(([, v]) => v > 0);
    assert.deepEqual(round(fn.steps[0].revenue.map((x) => [x.currency, x.amount])), round(counted), 'step 1: what its people bought');
    assert.ok(fn.steps[1].users < fn.steps[0].users && fn.steps[1].revenue.length > 0, 'step 2: fewer people, their own purchases');
    assert.ok(fn.steps.every((s) => s.revenue.every((x) => Math.abs(x.aov - x.amount / x.orders) < 1e-9)), 'each step\'s average order is its amount over its orders');
  } finally {
    await door?.end?.();
    await setup.end();
    await admin.query(`drop database if exists ${DB} with (force)`);
    await admin.query(`drop role if exists ${READER}`);
    await admin.end();
  }
}
