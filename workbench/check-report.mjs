// CVL-994 A6: a client report from the Notebook (audit 30 Nov, item 2). One project's entries become one dated report:
// totals only, each figure with its days, its denominator and its source; no visitor-level data (no ids, no user
// lists, ids and email addresses typed into a note are masked); never written to a file here (a page to print, the
// terminal, scripts). Run: node check-report.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { request } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { buildReport, reportHtml, reportText } from './report.js';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const SITE = '9183771d-20e6-4e35-831a-11e83b45e06e';
const NOTES = [
  { id: 'a', kind: 'analysis', title: '[Spring review] Phones from Google', question: `#/workbench?src=live&ws=${SITE}&f=device:is:Mobile&f=first_source:is:google`, site_id: SITE,
    from_date: '2026-11-23', to_date: '2026-11-29', totals: { users: 378, visits: 421, converted: 5, rate: 5 / 378 }, body: null, next_step: 'Test a shorter form', status: 'open', created_by: 'owner', created_at: '2026-11-30T18:02:00Z' },
  { id: 'b', kind: 'note', title: '[Spring review] What we saw', body: 'Visitor 86b83e2d-dc43-477c-a5f3-7d679e897717 (jo@example.com) left at the form.', next_step: null, status: 'done', created_by: 'claude', created_at: '2026-11-30T18:05:00Z' },
  { id: 'c', kind: 'funnel', title: '[Spring review] Checkout', question: '#/workbench?range=7d', steps: ['page:/cart', 'event:purchase'], from_date: null, to_date: null, totals: null, body: null, next_step: null, status: 'open', created_by: 'owner', created_at: '2026-11-30T18:07:00Z' },
  { id: 'd', kind: 'analysis', title: 'Not in the project', question: '#/workbench', from_date: '2026-10-24', to_date: '2026-11-20', totals: { users: 9, visits: 9, converted: 0, rate: 0 }, status: 'open', created_by: 'owner', created_at: '2026-11-30T18:09:00Z' },
];
const made = Date.parse('2026-11-30T19:50:00Z');
const site = (id) => (id === SITE ? 'Fernhill Bikes' : null);

await ok('one project, oldest first, each figure with its days, denominator and source', () => {
  const r = buildReport(NOTES, { project: 'Spring review', siteName: site, now: made });
  assert.equal(r.title, 'Spring review');
  assert.equal(r.made_at, '2026-11-30T19:50:00Z');
  assert.deepEqual(r.entries.map((e) => e.name), ['Phones from Google', 'What we saw', 'Checkout']);
  const a = r.entries[0];
  assert.equal(a.site, 'Fernhill Bikes');
  assert.equal(a.source, 'Live data, read from the site\'s own database');
  assert.equal(a.days, '23 Nov 2026 to 29 Nov 2026');
  assert.deepEqual(a.cuts, ['Device is Mobile', 'First UTM source is google']);
  assert.deepEqual(a.figures, [
    'Users: 378 (people with at least one visit in these days, each counted once)',
    'Visits: 421',
    'Converted users: 5 of 378 users (1.32%)',
  ]);
  assert.equal(a.saved, 'Saved 30 Nov 2026, 18:02 UTC: the figures are as they were then.');
  assert.equal(a.next_step, 'Test a shorter form');
});

await ok('no visitor-level data: ids and email addresses in a note are masked, no question links or entry ids', () => {
  const r = buildReport(NOTES, { project: 'Spring review', siteName: site, now: made });
  assert.equal(r.entries[1].text, 'Visitor [id hidden] ([email hidden]) left at the form.');
  const all = JSON.stringify(r) + reportText(r) + reportHtml(r);
  assert.doesNotMatch(all, /86b83e2d|jo@example\.com|#\/workbench|9183771d/, 'nothing that points at a visitor or back into the workbench');
});

await ok('no visitor-level data anywhere text reaches the report: names, cuts, steps, notes, next steps (Bugs Lead #16)', () => {
  const V = '86b83e2d-dc43-477c-a5f3-7d679e897717';
  const r = buildReport([
    { kind: 'analysis', title: `[P] Visitor ${V}`, question: `#/workbench?src=live&ws=${SITE}&f=first_landing:is:/account/${V}&f=first_campaign:is:jo@example.com&f=first_landing:is:/order/cs_live_a1B2c3D4e5F6`,
      site_id: SITE, from_date: '2026-11-23', to_date: '2026-11-29', totals: { users: 1, visits: 1, converted: 0, rate: 0 }, next_step: 'Write to jo@example.com about pi_test_ab12cd34', created_at: '2026-11-30T18:00:00Z' },
    { kind: 'funnel', title: '[P] Steps', question: '#/workbench', steps: [`page:/order/${V}`, 'page:/key/a8f5f167f44f4964e6c998dee827110c'], created_at: '2026-11-30T18:01:00Z' },
  ], { project: 'P', siteName: site, now: made });
  const all = JSON.stringify(r) + reportText(r) + reportHtml(r);
  assert.doesNotMatch(all, /86b83e2d|jo@example|cs_live_a1B2|pi_test_ab12|a8f5f167f44f/, 'no id, payment id, hash or email anywhere');
  assert.deepEqual(r.entries[0].cuts, ['First landing page is /account/[id hidden]', 'First UTM campaign is [email hidden]', 'First landing page is /order/[id hidden]']);
  assert.equal(r.entries[0].name, 'Visitor [id hidden]');
  assert.equal(r.entries[0].next_step, 'Write to [email hidden] about [id hidden]');
  assert.deepEqual(r.entries[1].steps, ['Viewed /order/[id hidden]', 'Viewed /key/[id hidden]']);
});

await ok('a funnel says what it measured and that its counts were not saved', () => {
  const f = buildReport(NOTES, { project: 'Spring review', siteName: site, now: made }).entries[2];
  assert.deepEqual(f.steps, ['Viewed /cart', 'Event purchase']);
  assert.equal(f.figures.length, 0);
  assert.match(f.text, /counts were not saved/);
});

await ok('text and page: dated, and the page escapes what people typed', () => {
  const r = buildReport([{ ...NOTES[1], title: '[P] <b>x</b>', body: '<script>alert(1)</script>' }], { project: 'P', siteName: site, now: made });
  const html = reportHtml(r);
  assert.doesNotMatch(html, /<script>alert|<b>x<\/b>/);
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /Made 30 Nov 2026, 19:50 UTC/);
  assert.match(reportText(r), /^Report: P\nMade 30 Nov 2026, 19:50 UTC/);
  assert.throws(() => buildReport(NOTES, { project: 'Nope', siteName: site, now: made }), /No entries in the project "Nope"/);
});

// The doors, on a workbench started here (sample data, notes in memory, spare port; never 3000).
const PORT = 3187, BASE = `http://127.0.0.1:${PORT}`, HOME = mkdtempSync(`${tmpdir()}/wb-report-`);
assert.notEqual(PORT, 3000);
const server = spawn(process.execPath, ['serve.mjs'], { cwd: import.meta.dirname, env: { PATH: process.env.PATH, PORT, WB_NO_LIVE: '1', HOME, WB_TMUX_SESSION: `wb-report-${PORT}` }, stdio: ['ignore', 'pipe', 'inherit'] });
try {
  await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', reject); setTimeout(() => reject(new Error('no start')), 20000); });
  const post = (p, body) => fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await post('/api/notes', { kind: 'analysis', title: '[Client A] All visitors', question: '#/workbench?range=7d' })).status, 201);
  assert.equal((await post('/api/notes', { kind: 'note', title: '[Client A] Takeaway', body: 'Phones convert less.' })).status, 201);
  await ok('the page, scripts and the terminal give the same report', async () => {
    const api = await (await fetch(`${BASE}/api/report?project=${encodeURIComponent('Client A')}`)).json();
    assert.deepEqual(api.report.entries.map((e) => e.name), ['All visitors', 'Takeaway']);
    assert.equal(api.report.entries[0].source, 'Sample data, invented for trying the workbench');
    const page = await fetch(`${BASE}/report?project=${encodeURIComponent('Client A')}`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /text\/html/);
    assert.match(await page.text(), /Converted users: [\d,]+ of [\d,]+ users/);
    assert.equal((await fetch(`${BASE}/report?project=Nope`)).status, 404);
    assert.equal(page.headers.get('cache-control'), 'no-store', 'never kept by a browser or a proxy');
    // Only this machine (or a checked sign-in): a request addressed to another host is refused, page and JSON alike.
    const stranger = (path) => new Promise((resolve) => request({ port: PORT, host: '127.0.0.1', path, headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).end());
    assert.equal(await stranger('/report?project=Client%20A'), 403, 'the page');
    assert.equal(await stranger('/api/report?project=Client%20A'), 403, 'the JSON');
    // wb, on this workbench only: the target is checked before the call (never the live 3000).
    const env = { PATH: process.env.PATH, HOME, PORT: String(PORT) };
    assert.equal(env.PORT, '3187');
    const said = execFileSync(process.execPath, ['wb.mjs', 'report', 'Client A'], { cwd: import.meta.dirname, env, encoding: 'utf8' });
    assert.equal(said.trim(), api.text.trim());
  });
} finally {
  server.kill();
  rmSync(HOME, { recursive: true, force: true });
}

await ok('the Notebook offers it per project', () => {
  assert.match(readFileSync(new URL('./notebook.js', import.meta.url), 'utf8'), /href: `\/report\?project=\$\{encodeURIComponent\(name\)\}`[^)]*\}, 'Client report'\)/);
});

console.log(`check-report: ${passed} checks passed`);
