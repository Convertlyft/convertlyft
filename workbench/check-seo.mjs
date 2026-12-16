// The checks the SEO view must never fail. DataForSEO costs money per call, so the rules at the
// door are the point: only a listed endpoint is ever called, only on DataForSEO's own two hosts,
// the login never leaves the server, a day's spend stops at the cap, and every run is written down.
// No network: DataForSEO and convertlyft.example are stood in for by a function.
// Run: node check-seo.mjs
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSeo, listedPrice, rowsOf, SEO_TOOL } from './seo.mjs';
import { usd } from './seo-shape.js';

// ---- 2. The account's price list is matched to an endpoint only when its own last word is priced. ----
const v = (cost, type = 'per_request') => ({ priority_low: [{ cost_type: type, cost }], priority_normal: [{ cost_type: type, cost }], priority_high: [{ cost_type: type, cost: cost * 2 }] });
const PRICE = {
  serp: { live: { advanced: v(0.002), regular: v(0.002) }, task_post: v(0.0006), locations: v(0), jobs: { task_post: v(0.0006) } },
  dataforseo_labs: { ranked_keywords: { live: { priority_normal: [{ cost_type: 'per_result', cost: 0.00012 }, { cost_type: 'per_request', cost: 0.012 }] } } },
  keywords_data: { google_ads: { search_volume: { live: v(0.075) } }, ad_traffic_by_keywords: { task_post: v(0.06) } },
  on_page: { lighthouse: { live: v(0.005) } },
};
assert.deepEqual(listedPrice(PRICE, '/v3/serp/google/organic/live/advanced'), { normal: [{ type: 'per_request', cost: 0.002 }], high: [{ type: 'per_request', cost: 0.004 }] }, 'the engine and the kind of search are not in the price list; live/advanced is');
assert.equal(listedPrice(PRICE, '/v3/serp/google/organic/task_post').normal[0].cost, 0.0006);
assert.equal(listedPrice(PRICE, '/v3/serp/google/locations/{country}').normal[0].cost, 0, 'a path parameter is not a word to price');
assert.equal(listedPrice(PRICE, '/v3/keywords_data/google_ads/ad_traffic_by_keywords/task_post'), null, 'the list knows google_ads and prices no ad traffic under it: the price one level up is not borrowed');
assert.equal(listedPrice(PRICE, '/v3/keywords_data/google_ads/search_volume/live').normal[0].cost, 0.075);
assert.deepEqual(listedPrice(PRICE, '/v3/dataforseo_labs/google/ranked_keywords/live').normal.map((c) => c.type), ['per_result', 'per_request']);
assert.equal(listedPrice(PRICE, '/v3/dataforseo_labs/google/ranked_keywords/live').high, undefined, 'no high price listed: none shown');
assert.equal(listedPrice(PRICE, '/v3/serp/google/jobs/live/advanced'), null, 'jobs lists task_post only: no price is guessed for its live call');
assert.equal(listedPrice(PRICE, '/v3/backlinks/summary/live'), null, 'an API the list does not have');
assert.equal(listedPrice(PRICE, '/v3/on_page/lighthouse/live/json'), null, 'the list prices lighthouse live, not its json form: the price of the word before is not borrowed');
assert.equal(listedPrice(PRICE, '/v3/serp/google/organic/live'), null, 'a level that is not a price');
assert.equal(listedPrice(null, '/v3/serp/google/organic/live/advanced'), null);

assert.deepEqual([0, 0.002, 0.00012, 0.012, 0.0745, 5, 72.036666].map(usd), ['$0.00', '$0.002', '$0.00012', '$0.012', '$0.0745', '$5.00', '$72.04'], 'money: cents for dollars, the billed fraction for less');

// ---- 3. Rows for the table: the first list of objects in an answer, flattened to plain columns. ----
assert.deepEqual(rowsOf({ tasks: [{ result: [{ keyword: 'k', items: [{ type: 'organic', rank_absolute: 1, title: 'A', links: [{ x: 1 }], meta: { score: 7, deep: { er: { no: 1 } } } }] }] }] }),
  { columns: ['type', 'rank_absolute', 'title', 'meta.score'], rows: [['organic', 1, 'A', 7]], total: 1 });
assert.equal(rowsOf({ tasks: [{ result: [{ location_code: 2840, location_name: 'United States' }] }] }).rows.length, 1, 'no items: the results themselves are the rows');
assert.deepEqual(rowsOf({ tasks: [{ result: null }] }), { columns: [], rows: [], total: 0 });
assert.equal(rowsOf({ tasks: [{ result: [{ items: Array.from({ length: 500 }, (_, i) => ({ i })) }] }] }).rows.length, 200, 'at most 200 rows are drawn');
assert.equal(rowsOf({ tasks: [{ result: [{ items: Array.from({ length: 500 }, (_, i) => ({ i })) }] }] }).total, 500, 'and the answer says how many there were');

// ---- 4. Running an endpoint. ----
const home = mkdtempSync(join(tmpdir(), 'wb-seo-'));
const calls = [];
let clock = Date.UTC(2026, 10, 23, 10, 0, 0), balance = 72.5, nextCost = 0.002, nextStatus = 20000;
const fake = async (url, init = {}) => {
  calls.push({ url: String(url), method: init.method || 'GET', auth: init.headers?.authorization, body: init.body });
  const u = new URL(url);
  const reply = (body, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (u.host === 'convertlyft.example' && u.pathname === '/api/public/capabilities') return reply({ api_version: '2026-11-16.2597', writes: { tools: ['cvl_seo_make_brief', 'cvl_change_apply'] }, mcp: { endpoint: 'https://mcp.convertlyft.example/mcp', tools: [
    { name: 'cvl_kpi', title: 'Headline numbers', scopes: [] }, { name: 'cvl_seo_brief', title: 'Competitor page brief', scopes: ['reports:read'] },
    { name: 'cvl_seo_make_brief', title: 'Generate a competitor page brief', scopes: ['seo:write'] }, { name: 'cvl_site_pages', title: 'Pages', scopes: ['reports:read'] }, { name: 'cvl_change_apply', title: 'Mark a change', scopes: ['changes:write'] }] } });
  if (u.host === 'convertlyft.example' && u.pathname === '/.well-known/skills/index.json') return reply({ skills: [{ name: 'planning-content', description: 'Researches and outlines content.', files: ['SKILL.md'] }, { name: 'running-paid-ads', description: 'Diagnoses paid advertising.', files: ['SKILL.md'] }] });
  if (u.pathname === '/v3/appendix/user_data') return reply({ status_code: 20000, cost: 0, tasks: [{ result: [{ login: 'someone@example.com', money: { balance }, price: PRICE }] }] });
  if (u.host === 'broken.example') throw new Error('socket hang up');
  return reply({ status_code: nextStatus, status_message: nextStatus === 20000 ? 'Ok.' : 'Payment Required.', cost: u.host.startsWith('sandbox.') ? 0 : nextCost, tasks: [{ result: [{ items: [{ type: 'organic', title: 'A' }] }] }] });
};
const seo = createSeo({ login: { user: 'u@example.com', password: 'p4ss' }, fetch: fake, home, now: () => clock, cap: 0.01 });
const refused = (p, code, what) => assert.rejects(p, (e) => e.code === code, what);
const BASIC = `Basic ${Buffer.from('u@example.com:p4ss').toString('base64')}`;

// The catalogue: every endpoint of DataForSEO's own file, and nothing that is ours.
const cat = seo.catalogue();
assert.equal(cat.endpoints.length, 564, 'every endpoint in DataForSEO’s OpenAPI file at the commit named');
assert.match(cat.commit, /^[0-9a-f]{40}$/, 'the catalogue names the commit it was built from');
assert.equal(cat.apis.reduce((a, x) => a + x.count, 0), 564, 'the API groups add up to the whole');
assert.ok(cat.endpoints.every((e) => /^\/v3\/[a-z0-9_/{}]+$/.test(e.p) && ['GET', 'POST'].includes(e.m)), 'each is a GET or POST under /v3');
assert.ok(!JSON.stringify(cat).includes('p4ss') && !JSON.stringify(cat).includes('u@example.com'), 'the login is not in the catalogue');

// One endpoint, with its fields, its official example and the account's listed price.
const one = await seo.endpoint('POST', '/v3/serp/google/organic/live/advanced');
assert.equal(one.kind, 'live');
assert.ok(one.fields.some((f) => f.n === 'keyword' && f.t === 'string'), 'the request fields come with it');
assert.ok(Array.isArray(one.ex) && one.ex[0].keyword, 'and DataForSEO’s own example request');
assert.equal(one.price.normal[0].cost, 0.002, 'and the price this account is listed');
assert.equal(await seo.endpoint('POST', '/v3/not/a/thing'), null);
assert.equal(await seo.endpoint('GET', '/v3/serp/google/organic/live/advanced'), null, 'the method is part of the endpoint');

// A sandbox run is free, goes to the sandbox host, and is still written down.
calls.length = 0;
const s = await seo.run({ mode: 'sandbox', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{ keyword: 'albert einstein', location_code: 2840 }] }, 'secret');
assert.equal(calls.at(-1).url, 'https://sandbox.dataforseo.com/v3/serp/google/organic/live/advanced');
assert.equal(calls.at(-1).auth, BASIC, 'the login travels as Basic auth, server to DataForSEO');
assert.equal(s.cost, 0);
assert.equal(s.data.tasks[0].result[0].items[0].title, 'A', 'the answer comes back whole');
assert.ok(!JSON.stringify(s).includes('p4ss'), 'the login is not in the answer');

// A live run goes to the real host; its cost is what DataForSEO reported, and the day's spend counts it.
const l = await seo.run({ mode: 'live', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{ keyword: 'albert einstein' }] }, 'owner');
assert.equal(calls.at(-1).url, 'https://api.dataforseo.com/v3/serp/google/organic/live/advanced');
assert.equal(calls.at(-1).method, 'POST');
assert.deepEqual(JSON.parse(calls.at(-1).body), [{ keyword: 'albert einstein' }]);
assert.equal(l.cost, 0.002);
let day = await seo.runs();
assert.equal(day.spent, 0.002, 'sandbox runs cost nothing; the live run is the spend');
assert.equal(day.cap, 0.01);
assert.equal(day.balance, 72.5, 'the balance is DataForSEO’s own figure');
assert.equal(day.runs.length, 2);
assert.deepEqual({ ...day.runs[0], at: 0, ms: 0 }, { at: 0, by: 'owner', mode: 'live', m: 'POST', p: '/v3/serp/google/organic/live/advanced', tasks: 1, about: 'albert einstein', code: 20000, message: 'Ok.', cost: 0.002, ms: 0 }, 'newest first, with who, what and the cost, and no request body');

// A path parameter is filled in, and only with something that can be one.
await seo.run({ mode: 'sandbox', m: 'GET', p: '/v3/serp/google/locations/{country}', params: { country: 'us' } }, 'secret');
assert.equal(calls.at(-1).url, 'https://sandbox.dataforseo.com/v3/serp/google/locations/us');
assert.equal(calls.at(-1).method, 'GET');
assert.equal(calls.at(-1).body, undefined, 'a GET carries no body');
const before = calls.length;
await refused(seo.run({ mode: 'sandbox', m: 'GET', p: '/v3/serp/google/locations/{country}', params: { country: '../../appendix/user_data' } }, 'secret'), 400, 'a parameter cannot walk to another path');
await refused(seo.run({ mode: 'sandbox', m: 'GET', p: '/v3/serp/google/locations/{country}', params: {} }, 'secret'), 400, 'a missing parameter');
await refused(seo.run({ mode: 'sandbox', m: 'GET', p: '/v3/serp/google/locations/{country}', params: { country: 'us', extra: 'x' } }, 'secret'), 400, 'an unknown parameter');
// Nothing that is not in the catalogue is ever called.
await refused(seo.run({ mode: 'sandbox', m: 'POST', p: '/v3/made/up', body: [{}] }, 'secret'), 400, 'an endpoint that is not listed');
await refused(seo.run({ mode: 'sandbox', m: 'POST', p: 'https://evil.example/v3/serp/google/organic/live/advanced', body: [{}] }, 'secret'), 400, 'a full address is not an endpoint');
await refused(seo.run({ mode: 'sandbox', m: 'DELETE', p: '/v3/serp/google/organic/live/advanced', body: [{}] }, 'secret'), 400, 'only the listed method');
await refused(seo.run({ mode: 'free', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{}] }, 'secret'), 400, 'the mode is sandbox or live');
await refused(seo.run({ mode: 'sandbox', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: { keyword: 'x' } }, 'secret'), 400, 'a POST body is a list of tasks');
await refused(seo.run({ mode: 'sandbox', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [] }, 'secret'), 400, 'with at least one task');
await refused(seo.run({ mode: 'sandbox', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: Array.from({ length: 101 }, () => ({})) }, 'secret'), 400, 'and at most 100');
await refused(seo.run({ mode: 'sandbox', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: ['x'] }, 'secret'), 400, 'each task is an object');
assert.equal(calls.length, before, 'a refused run calls nobody');

// The day's cap. Listed price × tasks is checked before the call, so a run that would pass it never leaves.
await refused(seo.run({ mode: 'live', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: Array.from({ length: 5 }, () => ({ keyword: 'k' })) }, 'owner'), 429, '0.002 spent + 5 × 0.002 listed is over a 0.01 cap');
assert.equal(calls.length, before, 'and DataForSEO is not called');
nextCost = 0.008;
await seo.run({ mode: 'live', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{ keyword: 'k' }] }, 'owner'); // 0.002 + 0.002 listed fits; it cost 0.008
assert.equal((await seo.runs()).spent, 0.01);
const atCap = calls.length;
await refused(seo.run({ mode: 'live', m: 'GET', p: '/v3/serp/google/locations/{country}', params: { country: 'us' } }, 'owner'), 429, 'at the cap even a call listed as free waits: its real cost is only known afterwards');
assert.equal(calls.length, atCap);
await seo.run({ mode: 'sandbox', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{ keyword: 'k' }] }, 'secret'); // the sandbox is never capped
// A new UTC day starts from nothing.
clock = Date.UTC(2026, 10, 24, 0, 0, 1);
day = await seo.runs();
assert.equal(day.spent, 0, 'yesterday’s spend is not today’s');
assert.equal(day.runs.length, 5, 'yesterday’s runs are still in the trail (a refused run is not a run)');
nextCost = 0.002;
await seo.run({ mode: 'live', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{ keyword: 'k' }] }, 'owner');

// DataForSEO's own refusal is passed on as it is, and written down with its cost.
nextStatus = 40200;
const paid = await seo.run({ mode: 'live', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{ keyword: 'k' }] }, 'owner');
assert.equal(paid.status_code, 40200);
assert.equal(paid.status_message, 'Payment Required.');
nextStatus = 20000;

// The trail is a file only its owner can read, one line per run, and it survives a restart.
const file = join(home, '.config', 'cvl-workbench', 'seo-runs.jsonl');
assert.equal(statSync(file).mode & 0o777, 0o600, 'the trail is the owner’s file alone');
assert.ok(!readFileSync(file, 'utf8').includes('p4ss'), 'no login in the trail');
const again = createSeo({ login: { user: 'u@example.com', password: 'p4ss' }, fetch: fake, home, now: () => clock, cap: 0.01 });
assert.equal((await again.runs()).spent, 0.004, 'a restart does not forget what was spent today');

// Without a login the catalogue still reads, and nothing runs.
const none = createSeo({ login: null, fetch: fake, home: mkdtempSync(join(tmpdir(), 'wb-seo-')), now: () => clock });
assert.equal(none.available, false);
assert.equal(none.catalogue().endpoints.length, 564);
assert.equal((await none.endpoint('POST', '/v3/serp/google/organic/live/advanced')).price, null, 'no login: no price list to read');
await refused(none.run({ mode: 'sandbox', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{}] }, 'secret'), 503, 'no login: no run');

// DataForSEO not answering is said plainly, costs nothing here, and is still in the trail.
const down = createSeo({ login: { user: 'u', password: 'p' }, fetch: fake, home: mkdtempSync(join(tmpdir(), 'wb-seo-')), now: () => clock, origins: { live: 'https://broken.example', sandbox: 'https://broken.example' } });
await refused(down.run({ mode: 'sandbox', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{}] }, 'secret'), 502, 'DataForSEO did not answer');
assert.equal((await down.runs()).runs[0].code, null, 'a run that got no answer is in the trail without a code');

// ---- 4b. The trail is the only record of the day's spend. If any of it cannot be read, the spend is not known,
// so billed runs stop until a person mends the file: a cap that reads a damaged log as "nothing spent" is no cap. ----
{
  const LIVE = { mode: 'live', m: 'POST', p: '/v3/serp/google/organic/live/advanced', body: [{ keyword: 'k' }] };
  const h = mkdtempSync(join(tmpdir(), 'wb-seo-')), log = join(h, '.config', 'cvl-workbench', 'seo-runs.jsonl');
  const mk = (extra = {}) => createSeo({ login: { user: 'u@example.com', password: 'p4ss' }, fetch: fake, home: h, now: () => clock, cap: 1, ...extra });
  nextCost = 0.002;
  await mk().run(LIVE, 'owner');
  const sound = readFileSync(log, 'utf8');
  assert.deepEqual([(await mk().runs()).spent, (await mk().runs()).damaged], [0.002, 0], 'a sound trail: its spend, and no damage');
  const stopped = (what) => async (text) => {
    writeFileSync(log, text);
    const n = calls.length;
    await assert.rejects(mk().run(LIVE, 'owner'), (e) => e.code === 429 && /cannot be read/.test(e.message) && e.message.includes(log) && /mend/i.test(e.message), what);
    assert.equal(calls.length, n, `${what}: DataForSEO is not called`);
  };
  await stopped('a line torn in the middle of an append (a crash or a kill)')(`${sound}{"at":17953`);
  assert.equal((await mk().runs()).damaged, 1, 'the Runs tab is told how many lines are damaged');
  assert.equal((await mk().runs()).spent, 0.002, 'and still shows what the sound lines add up to');
  await stopped('a torn line in the middle, with sound lines after it')(`{"at":1,"mode":"li\n${sound}`);
  await stopped('a line that parses and is not a run')(`${sound}null\n`);
  await stopped('a run whose cost is not a number')(`${sound}${JSON.stringify({ at: clock, mode: 'live', cost: '0.5' })}\n`);
  await stopped('a run with no time: it cannot be placed in a day')(`${sound}${JSON.stringify({ mode: 'live', cost: 0.5 })}\n`);
  // The free sandbox still runs: it spends nothing, so it needs no trail to be safe.
  writeFileSync(log, `${sound}{"at":17953\n`);
  assert.equal((await mk().run({ ...LIVE, mode: 'sandbox' }, 'secret')).cost, 0);
  // Mended (the damaged line taken out, blank lines left behind are not damage), billed runs start again.
  writeFileSync(log, `${sound}\n  \n`);
  assert.equal((await mk().run(LIVE, 'owner')).cost, 0.002, 'the mended trail runs again');
  assert.equal((await mk().runs()).spent, 0.004);
  // A trail that is there and cannot be read at all is damage too; only "no file yet" means nothing was spent.
  const odd = mkdtempSync(join(tmpdir(), 'wb-seo-'));
  mkdirSync(join(odd, '.config', 'cvl-workbench', 'seo-runs.jsonl'), { recursive: true });
  await assert.rejects(mk({ home: odd }).run(LIVE, 'owner'), (e) => e.code === 429 && /cannot be read/.test(e.message), 'a trail that is not a readable file');
  assert.equal((await mk({ home: mkdtempSync(join(tmpdir(), 'wb-seo-')) }).runs()).damaged, 0, 'no file yet: nothing spent, nothing damaged');

  // Two billed runs asked at once take turns, so the second is checked against what the first cost.
  const two = mkdtempSync(join(tmpdir(), 'wb-seo-'));
  const slow = async (url, init) => { await new Promise((r) => setTimeout(r, 20)); return fake(url, init); };
  const pair = createSeo({ login: { user: 'u@example.com', password: 'p4ss' }, fetch: slow, home: two, now: () => clock, cap: 0.01 });
  nextCost = 0.009;
  const both = await Promise.allSettled([pair.run(LIVE, 'owner'), pair.run(LIVE, 'owner')]);
  assert.deepEqual(both.map((r) => r.status === 'fulfilled' ? 'ran' : r.reason.code), ['ran', 429], 'asked together: one runs, the other meets the cap the first one reached');
  assert.equal((await pair.runs()).spent, 0.009);
  nextCost = 0.002;

  // A billed call that got no answer may still have been charged there: it counts at its listed price, not at nothing.
  const lost = createSeo({ login: { user: 'u', password: 'p' }, fetch: fake, home: mkdtempSync(join(tmpdir(), 'wb-seo-')), now: () => clock, cap: 1, origins: { live: 'https://broken.example', sandbox: 'https://broken.example' } });
  await refused(lost.run(LIVE, 'owner'), 502, 'DataForSEO did not answer');
  const after = await lost.runs();
  assert.equal(after.spent, 0.002, 'no answer to a billed call: its listed price is counted');
  assert.match(after.runs[0].message, /counted at its listed price/);
}

// ---- 5. What Convertlyft itself publishes for agents: its SEO tools and its playbooks, as published. ----
const pub = await seo.product();
assert.deepEqual(pub.tools.map((t) => t.name), ['cvl_seo_brief', 'cvl_seo_make_brief', 'cvl_site_pages'], 'the SEO tools of the published list, in its order');
assert.deepEqual(pub.tools.map((t) => t.writes), [false, true, false], 'a write is one the product itself lists as a write');
assert.equal(pub.tools[0].title, 'Competitor page brief');
assert.deepEqual(pub.playbooks.map((p) => p.name), ['planning-content', 'running-paid-ads']);
assert.equal(pub.playbooks[0].url, 'https://convertlyft.example/.well-known/skills/planning-content/SKILL.md');
assert.equal(pub.api_version, '2026-11-16.2597');
assert.ok(SEO_TOOL.test('cvl_public_seo_scan') && SEO_TOOL.test('cvl_run_crawl') && SEO_TOOL.test('cvl_crawl_status') && SEO_TOOL.test('cvl_page_content') && !SEO_TOOL.test('cvl_kpi') && !SEO_TOOL.test('cvl_change_apply'));

console.log('SEO checks passed: listed prices, rows, runs, the cap, a damaged trail, the trail, the published tools.');
