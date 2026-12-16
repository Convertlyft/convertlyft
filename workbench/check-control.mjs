// Checks the link between a terminal and the screen. It starts the local
// program on a spare port, plays a screen and a terminal against it, and stops
// it. Live data is switched off here, so this check never touches the
// production database.
// Run: node check-control.mjs
import { sparePort } from './target.js';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createServer, request } from 'node:http';
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { createSample } from './sample.js';
import { createLive } from './live.js';
import { createAnswers, statusOf } from './answer.js';
import { TOOLS } from './contract.js';

const PORT = sparePort(process.env.WB_CHECK_PORT, 3199), BASE = `http://127.0.0.1:${PORT}`;
// Its own home (so its own terminal secret) and its own tmux session, so the real ones are never touched.
const { mkdtempSync } = await import('node:fs');
const HOME = mkdtempSync(`${(await import('node:os')).tmpdir()}/wb-check-`), SESSION = `wb-check-${PORT}`;
// A key standing in for Cloudflare Access's, so a signed-in request under the public name can be made.
const accessKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
const accessJwk = { ...accessKey.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
const signedIn = (() => {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${enc({ alg: 'RS256', kid: 'k1' })}.${enc({ iss: 'https://team.example.com', aud: ['AUD1'], exp: Math.floor(Date.now() / 1000) + 3600, email: 'owner@example.com' })}`;
  return `${body}.${createSign('RSA-SHA256').update(body).sign(accessKey.privateKey).toString('base64url')}`;
})();
// A stand-in for DataForSEO and convertlyft.example on this machine (WB_CHECK_DFS): it answers every call, bills 0.006 for each,
// and keeps what it was sent. The real ones are never reached from a check.
const dfsCalls = [];
const dfs = createServer((req, res) => {
  let sent = '';
  req.on('data', (c) => { sent += c; });
  req.on('end', () => {
    dfsCalls.push({ method: req.method, path: req.url, auth: req.headers.authorization, body: sent });
    const out = req.url === '/v3/appendix/user_data' ? { status_code: 20000, cost: 0, tasks: [{ result: [{ money: { balance: 10 }, price: { serp: { live: { advanced: { priority_normal: [{ cost_type: 'per_request', cost: 0.002 }] } } } } }] }] }
      : req.url === '/api/public/capabilities' ? { api_version: 'check', writes: { tools: [] }, mcp: { endpoint: 'https://mcp.example/mcp', tools: [{ name: 'cvl_kpi', title: 'Headline numbers', scopes: [] }, { name: 'cvl_seo_brief', title: 'Competitor page brief', scopes: ['reports:read'] }] } }
        : req.url === '/.well-known/skills/index.json' ? { skills: [{ name: 'planning-content', description: 'Researches and outlines content.' }] }
          : { status_code: 20000, status_message: 'Ok.', cost: 0.006, tasks: [{ result: [{ items: [{ title: 'A' }] }] }] };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(out));
  });
});
await new Promise((resolve) => dfs.listen(0, '127.0.0.1', resolve));
const server = spawn(process.execPath, ['serve.mjs'], { cwd: import.meta.dirname, env: { ...process.env, PORT, WB_NO_LIVE: '1', HOME, WB_CHECK_DFS: `http://127.0.0.1:${dfs.address().port}`, WB_PUBLIC_HOST: 'wb.example.com', WB_ACCESS_TEAM: 'team.example.com', WB_ACCESS_AUD: 'AUD1', WB_CHECK_ACCESS_CERTS: JSON.stringify({ keys: [accessJwk] }), WB_DATA_EDIT: 'owner@example.com', WB_TMUX_SESSION: SESSION, WB_TERM_START: 'echo wb-started-5' }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => server.stdout.once('data', resolve));

const wb = (...args) => execFileSync(process.execPath, ['wb.mjs', ...args], { cwd: import.meta.dirname, env: { ...process.env, WB_URL: BASE, HOME }, encoding: 'utf8' });
const send = (path, body, headers = {}) => fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const get = async (path) => (await fetch(BASE + path)).json();
const q = (question) => encodeURIComponent(question);

try {
  // 0. The status an API error is answered with (the server sends statusOf(err)): the error's own code when that is an
  // HTTP error status, and 502 for anything else. A fetch that timed out carries code 23, and writeHead(23) throws.
  for (const code of [400, 403, 429, 502, 599]) assert.equal(statusOf({ code }), code, `${code} is kept`);
  for (const code of [23, NaN, 'ENOTFOUND', 399, 600, 200, 404.5, undefined]) assert.equal(statusOf({ code }), 502, `${code} is not a status to send`);
  assert.equal(statusOf(undefined), 502);

  // 1. A screen is listening. A terminal moves the question; the screen hears the move and who made it.
  // CVL-994 A1: the screen the terminal moves is the window the owner last used, so this one is used first.
  const screen = await fetch(`${BASE}/api/events?window=win-1`);
  await send('/api/question', { question: '#/workbench', window: 'win-1' });
  const reader = screen.body.getReader();
  const heard = (async () => {
    let text = '';
    while (!text.includes('event: question')) text += new TextDecoder().decode((await reader.read()).value);
    return JSON.parse(text.split('data: ')[1].split('\n')[0]);
  })();
  const moved = await (await send('/api/question', { question: '#/workbench?g=first_channel&f=device:is:Mobile', by: 'wb only device mobile' })).json();
  assert.equal(moved.screens, 1, 'the terminal is told one screen is open');
  const event = await heard;
  assert.equal(event.question, moved.question);
  assert.equal(event.by, 'wb only device mobile');
  await reader.cancel();

  // 2. The terminal and the screen read one answer, and it is the model's own number.
  const mine = await createAnswers({ sample: createSample(), live: createLive(null) }).answer(moved.question);
  const theirs = await get('/api/answer');
  const onScreen = await get(`/api/model?question=${q(moved.question)}`);
  assert.equal(theirs.total.users, mine.total.users, 'terminal total equals the model');
  assert.equal(onScreen.total.users, mine.total.users, 'screen total equals the model');
  assert.equal(theirs.rows.length, mine.table.length);
  assert.equal(theirs.rows.reduce((s, r) => s + r.users, 0), theirs.total.users, 'each user is in exactly one group');
  assert.equal(theirs.sample, true, 'the answer says it is sample data');
  assert.equal(onScreen.source, 'sample');

  // 3. The users behind the question, a number's own list, and one user's own events.
  const list = await get('/api/users');
  assert.equal(list.matched, theirs.total.users, 'the user list is as long as the number');
  const one = await get(`/api/user?id=${list.users[0].id}`);
  assert.equal(one.events.length, list.users[0].events, 'a user row counts that user\'s events');
  const top = onScreen.table[0];
  const door = `${moved.question}&open=1&on=${top.m.users}&o=${q(`first_channel:is:${top.values[0]}`)}`;
  assert.equal((await get(`/api/model?question=${q(door)}`)).drill.count, top.m.users, 'the list behind a number is as long as the number');

  // 4. Connecting is recorded, shown to the window, and listed in the trail.
  const linked = await (await send('/api/link', { name: 'claude' })).json();
  assert.equal(linked.name, 'claude');
  const state = await get('/api/link');
  assert.equal(state.log[0].by, 'claude connected');
  assert.ok(state.command.endsWith('wb.mjs" connect claude'));
  // The copied command reaches this workbench, not one on the default port; and wb says how to run the next command.
  assert.ok(state.command.startsWith(`PORT=${PORT} node "`), 'the copied command carries the port this workbench runs on');
  const [, port, path] = state.command.match(/^PORT=(\d+) node "([^"]+)" connect claude$/);
  const { WB_URL: _u, WB_PORT: _p, ...plainEnv } = process.env; // the copied command as a person runs it: PORT only
  const said = execFileSync(process.execPath, [path, 'connect', 'claude'], { env: { ...plainEnv, PORT: port, HOME }, encoding: 'utf8' });
  assert.match(said, new RegExp(`^Connected as "claude" to the workbench on port ${PORT}\\..*\\nRun every command below as: PORT=${PORT} node "${path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" <command>\n`), 'run as copied, it connects here and names the way to run the rest');

  // 5. Rubbish in a question falls away instead of reaching the model.
  const odd = await (await send('/api/question', { question: '#/workbench?g=nope&m=nope&f=nope:is:x&range=5000d&ws=not-a-site', by: 'test' })).json();
  assert.equal(odd.question, '#/workbench', 'unknown fields, measures, ranges and sites are dropped');

  // 6. Live data is refused when this machine has no credential for it.
  assert.equal((await fetch(`${BASE}/api/model?question=${q('#/workbench?src=live')}`)).status, 503, 'no live data without a credential');

  // 7. Only this machine's own workbench page may talk to it.
  assert.equal((await send('/api/question', { question: '#/workbench' }, { origin: 'https://example.com' })).status, 403, 'another site is refused');
  assert.equal((await fetch(`${BASE}/api/question`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status, 415, 'a plain form post is refused');
  // fetch() will not send a false Host header, so this one request is made by hand.
  const pub = (path, headers = {}) => new Promise((resolve) => request({ port: PORT, host: '127.0.0.1', path, headers: { host: 'wb.example.com', ...headers } }, (res) => { res.resume(); resolve(res.statusCode); }).end());
  assert.equal(await pub('/'), 403, 'the public name without a sign-in token gets nothing, not even the page');
  assert.equal(await pub('/api/answer'), 403, 'nor the numbers');
  assert.equal(await pub('/api/answer', { 'cf-access-jwt-assertion': 'a.b.c' }), 403, 'nor with a made-up token');
  const strangerHost = await new Promise((resolve) => request({ port: PORT, host: '127.0.0.1', path: '/api/answer', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).end());
  assert.equal(strangerHost, 403, 'a request addressed to another host is refused');
  // Every path is gated, not only the API: another host gets neither the page nor any code.
  const at = (host, path, headers = {}) => new Promise((resolve) => request({ port: PORT, host: '127.0.0.1', path, headers: { host, ...headers } }, (res) => { res.resume(); resolve(res.statusCode); }).end());
  for (const path of ['/', '/index.html', '/app.js', '/db.js', '/shell.css']) assert.equal(await at('relay.harbortools.example', path), 403, `another host gets 403 on ${path}`);
  const jwt = { 'cf-access-jwt-assertion': signedIn };
  assert.equal(await pub('/', jwt), 200, 'the public name with a good sign-in gets the page');
  assert.equal(await pub('/app.js', jwt), 200, 'and the scripts the page loads');
  assert.equal(await pub('/api/link', jwt), 200, 'and the API');
  assert.equal(await at(`localhost:${PORT}`, '/'), 200, 'this machine gets the page');
  assert.equal(await at(`localhost:${PORT}`, '/funnel.js'), 200, 'and a module the page and server share');
  // CVL-994 B6: an edit is applied or undone only by a signed-in address on the data_edit list, with an explicit yes;
  // this machine (the terminal, Ask) previews but never applies; Ask has no tool for it; the editor module is never served.
  const pubPost = (path, body, headers = {}) => new Promise((resolve) => {
    const r = request({ port: PORT, host: '127.0.0.1', path, method: 'POST', headers: { host: 'wb.example.com', 'content-type': 'application/json', ...headers } }, (res) => {
      let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => { let b = t; try { b = JSON.parse(t); } catch { /* a plain-text refusal */ } resolve({ status: res.statusCode, body: b }); });
    });
    r.end(JSON.stringify(body));
  });
  assert.equal((await send('/api/edit/apply', { id: 'abcdef012345', yes: true })).status, 403, 'B6: this machine never applies an edit');
  assert.equal((await send('/api/edit/undo', { edit_id: '00000000-0000-4000-8000-000000000001', yes: true })).status, 403, 'B6: nor undoes one');
  assert.equal((await pubPost('/api/edit/apply', { id: 'abcdef012345', yes: true })).status, 403, 'B6: nor the public name without a sign-in');
  for (const [route, body] of [['/api/edit/apply', { id: 'abcdef012345' }], ['/api/edit/apply', { id: 'abcdef012345', yes: 'yes' }],
    ['/api/edit/undo', { edit_id: '00000000-0000-4000-8000-000000000001' }]]) {
    const r = await pubPost(route, body, jwt);
    assert.equal(r.status, 400, `B6: an allowed sign-in still has to say yes (${route} ${JSON.stringify(body)})`);
    assert.match(r.body.error, /say yes/i, 'B6: and is told so, before anything else is looked at');
  }
  const gone = await pubPost('/api/edit/apply', { id: 'abcdef012345', yes: true }, jwt);
  assert.equal(gone.status, 404, 'B6: an allowed sign-in applies only a preview made in the last 15 minutes');
  assert.match(gone.body.error, /preview again/i, 'B6: and says what to do');
  assert.equal((await pubPost('/api/edit/undo', { edit_id: 'not-an-id', yes: true }, jwt)).status, 400, 'B6: undo needs an edit id');
  assert.deepEqual(await get('/api/edits'), { ready: false, can: false, pending: [], done: [] }, 'B6: no editor login here, nobody signed in, nothing waiting');
  assert.ok(!TOOLS.some((t) => /apply|undo|edit/.test(t.name)), 'B6: Ask has no tool that applies or undoes an edit');
  assert.equal(await at(`localhost:${PORT}`, '/edits.mjs'), 404, 'B6: the editor module is never served');
  assert.equal(await pub('/edits.mjs', jwt), 404, 'B6: not even to a signed-in browser');
  assert.equal(await at(`localhost:${PORT}`, '/edits-view.js'), 200, 'B6: the Edits pane is');

  // Server-only code is never served, whoever asks.
  for (const path of ['/db.js', '/live.js', '/answer.js', '/engine.js', '/data.js', '/sample.js', '/rollup.js', '/serve.mjs', '/notes.mjs']) {
    assert.equal(await at(`localhost:${PORT}`, path), 404, `this machine does not get ${path}`);
    assert.equal(await pub(path, jwt), 404, `nor does a signed-in browser get ${path}`);
  }

  // 8. Files outside the folder, dotfiles and the program's own source stay unreachable.
  for (const path of ['/.impeccable/surfaces/index-html.md', '/serve.mjs', '/package.json', '/node_modules/.package-lock.json']) {
    assert.equal((await fetch(BASE + path)).status, 404, `${path} is not served`);
  }

  // Any whole number of days back up to 1095 is a range; live with no range opens on 7 days.
  assert.equal((await (await send('/api/question', { question: '#/workbench?range=45d', by: 'test' })).json()).question, '#/workbench?range=45d', 'a custom 45-day range is kept');
  assert.equal((await (await send('/api/question', { question: '#/workbench?src=live', by: 'test' })).json()).question, '#/workbench?src=live', 'live with no range means 7 days (the default, so not written)');
  assert.equal((await (await send('/api/question', { question: '#/workbench?src=live&range=28d', by: 'test' })).json()).question, '#/workbench?src=live&range=28d', 'live 28 days is written out');

  // 9. It installs as an app: the page names a manifest, the manifest opens standalone with
  //    192 and 512 px icons that load. No service worker, on purpose: offline is useless without
  //    this program, and a cached old screen is worse than none.
  assert.match(await (await fetch(BASE + '/')).text(), /<link rel="manifest" href="manifest\.webmanifest" crossorigin="use-credentials">/, 'the page names its manifest, fetched with the Access cookie (wb.example.com)');
  // The theme switch (owner, 7 Dec): a kept Light or Dark is applied before the styles paint; Auto follows the device.
  const page = await (await fetch(BASE + '/')).text();
  assert.ok(page.indexOf("localStorage.getItem('wb-theme')") > 0 && page.indexOf("localStorage.getItem('wb-theme')") < page.indexOf('shell.css'), 'the kept theme is applied before the styles load');
  assert.match(page, /id="theme-btn"/, 'the page has the theme switch');
  // [removed when published: a note that named a real site or a private business detail]
  const { TIPS, REGIONS, resolveTip } = await import('./keys.js');
  for (const k of [...Object.keys(TIPS), ...Object.keys(REGIONS)]) assert.match(page, new RegExp(`<kbd>${k.toUpperCase().replace('/', '\\/')}</kbd>`), `key tip ${k} is in the note`);
  assert.match(page, /<strong>Key tips<\/strong>/, 'the note explains key tips');
  assert.deepEqual([resolveTip('', 's'), resolveTip('', 'a'), resolveTip('', 'q'), resolveTip('', 'f')], [{ list: 'sites' }, { run: 'a' }, null, { region: 'f' }], 'first layer: a list, an action, a key with no badge, a part of the screen');
  assert.deepEqual([resolveTip('region', 'f', 20), resolveTip('region', 'w', 20)], [{ item: 14 }, null], 'inside a part, letters are its items: F is the 15th, not Fields again');
  assert.equal(Object.keys(REGIONS).filter((k) => TIPS[k]).length, 0, 'a part of the screen never shares a key with a first-layer action');
  assert.deepEqual([resolveTip('ranges', '1', 8), resolveTip('ranges', 'a', 8), resolveTip('ranges', 'i', 30), resolveTip('ranges', 'j', 30)], [{ item: 0 }, null, null, { item: 17 }], 'a list: 1 to 9 then letters without i, l or o');
  const css = await (await fetch(BASE + '/shell.css')).text();
  assert.match(css, /--ink: light-dark\(/, 'colours follow the theme through light-dark()');
  assert.match(css, /:root\[data-theme="dark"\] \{ color-scheme: dark;/, 'Dark forces the dark colours');
  assert.match(css, /:root\[data-theme="light"\] \{ color-scheme: light; \}/, 'Light forces the light colours');
  const mres = await fetch(BASE + '/manifest.webmanifest');
  assert.equal(mres.headers.get('content-type'), 'application/manifest+json', 'manifest served with its type');
  const manifest = await mres.json();
  assert.equal(manifest.display, 'standalone', 'opens in its own window');
  assert.equal(manifest.start_url, '/', 'starts on the workbench');
  for (const size of ['192x192', '512x512']) {
    const icon = manifest.icons.find((i) => i.sizes === size);
    assert.ok(icon, `a ${size} icon is listed`);
    const ires = await fetch(new URL(icon.src, BASE + '/'));
    assert.equal(ires.status, 200, `the ${size} icon loads`);
    assert.equal(ires.headers.get('content-type'), 'image/png', `the ${size} icon is a PNG`);
  }
  const { readdirSync, readFileSync } = await import('node:fs');
  for (const f of readdirSync(import.meta.dirname).filter((f) => /\.(js|html)$/.test(f))) {
    assert.doesNotMatch(readFileSync(new URL(f, import.meta.url), 'utf8'), /serviceWorker\.register/, `${f} registers no service worker`);
  }

  // 10. The live terminal is a root shell: no secret, no terminal; the right secret gets a live view of the session.
  //     The secret comes from wb token, which asks term.mjs: nothing else knows where it is kept.
  const secret = new URL(wb('token').match(/http:\/\/localhost:\d+\/\?token=\S+/)[0]).searchParams.get('token');
  assert.ok(secret.length >= 24, 'wb token prints the link with the secret');
  const refusal = await fetch(`${BASE}/api/term/check`);
  assert.equal(refusal.status, 403, 'the page can ask whether it holds the secret');
  assert.match((await refusal.json()).error, /wb\.mjs" token/, 'and the program words the refusal, naming its own wb');
  assert.equal((await fetch(`${BASE}/api/term/check`, { headers: { 'x-wb-token': secret } })).status, 204, 'the right secret passes');
  assert.equal((await fetch(`${BASE}/api/term/stream`)).status, 403, 'no secret, no terminal');
  assert.equal((await fetch(`${BASE}/api/term/stream?token=wrong`)).status, 403, 'a wrong secret is refused');
  assert.equal((await send('/api/term/input', { id: 'x', data: 'ls\r' }, { 'x-wb-token': 'wrong' })).status, 403, 'keystrokes need the secret too');
  const tv = await fetch(`${BASE}/api/term/stream?token=${encodeURIComponent(secret)}&cols=80&rows=24`);
  assert.equal(tv.status, 200, 'the secret opens a view');
  const tr = tv.body.getReader();
  let seen = '';
  while (!seen.includes('event: hello')) seen += new TextDecoder().decode((await tr.read()).value);
  const view = JSON.parse(seen.split('event: hello\ndata: ')[1].split('\n')[0]);
  assert.equal(view.session, SESSION, 'it shows the named session');
  while (!seen.includes('wb-started-5')) seen += new TextDecoder().decode((await tr.read()).value); // a new session runs its start command
  assert.equal((await send('/api/term/input', { id: view.id, data: 'echo wb-term-$((6*7))\r' }, { 'x-wb-token': secret })).status, 204, 'keystrokes are taken');
  while (!seen.includes('wb-term-42')) seen += new TextDecoder().decode((await tr.read()).value);
  await tr.cancel();
  assert.equal((await fetch(`${BASE}/vendor/xterm.js`)).status, 200, 'the terminal files are served by name');

  // Exact links: fixed days and an opened user are sealed only for a holder of the secret, and opened only by one.
  const exact = '#/workbench?range=7d&to=2026-11-10&open=1&ou=u_123';
  assert.equal((await send('/api/seal', { question: exact })).status, 403, 'no secret, no exact link');
  const blob = (await (await send('/api/seal', { question: exact }, { 'x-wb-token': secret })).json()).sealed;
  assert.doesNotMatch(blob, /u_123|2026-11-10/, 'the sealed link shows neither the user nor the days');
  assert.equal((await send('/api/unseal', { sealed: blob })).status, 403, 'it needs the secret to open');
  assert.equal((await (await send('/api/unseal', { sealed: blob }, { 'x-wb-token': secret })).json()).question, exact, 'and opens to the same question');
  const bent = blob.slice(0, -3) + (blob.endsWith('AAA') ? 'BBB' : 'AAA');
  assert.equal((await send('/api/unseal', { sealed: bent }, { 'x-wb-token': secret })).status, 400, 'a changed link is refused');

  // 11. The notebook: checked at the door, shared by the screen and the terminal. An analysis is
  //     filled in by the program from its question: the same dates and totals the answer gives.
  const made = await send('/api/notes', { kind: 'analysis', title: 'Paid social on mobile', question: '#/workbench?g=device&open=1', created_by: 'claude' });
  assert.equal(made.status, 201, 'a note is saved');
  const saved = await made.json(), nid = saved.id, was = await get(`/api/answer?question=${q('#/workbench?g=device')}`);
  assert.equal(saved.question, '#/workbench?g=device', 'it keeps the question, without the open number');
  assert.equal(saved.from_date, was.from.slice(0, 10), 'it pins the first day of the answer');
  assert.equal(saved.to_date, new Date(Date.parse(was.to) - 1).toISOString().slice(0, 10), 'and the last');
  assert.deepEqual(saved.totals, { users: was.total.users, visits: was.total.visits, converted: was.total.converted, rate: was.total.rate }, 'and the answer\'s own totals');
  const spare = await (await send('/api/notes', { kind: 'note', title: 'Delete me', created_by: 'claude' })).json();
  assert.match(wb('delete', spare.id.slice(0, 8)), /^Deleted /, 'wb delete removes a note by the start of its id');
  assert.equal((await send('/api/notes/delete', { id: spare.id })).status, 404, 'and a second delete finds nothing');
  assert.equal((await get('/api/notes')).notes.some((n) => n.id === spare.id), false, 'it is gone from the list');
  assert.equal((await send('/api/notes', { kind: 'analysis', title: 'x', question: '#/workbench', totals: { users: 1 } })).status, 400, 'totals are never sent in');
  assert.equal((await send('/api/notes', { kind: 'essay', title: 'x' })).status, 400, 'an unknown kind is refused');
  assert.equal((await send('/api/notes', { kind: 'note', title: 'x', totals: { rows: [1] } })).status, 400, 'totals never carry rows');
  assert.equal((await send('/api/notes', { kind: 'note', title: 'x', question: 'https://example.com' })).status, 400, 'a question is a workbench address');
  assert.equal((await send('/api/notes', { kind: 'note', title: 'x', secret_key: 'y' })).status, 400, 'unknown fields are refused');
  assert.equal((await send('/api/notes/update', { id: nid, status: 'done', next_step: 'Check the checkout on Safari' })).status, 200, 'a note can be marked done');
  const book = await get('/api/notes');
  assert.equal(book.store, 'memory', 'checks never write to the database');
  assert.equal(book.notes.find((n) => n.id === nid).status, 'done', 'the change is kept');
  await send('/api/question', { question: '#/workbench?g=device' });
  const printed = wb('save', 'Mobile from the terminal', 'saved by wb');
  assert.match(printed, /^Saved [0-9a-f]{8}: Mobile from the terminal\n {2}\d{4}-\d{2}-\d{2} to \d{4}-\d{2}-\d{2}: [\d,]+ users/, 'wb save prints the dates and totals the notebook recorded');
  const fromWb = (await get('/api/notes')).notes.find((n) => n.title === 'Mobile from the terminal');
  assert.equal(fromWb.created_by, 'claude', 'a terminal save is by claude');
  assert.equal(fromWb.question, (await get('/api/question')).question, 'and holds the question on screen');

  // 12. The terminal sends moves, and the program makes them on the question it holds.
  await send('/api/question', { question: '#/workbench?g=first_channel&open=1&on=9235&o=first_channel:is:Organic search', window: 'win-a' });
  const users = await get('/api/users');
  assert.equal(users.open, true, 'wb users reads the number open on screen');
  const sheet = await get(`/api/model?question=${q('#/workbench?g=first_channel&open=1&on=9235&o=first_channel:is:Organic search')}`);
  assert.equal(users.matched, sheet.drill.count, 'exactly the users the sheet lists');
  assert.equal((await get('/api/answer')).open.count, sheet.drill.count, 'wb where sees the open number too');
  const first = wb('users'), next = wb('users', '--offset=50');
  assert.match(first, /\n\.\.\. 9,185 more\. See the next 50 with: wb users --offset=50\n$/, 'wb users says how to see the next 50');
  assert.match(next, /\nUsers 51 to 100 of 9,235\.\n/, 'wb users --offset=50 prints the next 50');
  assert.ok(next.includes((await get('/api/users?offset=50')).users[0].id) && !first.includes((await get('/api/users?offset=50')).users[0].id), 'and they are the next users, not the first ones again');
  const listen = await fetch(`${BASE}/api/events?window=win-a`), lr = listen.body.getReader();
  const told = (async () => { let t = ''; while (!t.includes('event: question')) t += new TextDecoder().decode((await lr.read()).value); return JSON.parse(t.split('event: question\ndata: ')[1].split('\n')[0]); })();
  const measured = await (await send('/api/question', { move: 'measure', args: ['visits'], by: 'wb measure visits' })).json();
  assert.equal(measured.question, '#/workbench?m=visits&g=first_channel&open=1&on=9235&o=first_channel%3Ais%3AOrganic+search', 'a measure move keeps the open users');
  assert.equal((await told).window, 'win-a', 'and is sent to the window last used, not to every window');
  await lr.cancel();
  await new Promise((r) => setTimeout(r, 100)); // the program sees window A's stream close
  const other = await fetch(`${BASE}/api/events?window=win-b`), or = other.body.getReader();
  // CVL-994 A1 (was: every open window follows): with the window last used closed, no window follows; each is told.
  const toldB = (async () => { let t = ''; while (!/event: (question|moved)/.test(t)) t += new TextDecoder().decode((await or.read()).value); return t.match(/event: (question|moved)/)[1]; })();
  await send('/api/question', { move: 'compare', args: [true], by: 'wb compare on' });
  assert.equal(await toldB, 'moved', 'when the window last used has closed, no open window follows: it is told another moved');
  await or.cancel();
  await send('/api/question', { move: 'compare', args: [false], by: 'wb compare off' });
  const narrowed = await (await send('/api/question', { move: 'only', args: ['device', 'Mobile'], by: 'wb only device mobile' })).json();
  assert.equal(narrowed.question, '#/workbench?m=visits&g=first_channel&f=device%3Ais%3AMobile', 'a move that changes who is counted closes them');
  assert.equal((await send('/api/question', { move: 'nope', args: [], by: 'test' })).status, 400, 'an unknown move is refused');
  assert.equal((await send('/api/question', { move: 'only', args: 'device', by: 'test' })).status, 400, 'arguments are a list');
  assert.equal((await send('/api/question', { move: 'only', args: [{ x: 1 }, 'y'], by: 'test' })).status, 400, 'of short texts');
  assert.match(wb('range', '14d'), /^Last 14 days · grouped by First channel · Device is Mobile\n/, 'wb range is a move and prints the new question');
  assert.match(wb('show', 'g=device'), /^Last 14 days · grouped by Device\n/, 'wb show keeps the range on screen');
  assert.match(wb('fix', '2026-11-10'), /^14 days to 2026-11-10 · grouped by Device\n/, 'wb fix ends the days on a fixed day');
  assert.match(wb('fix', 'off'), /^Last 14 days · grouped by Device\n/, 'and wb fix off lets them roll again');
  // With compare on, the terminal prints the earlier totals and each change as the screen writes them: a rate in points, money as on screen.
  const cmp = wb('compare', 'on');
  assert.match(cmp, /^Last 14 days · grouped by Device · compared with the period before\n[\d,]+ users, .*revenue \$[\d,]+/, 'wb compare names the comparison and writes money as the screen does');
  assert.match(cmp, /\nBefore \(\d+ \w+ \d{4} to \d+ \w+ \d{4}\): [\d,]+ users/, 'it prints the totals of the period before, with their dates');
  assert.match(cmp, /\nChange: users (▲|▼) [\d.]+%, .*rate ((▲|▼) )?[\d.]+ pts, revenue USD /, 'and each change, the rate in points, revenue per currency');
  assert.match(wb('answer'), /Revenue USD +Revenue AED +Change in users\n/, 'wb answer has one revenue column per currency and a Change column');
  wb('compare', 'off');
  wb('only', 'device', 'mobile');
  assert.match(wb('also', 'device', 'tablet'), /^Last 14 days · grouped by Device · Device is Mobile or Tablet\n/, 'wb also keeps a second value on a field, as the screen does');
  assert.deepEqual([(await get('/api/answer?rev=0')).revenue_read, (await get('/api/answer')).revenue_read], [false, true], 'the server asks one answer without revenue when told, and keeps the question on screen as it was');
  assert.equal((await get('/api/fields?question=' + q('#/workbench?src=live'))).fields.length, 16, 'the live field list is fixed: given without a database'); // CVL-994 A7: step; CVL-1057: browser, os

  // The trail: the owner's own clicks are listed too, marked as the owner's and never echoed to a screen;
  // the terminal reads the same list with wb log. It holds the latest 200 moves, in memory only.
  {
    const watch = await fetch(`${BASE}/api/events`), r2 = watch.body.getReader();
    const told = (async () => { let text = ''; while (!/event: (question|trail)/.test(text)) text += new TextDecoder().decode((await r2.read()).value); return text.match(/event: (question|trail)/)[1]; })();
    await send('/api/question', { question: '#/workbench?g=browser&m=rate&f=device:is:Mobile', window: 'owner-tab' });
    assert.equal(await told, 'trail', 'a click is announced as a trail change, not as a move for the screen to follow');
    await r2.cancel();
    let trail = (await get('/api/link')).log;
    assert.deepEqual([trail[0].who, trail[0].by, trail[0].question], ['owner', 'Sample · Last 28 days · grouped by Browser · Device is Mobile · Conversion rate', '#/workbench?m=rate&g=browser&f=device%3Ais%3AMobile'], 'the owner\'s click is in the trail, in words, with its question');
    assert.equal(trail[1].who, 'terminal', 'the terminal\'s moves are marked as the terminal\'s');
    await send('/api/question', { question: '#/workbench?g=browser&m=rate&f=device:is:Mobile', window: 'owner-tab' });
    assert.equal((await get('/api/link')).log.length, trail.length, 'a window reporting the same question again adds nothing');
    const printed = wb('log');
    assert.match(printed, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}  owner     Sample · Last 28 days · grouped by Browser/, 'wb log prints the owner\'s click first');
    assert.match(printed, /  terminal  wb fix off\n/, 'and the terminal\'s commands');
    assert.equal(JSON.parse(wb('log', '--json')).length, trail.length, 'wb log --json is the whole trail');
    for (let i = 0; i < 210; i++) await send('/api/question', { question: `#/workbench?range=${i % 2 ? '7d' : '14d'}`, window: 'owner-tab' });
    trail = (await get('/api/link')).log;
    assert.equal(trail.length, 200, 'the trail keeps the latest 200 moves');
    assert.match(wb('log'), /\n\.\.\. 180 older\. Add --all to see them\.\n$/, 'wb log shows the latest 20 unless asked for all');
  }

  // 10. The tool contract over MCP (contract.js, mcp.mjs): the same tools for every AI client, nothing else,
  //     no wb flag smuggled inside a value, previews only on live data, and strangers refused.
  {
    const rpc = (body, headers = {}) => fetch(`${BASE}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const init = await (await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })).json();
    assert.equal(init.result.protocolVersion, '2025-06-18', 'MCP: initialize agrees a protocol version');
    assert.equal((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status, 202, 'MCP: a notification gets 202');
    const names = (await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()).result.tools.map((t) => t.name);
    assert.deepEqual(names, TOOLS.map((t) => t.name), 'MCP lists exactly the contract');
    assert.ok(!names.some((n) => /delete|token|apply|status/.test(n)), 'no delete, secret, apply or status tool');
    const call = async (name, args) => (await (await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name, arguments: args } })).json()).result;
    assert.match((await call('workbench_where', {})).content[0].text, /users.*\[sample data\]/s, 'a tool answers with what wb prints');
    assert.match((await call('workbench_unfilter', { field: '--all' })).content[0].text, /"field" is not valid/, 'a value may not carry a wb flag (wb would drop it and remove every filter)');
    assert.equal((await call('workbench_user', { id: 'x', extra: 1 })).isError, true, 'an input the tool does not take is refused');
    assert.equal((await call('workbench_delete', { id: 'x' })).isError, true, 'a tool outside the contract does not exist');
    assert.match((await call('preview_mark', { as: 'bot', referrer: 'x.com' })).content[0].text, /Previews read live data/, 'previews refuse sample data');
    assert.equal((await rpc({ jsonrpc: '2.0', id: 4, method: 'tools/list' }, { origin: 'https://evil.example' })).status, 403, 'MCP refuses a page from elsewhere');
    assert.equal((await fetch(`${BASE}/mcp`)).status, 405, 'MCP is POST only');
    const asked = await send('/api/ask', { text: '' });
    assert.equal(asked.status, 400, 'Ask needs a question');
  }

  // 13. SEO: the DataForSEO door (seo.mjs) as the program serves it. The lists and a sandbox run are for this machine's page;
  // a billed run needs the owner (the sign-in or the secret), stops at the day's cap, and the login never comes back.
  {
    const ep = '/v3/serp/google/organic/live/advanced', ask = (mode) => ({ mode, m: 'POST', p: ep, body: [{ keyword: 'check' }] });
    const cat = await get('/api/seo/catalogue');
    assert.equal(cat.endpoints.length, 564, 'SEO: the whole DataForSEO list is served');
    assert.equal((await get(`/api/seo/endpoint?m=POST&p=${encodeURIComponent(ep)}`)).price.normal[0].cost, 0.002, 'SEO: an endpoint comes with the account\'s listed price');
    assert.equal((await fetch(`${BASE}/api/seo/endpoint?m=POST&p=/v3/nope`)).status, 404, 'SEO: an endpoint that is not listed is not found');
    const sample = await send('/api/seo/run', ask('sandbox'));
    assert.equal(sample.status, 200, 'SEO: a sandbox run needs no owner');
    assert.equal((await sample.json()).cost, 0, 'SEO: and costs nothing');
    const made = dfsCalls.length;
    assert.equal((await send('/api/seo/run', ask('live'))).status, 403, 'SEO: a billed run without the owner is refused');
    assert.equal((await send('/api/seo/run', ask('live'), { 'x-wb-token': 'wrong' })).status, 403, 'SEO: a wrong secret is not the owner');
    assert.equal((await send('/api/seo/run', ask('LIVE'))).status, 403, 'SEO: anything that is not a sandbox run needs the owner');
    assert.equal((await send('/api/seo/run', ask('live'), { 'x-wb-token': secret, origin: 'https://evil.example' })).status, 403, 'SEO: a page from elsewhere cannot spend, even with the secret');
    assert.equal((await fetch(`${BASE}/api/seo/run`, { method: 'POST', headers: { 'content-type': 'text/plain', 'x-wb-token': secret }, body: JSON.stringify(ask('live')) })).status, 415, 'SEO: a form post is not a run');
    assert.equal(dfsCalls.length, made, 'SEO: a refused run never reaches DataForSEO');
    const first = await send('/api/seo/run', ask('live'), { 'x-wb-token': secret });
    assert.equal(first.status, 200, 'SEO: the secret may make a billed run');
    const firstAnswer = await first.json();
    assert.equal(firstAnswer.cost, 0.006, 'SEO: its cost is what DataForSEO reported');
    // The signed-in owner under the public name: 0.006 spent + 0.002 listed fits the one-cent cap; after it, 0.012 is spent.
    const owner = await new Promise((resolve) => {
      const r = request({ port: PORT, host: '127.0.0.1', path: '/api/seo/run', method: 'POST', headers: { host: 'wb.example.com', 'content-type': 'application/json', 'cf-access-jwt-assertion': signedIn } }, (res) => { res.resume(); resolve(res.statusCode); });
      r.end(JSON.stringify(ask('live')));
    });
    assert.equal(owner, 200, 'SEO: the signed-in owner may make a billed run');
    const billed = () => dfsCalls.filter((c) => c.path === ep).length, calls = billed();
    const over = await send('/api/seo/run', ask('live'), { 'x-wb-token': secret });
    assert.equal(over.status, 429, 'SEO: past the day\'s cap a billed run is refused');
    assert.match((await over.json()).error, /cap/, 'SEO: and says why');
    assert.equal(billed(), calls, 'SEO: the refused run never reaches the endpoint (only the free price list is read)');
    assert.equal((await send('/api/seo/run', ask('sandbox'))).status, 200, 'SEO: the sandbox is never capped');
    const trail = await get('/api/seo/runs');
    assert.equal(trail.spent, 0.012, 'SEO: the day\'s spend is the billed runs');
    assert.deepEqual(trail.runs.map((r) => `${r.by} ${r.mode}`), ['this machine sandbox', 'owner live', 'secret live', 'this machine sandbox'], 'SEO: every run is in the trail, newest first, with who made it');
    const login = `Basic ${Buffer.from('check:check').toString('base64')}`;
    assert.ok(dfsCalls.filter((c) => c.path === ep).every((c) => c.auth === login && c.method === 'POST' && c.body === JSON.stringify([{ keyword: 'check' }])), 'SEO: DataForSEO gets the login and the request as written');
    assert.ok(!JSON.stringify([cat, trail, firstAnswer]).includes(login.slice(6)), 'SEO: the login is in no answer');
    const pubd = await get('/api/seo/product');
    assert.deepEqual([pubd.tools.map((t) => t.name), pubd.playbooks.map((p) => p.name)], [['cvl_seo_brief'], ['planning-content']], 'SEO: Convertlyft\'s published SEO tools and playbooks are listed');
    for (const [path, code] of [['/seo.mjs', 404], ['/dfs-catalogue.json', 404], ['/ops/dfs-catalogue.py', 404], ['/seo-view.js', 200], ['/seo-shape.js', 200], ['/project.js', 200], ['/seo.css', 200]]) assert.equal((await fetch(BASE + path)).status, code, `SEO: ${path} answers ${code}`);
    assert.ok(!TOOLS.some((t) => /seo|dataforseo|dfs/i.test(t.name)), 'SEO: the locked Ask AI has no tool that reaches DataForSEO');
    // A spend log with a torn line: the day's spend is not known, so a billed run is refused and says the log needs mending.
    (await import('node:fs')).appendFileSync(`${HOME}/.config/cvl-workbench/seo-runs.jsonl`, '{"at":17953');
    const reached = billed(); // the stand-in answers for the sandbox too, so count from here
    const torn = await send('/api/seo/run', ask('live'), { 'x-wb-token': secret });
    assert.equal(torn.status, 429, 'SEO: a damaged spend log stops billed runs');
    assert.match((await torn.json()).error, /cannot be read.*Mend the log/s, 'SEO: and the answer says the log needs mending');
    assert.equal(billed(), reached, 'SEO: the stopped run never reaches the endpoint');
    assert.equal((await get('/api/seo/runs')).damaged, 1, 'SEO: the Runs tab is told');
    assert.equal((await send('/api/seo/run', ask('sandbox'))).status, 200, 'SEO: the free sample run still works');
  }

  // [removed when published: a note that named a real site or a private business detail]
  // workbench gets three invented sites from a stand-in for the database's API on this machine (WB_CHECK_DB): no database
  // [removed when published: a note that named a real site or a private business detail]
  {
    const OWN = { id: 'cb6b50ba-4196-4c7a-8bcb-e3ec20376885', name: 'compasslists', site_url: 'https://own.example.com' };
    const SHOP = { id: '22222222-0000-4000-8000-000000000000', name: 'Example Shop', site_url: 'https://shop.example.com' };
    const EU = { id: '33333333-0000-4000-8000-000000000000', name: 'Example Shop EU', site_url: 'https://eu.example.com' };
    const reads = [], ANN = '00000000-0000-4000-8000-000000000001', BEN = '00000000-0000-4000-8000-000000000002';
    const nobody = { in_range: 0, total: {}, prev: null, groups: [], groups_prev: [], time: [], time_prev: [], drill: { count: 0, rows: [] } };
    const api = createServer((req, res) => {
      let sent = '';
      req.on('data', (c) => { sent += c; });
      req.on('end', () => {
        const sql = JSON.parse(sent).query;
        reads.push(sql);
        // The site list; the two reads of CVL-1024 (the newest recordings, then each person's recordings); any other read.
        const rows = /from workspaces/.test(sql) ? [OWN, SHOP, EU]
          : /from operator\.recordings\s+where/.test(sql) ? [{ rec: { looked: sql.includes(EU.id) ? 2000 : 1999, ids: [ANN, BEN] } }]
            : /join operator\.recordings/.test(sql) ? [{ v: ANN, n: 2, latest: 'visit-new' }, { v: BEN, n: 1, latest: 'visit-b' }]
              : [{ pages: [], model: nobody }];
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(rows));
      });
    });
    await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
    const env = { ...process.env, PORT: PORT + 1, HOME, WB_NO_LIVE: '1', WB_CHECK_DB: `http://127.0.0.1:${api.address().port}` };
    const second = spawn(process.execPath, ['serve.mjs'], { cwd: import.meta.dirname, env });
    try {
      await new Promise((resolve) => second.stdout.once('data', resolve));
      const at = async (path, body) => {
        const r = await fetch(`http://127.0.0.1:${PORT + 1}${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
        return { status: r.status, ...(await r.json()) };
      };
      // Not execFileSync: the stand-in above answers from this process, so it must not be blocked while wb waits for it.
      const wb2 = (...args) => new Promise((resolve) => execFile(process.execPath, ['wb.mjs', ...args], { cwd: import.meta.dirname, env: { ...env, WB_URL: `http://127.0.0.1:${PORT + 1}` }, encoding: 'utf8' }, (err, out, errs) => {
        // wb names its target first (target.js); it must be this second workbench, and the rest is the answer.
        assert.ok(errs.startsWith(`wb → 127.0.0.1:${PORT + 1}\n`), errs.slice(0, 80));
        resolve({ status: err ? err.code : 0, text: out + errs.replace(/^wb → .*\n/, '') });
      }));
      const held = async () => (await at('/api/question')).question;
      const noRead = /^compasslists is not read from the terminal or Ask/, noMove = /^compasslists is opened only from its own screen/;
      const start = await held();
      assert.ok(!start.includes('ws='), 'the second workbench starts on sample data');

      // A read that names its site reads that site, from the API and from wb, and the screen stays where it was.
      let r = await at(`/api/pages/list?site=${SHOP.id}`);
      assert.deepEqual([r.status, r.site], [200, 'Example Shop'], 'a page read reads the site ?site= names');
      r = await at(`/api/users?site=${SHOP.id}`);
      assert.deepEqual([r.status, r.site], [200, 'Example Shop'], 'the users read reads the site ?site= names');
      assert.ok(r.question.includes(`ws=${SHOP.id}`), 'and says so in its question');
      let said = await wb2('pages', '--site=Example Shop');
      assert.equal(said.status, 0, said.text);
      assert.match(said.text, /\[LIVE data, Example Shop\]/, 'wb --site=<name> sends the site');
      assert.equal((await at('/api/pages/list?site=44444444-0000-4000-8000-000000000000')).status, 404, 'an id no site has is refused');
      reads.length = 0; await at(`/api/pages/list?site=${SHOP.id}`);
      assert.ok(reads.some((x) => /from wb_visitor_day_state/.test(x) && x.includes(SHOP.id)), 'a page read asks for the site\'s own days, as an answer does (CVL-994)');
      // CVL-1024: with no filter on the question, wb recordings reads the newest recordings themselves and never
      // rolls the site's users up; with a filter, and for the users list, the question's users are read as before.
      const rolledUp = () => reads.some((x) => / as model/.test(x)), direct = () => reads.some((x) => /from operator\.recordings\s+where/.test(x));
      reads.length = 0;
      r = await at(`/api/users?recorded=1&site=${SHOP.id}`);
      assert.deepEqual([r.status, r.site, r.looked, r.look_cap, r.people_cap], [200, 'Example Shop', 1999, 2000, 50], 'recordings: read on the named site, and it says how far it looked and how many people it lists at most');
      assert.deepEqual(r.users, [{ id: ANN, recorded: 2, recording: `https://convertlyft.example/app/#/replays?session=visit-new&ws=${SHOP.id}` },
        { id: BEN, recorded: 1, recording: `https://convertlyft.example/app/#/replays?session=visit-b&ws=${SHOP.id}` }], 'recordings: the people, newest first, each with a count and the newest link');
      assert.deepEqual([direct(), rolledUp()], [true, false], 'recordings: no filter, so the users are not rolled up');
      said = await wb2('recordings', '--site=Example Shop');
      assert.equal(said.status, 0, said.text);
      assert.match(said.text, /^2 users with a recorded visit \(the newest, 50 at most\), from the newest 1,999 recordings in the dates on screen {3}\[LIVE data, Example Shop\]\n/, 'wb recordings says what it looked at');
      assert.doesNotMatch(said.text, /no further/, 'one short of the bound is not the bound');
      assert.match((await wb2('recordings', '--site=Example Shop EU')).text, /from the newest 2,000 recordings .*\nIt looks at the newest 2,000 recordings and no further\./, 'and says so when it reached its bound');
      reads.length = 0;
      r = await at(`/api/users?recorded=1&site=${SHOP.id}&question=${q('#/workbench?f=device:is:Mobile')}`);
      assert.deepEqual([r.status, direct(), rolledUp()], [200, false, true], 'recordings with a filter: the question\'s users, as before');
      reads.length = 0;
      r = await at(`/api/users?recorded=1&question=${q(`#/workbench?src=live&ws=${SHOP.id}&open=1&o=device:is:Desktop`)}`);
      assert.deepEqual([r.status, r.looked, direct(), rolledUp()], [200, undefined, false, true], 'recordings with a number open: the users behind that number, as before');
      reads.length = 0;
      r = await at(`/api/users?site=${SHOP.id}`);
      assert.deepEqual([r.status, r.looked, direct()], [200, undefined, false], 'the users list itself is read as before (its roll-up is still kept from the read above)');
      assert.equal(await held(), start, 'none of these reads moved the screen');

      // A name that fits several sites is refused, never guessed.
      said = await wb2('pages', '--site=example');
      assert.equal(said.status, 1);
      assert.match(said.text, /^"example" fits 3 sites: /, 'an ambiguous --site is refused');

      // [removed when published: a note that named a real site or a private business detail]
      for (const path of [`/api/pages/list?site=${OWN.id}`, `/api/pages/clicks?path=/&site=${OWN.id}`, `/api/users?site=${OWN.id}`, `/api/users?recorded=1&site=${OWN.id}`,
        `/api/pages/list?site=${OWN.id}&question=${q(`#/workbench?src=live&ws=${OWN.id}`)}`, `/api/users?site=${OWN.id}&question=${q(`#/workbench?src=live&ws=${OWN.id}`)}`]) {
        r = await at(path);
        assert.equal(r.status, 403, path);
        assert.match(r.error, noRead, path);
      }
      said = await wb2('pages', '--site=compasslists');
      assert.equal(said.status, 103, 'the 403 comes through as wb\'s exit code (less 300)');
      assert.match(said.text, noRead, 'wb refuses the read too');

      // Nor does a terminal or Ask move the screen onto it: from sample data, or from another site.
      const moves = [{ move: 'site', args: [OWN.id], by: 'check' }, { move: 'source', args: ['live', OWN.id], by: 'check' }];
      for (const m of moves) { r = await at('/api/question', m); assert.equal(r.status, 403, m.move); assert.match(r.error, noMove, m.move); }
      said = await wb2('site', 'compasslists');
      assert.equal(said.status, 103);
      assert.match(said.text, noMove, 'wb site refuses the move');
      assert.equal(await held(), start, 'the screen did not move');
      r = await at('/api/question', { move: 'site', args: [SHOP.id], by: 'check' });
      assert.equal(r.status, 200, 'another site is opened as before');
      assert.ok((await held()).includes(`ws=${SHOP.id}`));
      for (const m of moves.slice(0, 1)) { r = await at('/api/question', m); assert.equal(r.status, 403, 'from another site'); }
      assert.equal((await at(`/api/pages/list?site=${OWN.id}`)).status, 403, 'and still not read from there');

      // [removed when published: a note that named a real site or a private business detail]
      r = await at('/api/question', { question: `#/workbench?src=live&ws=${OWN.id}`, window: 'win-own' });
      assert.equal(r.status, 200);
      r = await at(`/api/pages/list?site=${OWN.id}`);
      assert.deepEqual([r.status, r.site], [200, 'compasslists'], 'read from its own screen');
    } finally {
      second.kill();
      api.close();
    }
  }

  console.log(`ok: a terminal connects and moves the screen, both read one answer (${theirs.total.users} users), a number equals its list, moves are made on the held question, the open number reaches the terminal, the notebook fills in an analysis, the trail holds the owner's clicks, strangers are refused`);
} finally {
  server.kill();
  dfs.close();
  try { (await import('node:child_process')).execFileSync('tmux', ['kill-session', '-t', `=${SESSION}`], { stdio: 'ignore' }); } catch { /* never started */ }
}
