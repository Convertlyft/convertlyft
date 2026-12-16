// CVL-1007: checks the workbench skills and the tools Ask gets with them. No database, no server: it reads files and
// runs wb offline (wb skills / wb skill / wb help need neither). Section 10 opens one loopback listener that must hear nothing.
// Run: node check-skills.mjs   (part of npm run check)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { TOOLS, argvFor, mcpTools } from './contract.js';
import { WB_SKILLS } from './skills.gen.js';
import { readSkill, skillMenu, skillsFromMessage } from './skills.js';
import { ownScreenOnly } from './live.js';

// wb's own commands here (help, skill, skills) reach no server; WB_URL still names a spare port, never the live 3000.
const node = (...a) => execFileSync(process.execPath, a, { encoding: 'utf8', env: { ...process.env, WB_URL: 'http://127.0.0.1:3998' } });
let checks = 0;
const ok = (fn, what) => { fn(); checks++; void what; };

// 1. The generated module matches the markdown (the repo's build --check).
ok(() => node('scripts/build-skills.mjs', '--check'), 'no drift');

// 2. Frontmatter: a kebab name and a "Use when" description short enough for a menu line.
for (const s of WB_SKILLS) {
  ok(() => assert.match(s.name, /^[a-z0-9-]{3,60}$/), s.name);
  ok(() => assert.ok(/\bUse (when|before|at)\b/.test(s.description) && s.description.length <= 1024, `${s.name}: description needs "Use when…" and ≤1024 chars`));
}
ok(() => assert.equal(WB_SKILLS.length, 9), 'nine skills');

// 3. Platform-wide: no site, workspace or customer in any skill file (Orch, 24 Nov). Examples use example.com, invented.
const SAMPLE_HOSTS = [...readFileSync('data.js', 'utf8').matchAll(/name: '([a-z0-9-]+\.example)'/g)].map((m) => m[1]);
ok(() => assert.ok(SAMPLE_HOSTS.length >= 3, 'sample site names found'));
const HOST = /\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|co|shop|store|ae|uk|de|fr|dev|app|ai|gg|me|example)\b/gi;
const RESERVED = /^(?:[a-z0-9-]+\.)*example\.(?:com|net|org)$/i;
const files = WB_SKILLS.flatMap((s) => [[`${s.name}/SKILL.md`, `${s.description}\n${s.routing.join(',')}\n${s.body}`], ...Object.entries(s.references).map(([f, t]) => [`${s.name}/${f}`, t])]);
for (const [file, text] of files) {
  ok(() => assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, `${file}: a uuid`));
  ok(() => assert.doesNotMatch(text, /\b(?=[0-9a-f]*\d)(?=[0-9a-f]*[a-f])[0-9a-f]{8}\b/i, `${file}: a workspace id prefix`));
  ok(() => assert.doesNotMatch(text, /alphagames|compasslists/i, `${file}: names a customer site`));
  for (const h of SAMPLE_HOSTS) ok(() => assert.ok(!text.includes(h), `${file}: names the sample site ${h}`));
  for (const [h] of text.matchAll(HOST)) ok(() => assert.match(h, RESERVED, `${file}: host name ${h} (use example.com)`));
}

// 4. Every command and tool a skill names exists.
const COMMANDS = new Set([...node('wb.mjs', 'help').matchAll(/^ {2}wb ([a-z]+)/gm)].map((m) => m[1]));
const TOOL_NAMES = new Set(TOOLS.map((t) => t.name));
const SKILL_NAMES = new Set(WB_SKILLS.map((s) => s.name));
for (const [file, text] of files) {
  for (const [, c] of text.matchAll(/`wb ([a-z]+)/g)) ok(() => assert.ok(COMMANDS.has(c), `${file}: wb ${c} is not a command`));
  for (const [t] of text.matchAll(/\b(?:workbench|preview)_[a-z_]+\b/g)) ok(() => assert.ok(TOOL_NAMES.has(t), `${file}: ${t} is not a tool`));
  for (const [, f] of text.matchAll(/`(references\/[a-z0-9-]+\.md)`/g)) ok(() => assert.ok(WB_SKILLS.some((s) => s.references[f] != null), `${file}: ${f} does not exist`));
}
const table = WB_SKILLS.find((s) => s.name === 'getting-started-in-the-workbench').body.split('## Which skill')[1].split('##')[0];
const tableNames = [...table.matchAll(/\| ([a-z-]+) \|\s*$/gm)].map((m) => m[1]);
ok(() => assert.deepEqual([...new Set(tableNames)].sort(), [...SKILL_NAMES].filter((n) => n !== 'getting-started-in-the-workbench').sort(), 'the "Which skill" table names every other skill'));

// 5. Reading: menu, read, reference, refusal; the terminal commands answer the same.
ok(() => assert.equal(skillMenu().split('\n').length, 9));
for (const s of WB_SKILLS) {
  ok(() => assert.ok(readSkill(s.name).startsWith(`# ${s.name}\n`)));
  for (const f of Object.keys(s.references)) ok(() => assert.equal(readSkill(s.name, f), s.references[f]));
}
ok(() => assert.equal(readSkill('nope'), null));
ok(() => assert.equal(readSkill('building-funnels', 'references/../x.md'), null));
ok(() => assert.equal(node('wb.mjs', 'skill', 'checking-numbers').trim(), readSkill('checking-numbers')));
ok(() => assert.ok(node('wb.mjs', 'skills').includes('getting-started-in-the-workbench\n    Orients')));

// 6. Routing: the owner's own words pick the pack (server-side, as in the product's Ask). Invented questions.
const ROUTES = [
  ['Why did sales drop last week?', 'diagnosing-a-drop'],
  ['build a funnel from pricing to sign-up', 'building-funnels'],
  ['what do people click on the pricing page', 'reading-page-behaviour'],
  ['show me rage clicks on /checkout', 'reading-page-behaviour'],
  ['which campaign brings buyers? who converts', 'finding-who-converts'],
  ['can I watch a recording of those people', 'finding-recordings'],
  ['is our own office traffic counted? bot traffic too', 'cleaning-data-with-previews'],
  ['save this to the notebook', 'keeping-the-notebook'],
  ['double check that number', 'checking-numbers'],
  ['/building-funnels for phones', 'building-funnels'],
];
for (const [q, want] of ROUTES) ok(() => assert.ok(skillsFromMessage(q).some((s) => s.name === want), `"${q}" should route to ${want}, got ${skillsFromMessage(q).map((s) => s.name)}`));
ok(() => assert.deepEqual(skillsFromMessage('hello'), []));
ok(() => assert.ok(skillsFromMessage('funnel drop-off heatmap rage click recording bots save this').length <= 2, 'capped at 2'));
ok(() => assert.equal(skillsFromMessage('/checking-numbers-extra').length, 0, 'a /name ends at the name'));

// 7. The tools: six page tools need the site; they and the two skill tools are read-only; inputs are bounded.
const PAGE_TOOLS = ['workbench_pages', 'workbench_heat', 'workbench_scroll', 'workbench_friction', 'workbench_outbound', 'workbench_recordings'];
const byName = new Map(mcpTools().map((t) => [t.name, t]));
for (const n of [...PAGE_TOOLS, 'workbench_skills', 'workbench_skill_read']) ok(() => assert.equal(byName.get(n)?.annotations.readOnlyHint, true, `${n} read-only`));
for (const n of PAGE_TOOLS) {
  ok(() => assert.ok(byName.get(n).inputSchema.required.includes('site'), `${n} needs site`));
  ok(() => assert.throws(() => argvFor(n, {}), /needs "site"/));
  ok(() => assert.ok(argvFor(n, { site: 'Example Shop', ...(n === 'workbench_heat' || n === 'workbench_scroll' ? { path: '/x' } : {}) }).includes('--site=Example Shop')));
}
ok(() => assert.deepEqual(argvFor('workbench_heat', { site: 'Example Shop', path: '/pricing', device: 'mobile' }), ['heat', '/pricing', '--site=Example Shop', '--device=mobile']));
ok(() => assert.throws(() => argvFor('workbench_heat', { site: 'Example Shop', path: 'pricing' }), /not valid/));
ok(() => assert.throws(() => argvFor('workbench_heat', { site: 'Example Shop', path: '/x', device: 'tv' }), /not valid/));
ok(() => assert.throws(() => argvFor('workbench_heat', { site: '--device=x', path: '/x' }), /not valid/));
ok(() => assert.throws(() => argvFor('workbench_skill_read', { name: 'a', file: 'references/../../etc.md' }), /not valid/));
ok(() => assert.deepEqual(argvFor('workbench_skill_read', { name: 'building-funnels' }), ['skill', 'building-funnels']));

// 8. Sites read only from their own screen: refused unless the held question is already on that site.
const OWN = { id: 'cb6b50ba-4196-4c7a-8bcb-e3ec20376885', name: 'Some Name', url: 'https://x.example' };
const byName2 = { id: '11111111-0000-4000-8000-000000000000', name: 'compasslists', url: '' };
const other = { id: '22222222-0000-4000-8000-000000000000', name: 'Example Shop', url: 'https://example.com' };
ok(() => assert.equal(ownScreenOnly(OWN, { src: 'live', ws: other.id }), true));
ok(() => assert.equal(ownScreenOnly(byName2, { src: 'sample' }), true));
ok(() => assert.equal(ownScreenOnly(OWN, { src: 'live', ws: OWN.id }), false, 'the owner is on that screen'));
ok(() => assert.equal(ownScreenOnly(other, { src: 'live', ws: OWN.id }), false));

// 9. The reader login stops a read at 60 seconds. That read is not run again on the API (Orch, 26 Nov), and every live
// read then answers in words with what to try, never with the database's own error. No database and no API is reached:
// the login's connections and fetch are stand-ins.
{
  const { createDb } = await import('./db.js');
  const { createHeat } = await import('./heat.js');
  const realFetch = globalThis.fetch, v = { src: 'live', ws: '00000000-0000-4000-8000-000000000000', range: '28d' };
  const stopped = (why) => Object.assign(new Error(`canceling statement due to ${why}`), { code: '57014' });
  let apiCalls = 0, fails = () => stopped('statement timeout'), api = async () => new Response('[]');
  const client = { wbPid: 1, query: async () => { throw fails(); }, release() {} };
  const pool = () => ({ connect: async () => client, query: async () => ({ rows: [] }), on() {}, end: async () => {} });
  const words = (seconds, more = '') => (x) => x.code === 504 && x.message === `This took longer than the database allows (${seconds} seconds) for this site and these dates. Try fewer days (wb range 7d)${more}.`;
  process.env.WORKBENCH_READER_DB_URL = 'postgres://check@127.0.0.1:1/check';
  process.env.SUPABASE_ACCESS_TOKEN = 'check';
  globalThis.fetch = async () => { apiCalls++; return api(); };
  try {
    const door = createDb({ pool });
    ok(() => assert.equal(door.via, 'login'));
    await assert.rejects(door.query('select 1'), words(60), 'a read the login stopped for time says so in words');
    ok(() => assert.equal(apiCalls, 0, 'and is not run again on the API'));
    const heat = createHeat(door, () => ({ from: 0, to: 86400000 }));
    for (const read of [() => heat.clicks(v, { path: '/' }), () => heat.scroll(v, { path: '/' }), () => heat.friction(v), () => heat.pages(v)]) {
      await assert.rejects(read(), words(60, ' or one device (--device=desktop)'), 'a page read adds the device');
      checks++;
    }
    ok(() => assert.equal(apiCalls, 0));
    // A statement somebody cancelled is not the time limit: it keeps the database's own reason, and is not retried either.
    fails = () => stopped('user request');
    await assert.rejects(door.query('select 1'), (x) => x.code !== 504 && /refused the read: canceling statement due to user request/.test(x.message));
    ok(() => assert.equal(apiCalls, 0));
    // A machine with no login reads through the API, whose own limit is 110 seconds.
    api = async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError', code: 23 }); };
    await assert.rejects(createDb({ via: 'api' }).query('select 1'), words(110));
    ok(() => assert.equal(apiCalls, 1));
    checks += 3;
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.WORKBENCH_READER_DB_URL;
    delete process.env.SUPABASE_ACCESS_TOKEN;
  }
}

// 10. CVL-1024, CVL-1026: check-notes drops and creates tables in the database WB_CHECK_PG_URL names, so it must refuse a
// database that is not on this machine before it connects. 127.0.0.2 is this machine too (Linux loopback is all of 127/8),
// but not an address the guard allows: the listener there hears every attempt, and it must hear none. The guard reads the
// address as the driver does: the second and third look local to a pattern and are not; the fourth overrides the host.
{
  const { createServer } = await import('node:net'), { execFile } = await import('node:child_process');
  let heard = 0;
  const far = createServer((s) => { heard++; s.destroy(); }).listen(0, '127.0.0.2');
  await new Promise((r) => far.once('listening', r));
  const port = far.address().port;
  // Not execFileSync: this process is the listener, and a blocked listener hears nothing.
  const notes = (url) => new Promise((r) => execFile(process.execPath, ['check-notes.mjs'], { env: { ...process.env, WB_CHECK_PG_URL: url }, timeout: 60000 }, (e, out, err) => r({ code: e?.code ?? 0, err })));
  for (const url of [`postgres://u:p@127.0.0.2:${port}/x`, `postgres://u:p@127.0.0.1:1@127.0.0.2:${port}/x`, `postgres://u:p@127.0.0.1:1/x?host=127.0.0.2&port=${port}`, 'postgres://u:p@127.0.0.1:1/x?host=127.0.0.1']) {
    const run = await notes(url);
    ok(() => assert.match(run.err, /WB_CHECK_PG_URL must be a database on this machine/, `check-notes refuses ${url}`));
    ok(() => assert.deepEqual([run.code, heard], [1, 0], `and has not connected: ${url}`));
  }
  far.close();
  // It does not refuse everything: an address on this machine gets as far as connecting (nothing listens on port 1).
  const near = await notes('postgres://u:p@127.0.0.1:1/x');
  ok(() => assert.ok(/ECONNREFUSED/.test(near.err) && !/must be a database on this machine/.test(near.err), near.err));
}

// 11. CVL-1026: scroll reads the newest whole day first, then as many whole days as fit SCROLL_BUDGET_MS when a day costs
// what the newest day's VISIT COUNT says (SCROLL_COLD_MS_PER_VISIT each), or what the newest day took if that was more:
// two reads at most. The stand-in database says how long each read "took", so nothing here waits.
{
  const { createHeat, SCROLL_BUDGET_MS, SCROLL_COLD_MS_PER_VISIT } = await import('./heat.js');
  const D = 86400000, to = Date.UTC(2026, 10, 27), v = (range) => ({ src: 'live', ws: '00000000-0000-4000-8000-000000000000', range });
  const stop = () => Object.assign(new Error('This took longer than the database allows (60 seconds) for this site and these dates. Try fewer days (wb range 7d).'), { code: 504 });
  // times: what each read in turn takes in ms, or the error it ends with. perDay: the visits that opened the page on each day.
  const scroll = async (range, times, perDay = 10) => {
    const days = [];
    const heat = createHeat({ query: async (sql) => {
      const [, from, till] = sql.match(/received_at >= '([^']+)'::timestamptz and received_at < '([^']+)'::timestamptz/);
      assert.equal(Date.parse(till), to, 'every read ends where the range ends');
      days.push((to - Date.parse(from)) / D);
      const t = times[days.length - 1];
      if (typeof t !== 'number') throw t ?? new Error('a read too many');
      return { rows: [{ reach: { opened: perDay * days.at(-1), no_depth: 0, reached: [] } }], ms: t };
    } }, () => ({ from: 0, to }));
    const r = await heat.scroll(v(range), { path: '/' });
    assert.deepEqual([r.from, r.to], [to - r.days * D, to], 'the answer names the days it read, not the days asked');
    assert.deepEqual([r.firstReadMs, r.secondReadMs], [times[0], days.length > 1 && typeof times[1] === 'number' ? times[1] : null], 'the answer carries each read\'s own time');
    assert.equal(r.ms, r.firstReadMs + (r.secondReadMs ?? 0), 'and their sum, as before');
    return [days, r.days, r.opened, r.capped, r.note ?? null];
  };
  const note = (n, why) => `Read from the last ${n === 1 ? 'day' : `${n} days`} of the range only: ${why}.`;
  const busy = `this page is busy, and more days would take longer than about ${SCROLL_BUDGET_MS / 1000} seconds`;
  ok(() => assert.equal(SCROLL_BUDGET_MS, 20000, 'the budget is about 20 seconds for the whole answer'));
  ok(() => assert.equal(SCROLL_COLD_MS_PER_VISIT, 1.5, 'a day not in memory is taken to cost 1.5 ms for each visit that opened the page'));
  // [removed when published: a note that named a real site or a private business detail]
  // opened it. 2,400 x 1.5 ms = 3.6 s a day: 4 days. Neither answer carried its newest day's time: "at most" is what the rule
  // then in force allows for 14 days read.
  const four = [[1, 4], 4, 9600, true, note(4, busy)];
  for (const [what, range, times, perDay, want] of [
    ['a quiet page and a range within 14 days: every day asked, nothing to say', '7d', [100, 300], 10, [[1, 7], 7, 70, false, null]],
    ['a quiet page and a longer range: 14 days, and the sentence it always had', '28d', [100, 500], 10, [[1, 14], 14, 140, true, note(14, 'scroll has no stored roll-up yet')]],
    ['the busy page as first read on 28 Nov (its newest day took at most 0.69 s): 4 days', '28d', [690, 12800], 2400, four],
    ['the same page as first read on 27 Nov (its newest day took at most 1.33 s): the same 4 days', '28d', [1330, 9000], 2400, four],
    ['the same page with its newest day not in memory, at what an older day cost on 28 Nov (3.4 s; no first read on record had this): still 4 days', '28d', [3400, 13600], 2400, four],
    ['the same page read again, everything in memory: still the same 4 days', '28d', [300, 900], 2400, four],
    ['a busy page whose newest day reads too fast to time: its visits still say 4 days', '28d', [0, 900], 2400, four],
    ['the newest day took longer than its visits say: what it took counts, 3 days (the repeat above reads 4: not always the same days)', '28d', [5000, 14000], 2400, [[1, 3], 3, 7200, true, note(3, busy)]],
    ['by visits, two days just fit (4,444 a day)', '28d', [100, 1], 4444, [[1, 2], 2, 8888, true, note(2, busy)]],
    ['by visits, two days just do not (4,445 a day): the newest day alone', '28d', [100], 4445, [[1], 1, 4445, true, note(1, busy)]],
    ['by time, two days just fit', '28d', [6666, 1], 10, [[1, 2], 2, 20, true, note(2, busy)]],
    ['by time, two days just do not: the newest day alone', '28d', [6667], 10, [[1], 1, 10, true, note(1, busy)]],
    ['a day slower than the whole budget', '7d', [25000], 10, [[1], 1, 10, true, note(1, busy)]],
    ['the longer read is stopped by the database: the newest day stands and nothing is run again', '28d', [3000, stop()], 10, [[1, 5], 1, 10, true, note(1, 'the longer read took more time than the database allows')]],
    ['a range of one day: one read', '1d', [100], 10, [[1], 1, 10, false, null]],
    ['a page nobody opened, read too quick to time: every day asked', '14d', [0, 0], 0, [[1, 14], 14, 0, false, null]],
  ]) { assert.deepEqual(await scroll(range, times, perDay), want, what); checks++; }
  await assert.rejects(scroll('28d', [stop()]), (e) => e.code === 504 && / or one device \(--device=desktop\)\.$/.test(e.message), 'the newest day alone was stopped: the 60-second words, as before');
  await assert.rejects(scroll('28d', [100, new Error('boom')]), /boom/, 'another failure of the longer read is not hidden');
  checks += 2;
  // The skill tells a reader the same figure the code uses (Bugs Lead, 27 Nov: the words were tied to the constant by no check).
  const limits = readFileSync(new URL('./skills/getting-started-in-the-workbench/references/limits.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
  ok(() => assert.ok(limits.includes(`about ${SCROLL_COLD_MS_PER_VISIT} milliseconds for each visit that opened the page on the newest day`), 'limits.md names the constant\'s own figure'));
  ok(() => assert.ok(limits.includes('A first read of a page can take longer than a repeat. Both usually read the same days; a page whose newest day took longer than its visits suggest can read more days on a repeat.'), 'and says a repeat usually reads the same days, and when it can read more'));
}

// 12. CVL-1026: wb prints the answer's own sentence about the days it read, and nothing where the answer has none.
{
  const { createServer } = await import('node:http'), { execFile } = await import('node:child_process');
  const answer = { path: '/', device: null, from: Date.UTC(2026, 10, 23), to: Date.UTC(2026, 10, 27), days: 4, capped: true, opened: 40, no_depth: 4, reached: [{ depth: 25, visits: 30 }], site: 'Example Shop', note: 'Read from the last 4 days of the range only: SAID BY THE ANSWER.' };
  let reply = answer;
  const stub = createServer((q, s) => s.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(reply))).listen(0, '127.0.0.1');
  await new Promise((r) => stub.once('listening', r));
  // Not execFileSync: the stand-in answers from this process.
  const wb = () => new Promise((r) => execFile(process.execPath, ['wb.mjs', 'scroll', '/'], { env: { ...process.env, WB_URL: `http://127.0.0.1:${stub.address().port}` }, timeout: 30000 }, (e, out, err) => r(out + err)));
  let said = await wb();
  ok(() => assert.match(said, /^Scroll reach on \/, 2026-11-23 to 2026-11-26 \(UTC\): 40 visits opened it {3}\[LIVE data, Example Shop\]\nRead from the last 4 days of the range only: SAID BY THE ANSWER\.\n\n/));
  reply = { ...answer, note: null };
  said = await wb();
  ok(() => assert.match(said, /^Scroll reach on \/[^\n]*\[LIVE data, Example Shop\]\n\n\s*Reached/, 'no sentence, and no empty one: the table follows the first line'));
  stub.close();
  const help = await new Promise((r) => execFile(process.execPath, ['wb.mjs', 'help'], { env: { ...process.env, WB_URL: 'http://127.0.0.1:3998' }, timeout: 30000 }, (e, out, err) => r(out + err)));
  ok(() => assert.match(help, /wb scroll <path>[^\n]*\n[^\n]*\n {32}a first read of a page can take longer than a repeat\)\n/, 'the help says a first read can take longer'));
}

console.log(`skills check passed: ${checks} checks`);
