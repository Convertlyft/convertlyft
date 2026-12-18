// Replays and click maps played in the workbench (rec.mjs, player.js, play.html, the Pages view's Map tab).
//   A recording is read only after the reader says it still plays; only that visit's own files are read; the storage key
//   only ever goes to its own project; the player is the product's, byte for byte; recording links open here only when
//   this workbench holds a storage key.
// Run: node check-play.mjs
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { gzipSync, brotliCompressSync } from 'node:zlib';
import { createRec, storageTarget } from './rec.mjs';
import { ownPlayerLink, playerLink } from './heat.js';
import { pagesUrl } from './window-state.js';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const WS = '11111111-2222-4333-8444-555555555555', S = 'visit_a1';
const jwt = (ref) => `x.${Buffer.from(JSON.stringify({ ref, role: 'service_role' })).toString('base64url')}.y`;
const KEY = jwt('abcdefghijklmnop'), URL_ = 'https://abcdefghijklmnop.supabase.co';
const gz = (o) => gzipSync(Buffer.from(JSON.stringify(o)));

/** A reader that answers the recordings gate with `rows`, and notes every query. */
const reader = (rows) => { const sent = []; return { sent, query: async (sql) => { sent.push(sql); return { rows }; } }; };
/** Storage holding `files` (path -> bytes); notes every request. */
function storage(files) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, auth: init.headers?.Authorization, method: init.method ?? 'GET' });
    const u = new URL(url);
    if (u.pathname.endsWith('/object/list-v2/replays')) {
      const { prefix } = JSON.parse(init.body);
      // As Storage does: a LIKE match, so `_` in the prefix also answers another visit's folder.
      const like = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/_/g, '.')}`);
      const objects = Object.keys(files).filter((p) => like.test(p)).map((name) => ({ name, created_at: '2026-12-16T10:00:00Z' }));
      return new Response(JSON.stringify({ objects, hasNext: false }), { status: 200 });
    }
    const path = decodeURIComponent(u.pathname.replace('/storage/v1/object/replays/', ''));
    return files[path] ? new Response(files[path], { status: 200 }) : new Response('{"statusCode":"404"}', { status: 400 });
  };
  return { calls, fetchImpl };
}

await ok('the key goes only to its own project, over https', () => {
  assert.equal(storageTarget(URL_, KEY), URL_);
  assert.equal(storageTarget('https://otherproject.supabase.co', KEY), null);
  assert.equal(storageTarget('http://abcdefghijklmnop.supabase.co', KEY), null);
  assert.equal(storageTarget('https://storage.example.com', 'opaque-key'), 'https://storage.example.com');
  assert.equal(storageTarget('http://storage.example.com', 'opaque-key'), null);
  assert.equal(storageTarget('', KEY), null);
  assert.equal(createRec(reader([]), { url: 'https://evil.example', key: KEY }).available, false);
});

await ok('a recording the reader does not list as playing is never read from storage', async () => {
  const st = storage({ [`rec/${WS}/${S}/p1-1/000001.json.gz`]: gz({ e: [] }) });
  const rec = createRec(reader([]), { url: URL_, key: KEY, fetchImpl: st.fetchImpl });
  await assert.rejects(rec.recording(WS, S), (e) => e.code === 404 && /older than 30 days, or was erased/.test(e.message));
  assert.equal(st.calls.length, 0);
});

await ok('bad ids are refused before anything is read', async () => {
  const db = reader([{}]), st = storage({});
  const rec = createRec(db, { url: URL_, key: KEY, fetchImpl: st.fetchImpl });
  await assert.rejects(rec.recording('not-a-site', S), (e) => e.code === 422);
  await assert.rejects(rec.recording(WS, "x' or '1'='1"), (e) => e.code === 422);
  assert.equal(db.sent.length + st.calls.length, 0);
});

await ok('only this visit\'s own files are read, in page order, with stored stylesheets put back', async () => {
  const css = 'body{color:red}', hash = createHash('sha256').update(css).digest('hex');
  const st = storage({
    [`rec/${WS}/${S}/b-2/000001.json.gz`]: gz({ e: [[0, 0, 2, 'second']] }),
    [`rec/${WS}/${S}/a-1/000001.json.gz`]: gz({ e: [[0, 0, 1, 'first']], p: [[0, 7, `\u0001cvl-css:${hash}`]] }),
    [`rec/${WS}/visitXa1/z-9/000001.json.gz`]: gz({ e: [[0, 0, 9, 'ANOTHER VISIT']] }), // what the LIKE match also answers
    [`assets/${WS}/blob/${hash}.css.br`]: brotliCompressSync(Buffer.from(css)),
  });
  const db = reader([{ started_at: '2026-12-16T10:00:00Z', last_at: '2026-12-16T10:05:00Z', truncated: false }]);
  const out = await createRec(db, { url: URL_, key: KEY, fetchImpl: st.fetchImpl }).recording(WS, S);
  assert.match(db.sent[0], /from operator\.recordings\s+where workspace_id = '11111111-2222-4333-8444-555555555555' and session_id = 'visit_a1' and playable/);
  assert.equal(out.format, 'rec1');
  assert.equal(out.uploads.length, 2);
  assert.ok(!JSON.stringify(out).includes('ANOTHER VISIT'));
  assert.ok(!st.calls.some((c) => c.url.includes('visitXa1')));
  assert.equal(out.uploads.find((u) => u.p)?.p[0][2], css);
  assert.equal(out.meta.missing_stylesheets, undefined);
  assert.ok(st.calls.every((c) => c.url.startsWith(`${URL_}/storage/v1/`) && c.auth === `Bearer ${KEY}`));
});

await ok('a pack plays with the uploads that came after it; a missing stylesheet is said', async () => {
  const pack = gzipSync(Buffer.from(JSON.stringify([{ name: 'a-1/000001.json.gz', upload: { e: [[0, 0, 1, 'packed']], p: [[0, 7, `\u0001cvl-css:${'0'.repeat(64)}`]] } }])));
  const st = storage({ [`rec/${WS}/${S}/pack.json.gz`]: pack, [`rec/${WS}/${S}/a-1/000002.json.gz`]: gz({ e: [[0, 0, 2, 'after']] }) });
  const out = await createRec(reader([{}]), { url: URL_, key: KEY, fetchImpl: st.fetchImpl }).recording(WS, S);
  assert.deepEqual(out.uploads.map((u) => u.e[0][3]), ['packed', 'after']);
  assert.equal(out.meta.packed, true);
  assert.equal(out.meta.missing_stylesheets, 1);
});

await ok('the asset route answers only its own tokens, reads a stored sheet before fetching, and keeps nothing', async () => {
  const css = 'a{background:url(/img/a.png)}', hash = createHash('sha256').update(css).digest('hex');
  const target = 'https://shop.example/s.css', pointer = `assets/${WS}/url/${createHash('sha256').update(target).digest('hex')}.json`;
  const st = storage({ [`rec/${WS}/${S}/a-1/000001.json.gz`]: gz({ e: [] }), [pointer]: Buffer.from(JSON.stringify({ hash })), [`assets/${WS}/css/${hash}.css`]: Buffer.from(css) });
  const fetched = [];
  const getAsset = async (u) => { fetched.push(u); return u.endsWith('.png') ? { kind: 'image', type: 'image/png', body: new Uint8Array([1, 2]), finalUrl: u } : null; };
  const rec = createRec(reader([{}]), { url: URL_, key: KEY, fetchImpl: st.fetchImpl, getAsset });
  const { assetToken } = await rec.recording(WS, S);
  const q = (o) => new URLSearchParams(o);
  assert.equal((await rec.asset(q({ ws: WS, t: 'forged', u: target }))).status, 403);
  assert.equal((await rec.asset(q({ ws: 'x', t: assetToken, u: target }))).status, 400);
  assert.equal((await rec.asset(q({ ws: WS, t: assetToken, u: '' }))).status, 400);
  const other = createRec(reader([{}]), { url: URL_, key: KEY, fetchImpl: st.fetchImpl, getAsset });
  assert.equal((await other.asset(q({ ws: WS, t: assetToken, u: target }))).status, 403); // another workbench's token
  const sheet = await rec.asset(q({ ws: WS, t: assetToken, u: target }));
  assert.equal(sheet.status, 200);
  assert.match(sheet.body, /url\("?\/api\/replay\/asset\?ws=[^"]*u=https%3A%2F%2Fshop\.example%2Fimg%2Fa\.png/);
  assert.equal(fetched.length, 0); // the stored copy, not the site
  const img = await rec.asset(q({ ws: WS, t: assetToken, u: 'https://shop.example/img/a.png' }));
  assert.equal(img.status, 200);
  assert.equal(img.headers['x-content-type-options'], 'nosniff');
  assert.equal(img.headers['cache-control'], 'no-store');
  assert.equal((await rec.asset(q({ ws: WS, t: assetToken, u: 'https://shop.example/nothing.js' }))).status, 404);
  assert.ok(st.calls.every((c) => c.method === 'GET' || (c.method === 'POST' && c.url.endsWith('/object/list-v2/replays'))), 'nothing but reads and listings');
});

await ok('a storage refusal is an error, not a missing file; a screen-only site plays only from its own screen', async () => {
  const st = storage({ [`rec/${WS}/${S}/a-1/000001.json.gz`]: gz({ e: [] }) });
  const refusing = async (url, init) => (new URL(url).pathname.includes('/object/replays/') ? new Response('{"statusCode":"403","error":"Unauthorized"}', { status: 400 }) : st.fetchImpl(url, init));
  await assert.rejects(createRec(reader([{}]), { url: URL_, key: KEY, fetchImpl: refusing }).recording(WS, S), /storage answered 400/);
  const serve = readFileSync(new URL('./serve.mjs', import.meta.url), 'utf8');
  const route = serve.slice(serve.indexOf("if (path === '/api/rec' && get)"), serve.indexOf('rec.recording('));
  assert.match(route, /ownScreenOnly\(s, parse\(question\)\)\) throw oops\(403/);
});

await ok('the player is the product\'s, unchanged (packages/tracker build of rec-player.ts, apps/web/public)', () => {
  const sha = (f) => createHash('sha256').update(readFileSync(new URL(f, import.meta.url))).digest('hex').slice(0, 16);
  assert.equal(sha('./rec-player.js'), '38ac776e20d9b744'); // product master ec31ef6d2 (CVL-1092, #2781); copy again when the product's player changes
  const html = readFileSync(new URL('./rec-player.html', import.meta.url), 'utf8');
  assert.match(html, /<iframe id="stage" sandbox="allow-same-origin"/);
  assert.match(html, /connect-src 'none'/);
  assert.ok(!/allow-scripts/.test(html.match(/<iframe[^>]*>/)[0]));
  assert.match(readFileSync(new URL('./THIRD-PARTY-NOTICES.md', import.meta.url), 'utf8'), /clarity/i);
});

await ok('recording links open here only with a storage key; the map asks for its page and kind', () => {
  assert.equal(ownPlayerLink(WS, S), `/play.html?ws=${WS}&session=${S}`);
  assert.match(playerLink(WS, S), /^https:\/\/convertlyft\.example\/app\/#\/replays\?session=visit_a1&ws=/);
  assert.equal(pagesUrl('map', { path: '/a', device: 'mobile', question: 'q', kind: 'rage' }), '/api/pages/map?question=q&path=%2Fa&kind=rage&device=mobile');
  const serve = readFileSync(new URL('./serve.mjs', import.meta.url), 'utf8');
  assert.match(serve, /createHeat\(db, live\.window, live\.windowFor, \{ ownPlayer: rec\.available \}\)/);
  assert.match(serve, /'x-frame-options': 'SAMEORIGIN'/);
});

console.log(`\n${passed} checks passed.`);
