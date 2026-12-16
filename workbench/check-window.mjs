// [removed when published: a note that named a real site or a private business detail]
// took over the owner's screen, and Pages showed one site's numbers under another's name).
//   - a window's Pages reads always name that window's own question;
//   - opening a window never tells the program its question: only using it does (a click, Back, focus);
//   - a terminal move reaches only the window the owner last used; every other window is told, and reads nothing.
// Run: node check-window.mjs
import { sparePort } from './target.js';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createReporter, pagesUrl } from './window-state.js';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const Q = '#/workbench?src=live&ws=11111111-0000-4000-8000-000000000000&range=7d';

await ok('every Pages read names the window\'s own question', () => {
  for (const tab of ['list', 'clicks', 'scroll', 'friction', 'outbound']) {
    const u = new URL(pagesUrl(tab, { path: '/pricing', device: 'mobile', question: Q }), 'http://x');
    assert.equal(u.pathname, `/api/pages/${tab}`);
    assert.equal(u.searchParams.get('question'), Q, `${tab} carries the question`);
  }
});
await ok('the page and device go only where the tab uses them', () => {
  const p = (tab) => Object.fromEntries(new URL(pagesUrl(tab, { path: '/pricing', device: 'mobile', question: Q }), 'http://x').searchParams);
  assert.deepEqual(p('clicks'), { question: Q, path: '/pricing', device: 'mobile' });
  assert.deepEqual(p('scroll'), { question: Q, path: '/pricing', device: 'mobile' });
  assert.deepEqual(p('friction'), { question: Q, device: 'mobile' });
  assert.deepEqual(p('outbound'), { question: Q });
  assert.deepEqual(p('list'), { question: Q });
});
await ok('a window says nothing until it is used; then it reports every change', () => {
  const sent = [];
  const report = createReporter(() => sent.push(1));
  report(); report(); // opening: the boot read, a remembered site filled in, a cut the source lacks taken out
  assert.equal(sent.length, 0, 'opening a window never reports');
  report(true); // a click, Back, or the window taking focus
  assert.equal(sent.length, 1);
  report(); // later corrections of a question this window owns are reported
  assert.equal(sent.length, 2);
});

await ok('app.js: opening a window never reports; every report outside load() is a use (Bugs Lead #8 LOW-1)', () => {
  const app = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  const loadAt = app.indexOf('async function load() {'), loadEnd = app.indexOf('\n}\n', loadAt);
  assert.ok(loadAt > 0 && loadEnd > loadAt, 'load() is found');
  const outside = app.slice(0, loadAt) + app.slice(loadEnd);
  const calls = [...outside.matchAll(/\breport\(([^)]*)\)/g)].map((m) => m[1]);
  assert.ok(calls.length >= 4, 'the uses are found: a click, the user pick, Back, focus');
  assert.deepEqual(calls.filter((a) => a.trim() !== 'true'), [], 'outside load(), every report call is report(true)');
  const boot = app.slice(app.lastIndexOf('refreshLink().then('));
  assert.ok(!/\breport\(/.test(boot), 'the boot block reports nothing');
});

// The program on a spare port, its own home and tmux session, no live data.
const PORT = sparePort(process.env.WB_WINDOW_CHECK_PORT, 3197), BASE = `http://127.0.0.1:${PORT}`;
const HOME = mkdtempSync(`${tmpdir()}/wb-window-`);
const server = spawn(process.execPath, ['serve.mjs'], { cwd: import.meta.dirname, env: { ...process.env, PORT, WB_NO_LIVE: '1', HOME, WB_TMUX_SESSION: `wb-window-${PORT}` }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => server.stdout.once('data', resolve));
const send = (body) => fetch(`${BASE}/api/question`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
/** A window's event stream: one reader pumps every event into a list; next(event) resolves with the data of the next
 * event of that name not yet taken, or null after `ms`. */
async function listen(name) {
  const r = (await fetch(`${BASE}/api/events?window=${name}`)).body.getReader();
  const got = [];
  let text = '';
  (async () => {
    try {
      for (;;) {
        const { value, done } = await r.read();
        if (done) return;
        text += new TextDecoder().decode(value);
        let end;
        while ((end = text.indexOf('\n\n')) >= 0) {
          const block = text.slice(0, end); text = text.slice(end + 2);
          const ev = block.match(/^event: (.*)$/m)?.[1], data = block.match(/^data: (.*)$/m)?.[1];
          if (ev && data) got.push({ ev, data: JSON.parse(data) });
        }
      }
    } catch { /* closed */ }
  })();
  const next = async (event, ms = 800) => {
    for (const until = Date.now() + ms; Date.now() < until; await new Promise((res) => setTimeout(res, 20))) {
      const at = got.findIndex((e) => e.ev === event);
      if (at >= 0) return got.splice(at, 1)[0].data;
    }
    return null;
  };
  return { next, close: () => r.cancel() };
}

try {
  await ok('a terminal move reaches only the window last used; the other window is told and moves nothing', async () => {
    const a = await listen('win-a'), b = await listen('win-b');
    await send({ question: '#/workbench?g=device', window: 'win-a' }); // the owner clicks in window A
    const toA = a.next('question'), toB = b.next('question'), movedB = b.next('moved');
    await send({ move: 'measure', args: ['visits'], by: 'wb measure visits' });
    assert.equal((await toA)?.window, 'win-a', 'window A follows the terminal');
    assert.equal(await toB, null, 'window B is never sent the question');
    assert.deepEqual(await movedB, { by: 'wb measure visits', window: 'win-a' }, 'window B hears that window A moved');
    await a.close(); await b.close();
  });
  await ok('with the window last used closed, no window follows the terminal', async () => {
    const a = await listen('win-c'), b = await listen('win-d');
    await send({ question: '#/workbench?g=browser', window: 'win-c' });
    await a.close();
    await new Promise((r) => setTimeout(r, 150)); // the program sees window C's stream close
    const toD = b.next('question'), movedD = b.next('moved');
    await send({ move: 'compare', args: [true], by: 'wb compare on' });
    assert.equal(await toD, null, 'the open window does not take the terminal\'s move');
    assert.deepEqual(await movedD, { by: 'wb compare on', window: null }, 'and is told that no window follows');
    await b.close();
  });
  console.log(`check-window: ${passed} checks passed`);
} finally {
  server.kill();
}
