// CVL-994 A2: a screen a client can see (rendering review 30 Nov, findings 3, 4, 5, 7, 8, 9).
//   Always: readable values, no ticket numbers in the copy, a banner and title that say live when live, and page paths
//   with token-like parts (cs_live_…, ids, long hashes, such query values) masked: everywhere on the screen, and in the
//   Pages lists for the terminal and MCP too (grouped). Other terminal answers keep the stored value (an operator's tool).
//   Client mode (a switch in the bar, kept in this browser): the SEO room and its vendor balance, the terminal, the
//   Draft badges, the database column names and the "not on live data yet" line are hidden.
// Run: node check-client.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { valueLabel } from './format.js';
import { DEAD_CAVEAT, foldPaths, maskPath } from './heat.js';
import { maskPath as screenMask } from './format.js';

let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log(`  ok  ${name}`); };
const read = (f) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');

ok('values read as words, on screen only (a filter keeps the stored value)', () => {
  for (const [dim, v, want] of [['first_channel', 'organic_search', 'Organic search'], ['first_channel', 'paid_social', 'Paid social'],
    ['first_channel', 'ai', 'AI assistants'], ['last_channel', 'organic_search', 'Organic search'], ['first_channel', '(none)', 'Unknown'],
    ['first_campaign', 'black_friday', 'black_friday'], ['first_landing', '/order/cs_live_a1B2c3D4e5F6', '/order/*'],
    ['first_source', '(none)', 'None'], ['first_campaign', '(none)', 'None'], ['first_referrer', '(none)', 'None'],
    ['first_channel', 'Paid search', 'Paid search'], ['first_source', 'google', 'google'], ['first_landing', '/pricing', '/pricing'],
    ['city', 'New York', 'New York'], ['site', 'fernhill-bikes.example', 'fernhill-bikes.example'], ['first_campaign', 'autumn-sale', 'autumn-sale']]) {
    assert.equal(valueLabel(v, dim), want, `${dim} ${v}`);
  }
});

ok('token-like parts of a page path are masked; ordinary paths are kept', () => {
  for (const [p, want] of [['/key/cs_live_a1B2c3D4e5F6g7H8i9J0', '/key/*'], ['/order/cs_test_x9Y8z7W6v5U4t3S2', '/order/*'],
    ['/p/9183771d-20e6-4e35-831a-11e83b45e06e/edit', '/p/*/edit'], ['/s/a8f5f167f44f4964e6c998dee827110c', '/s/*'],
    ['/blogs/journal/gravel-tyre-guide', '/blogs/journal/gravel-tyre-guide'], ['/products/house-espresso', '/products/house-espresso'],
    ['/', '/'], ['/pages/internationalisationguide', '/pages/internationalisationguide'], ['/order/pi_test_ab12cd', '/order/*'],
    ['/blog/top_10_checkout_tips_2026', '/blog/top_10_checkout_tips_2026'], ['/checkout?session_id=cs_live_a1B2c3D4e5F6&step=2', '/checkout?session_id=*&step=2'],
    ['/search?q=100%', '/search?q=100%'], ['/s?q=%E0%A4%A', '/s?q=%E0%A4%A'], ['/collections/2026-autumn-sale', '/collections/2026-autumn-sale'], ['/pages/size-guide?ref=x', '/pages/size-guide?ref=x']]) {
    assert.equal(maskPath(p), want, p);
  }
  assert.equal(maskPath, screenMask, 'one rule for the server and the screen');
});

ok('masked paths are grouped: their counts add up, busiest first, marked as a group', () => {
  const rows = foldPaths([{ path: '/order/cs_live_aaaaaaaaaaaaaaaa1', rage: 2, dead: 1 }, { path: '/', rage: 1, dead: 1 },
    { path: '/order/cs_live_bbbbbbbbbbbbbbbb2', rage: 3, dead: 0 }], ['rage', 'dead'], (r) => r.rage + r.dead);
  assert.deepEqual(rows, [{ path: '/order/*', rage: 5, dead: 1, grouped: 2 }, { path: '/', rage: 1, dead: 1 }]);
});

ok('the page list and the rage-and-dead list are read masked and grouped (heat.js)', () => {
  const heat = read('heat.js');
  assert.match(heat, /pages: foldPaths\(r\.rows\[0\]\.pages, \['clicks'\]/, 'the page list');
  assert.match(heat, /pages: foldPaths\(r\.rows\[0\]\.pages, \['rage', 'dead'\]/, 'rage and dead clicks per page');
});

ok('the screen masks paths everywhere it shows one, and labels values where it shows them', () => {
  assert.match(read('users.js'), /h\('span', \{ class: 'story-path' \}, F\.maskPath\(ev\.path\)\)/, 'a user\'s story');
  assert.match(read('users.js'), /landed on \$\{F\.maskPath\(r\.landing\)\}/, 'the users list');
  assert.match(read('users.js'), /v\.startsWith\('\/'\) \? F\.maskPath\(v\)/, 'a user\'s facts (first landing page)');
  assert.match(read('users.js'), /F\.valueLabel\(f\.value, f\.dim\)/, 'the users sheet\'s cut tags');
  assert.match(read('bar.js'), /h\('span', \{ class: 'chip-val' \}, c\.values\.map\(\(v\) => F\.valueLabel\(v, c\.dim\)\)/, 'filter chips');
  assert.match(read('pages-view.js'), /\(list\?\.pages \?\? \[\]\)\.filter\(\(p\) => !p\.grouped\)/, 'the page picker lists real pages only');
});

ok('client view never shows a terminal (B6: nor the Edits pane): an open one closes, and a reload does not bring it back', () => {
  assert.match(read('side.js'), /if \(\(next === 'term' \|\| next === 'edits'\) && document\.documentElement\.dataset\.client\) next = 'notes';/);
  assert.match(read('side.js'), /export const leaveTerm = \(\) => \{ if \(tab === 'term' \|\| tab === 'edits'\) show\('notes'\); \};/);
  assert.match(read('index.html'), /<button class="btn internal" type="button" data-side="edits"/, 'the Edits button is internal');
  assert.match(read('app.js'), /if \(on\) leaveTerm\(\);/);
  const app = read('app.js');
  assert.ok(app.indexOf("clientView(Boolean(localStorage.getItem('wb-client')))") < app.indexOf('initSide('), 'client view is set before the side pane restores its last tab');
});

ok('no ticket number in copy that reaches the screen', () => {
  assert.doesNotMatch(DEAD_CAVEAT, /CVL-\d/);
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1').replace(/<!--[\s\S]*?-->/g, '');
  for (const f of ['index.html', 'app.js', 'bar.js', 'fields.js', 'results.js', 'users.js', 'pages-view.js', 'notebook.js', 'side.js', 'ask-view.js', 'menu.js', 'heat.js']) {
    const hits = strip(read(f)).match(/CVL-\d+/g);
    assert.equal(hits, null, `${f}: ${hits}`);
  }
});

ok('the title and banner do not say sample on live', () => {
  const html = read('index.html');
  assert.match(html, /<title>Workbench<\/title>/, 'the static title names no data source');
  assert.doesNotMatch(html, /Sample data is invented/, 'the banner line is written for the data on screen');
  assert.match(html, /id="note-line"/);
  const app = read('app.js');
  assert.match(app, /getElementById\('note-line'\)/, 'app.js writes the banner line');
  assert.match(app, /Live data for /, 'live names its site');
  assert.match(app, /Sample data, invented/, 'sample says so');
});

ok('client mode hides what is not for a client, from one switch', () => {
  const html = read('index.html'), css = read('workbench.css');
  assert.match(css, /\[data-client\] \.internal\s*\{\s*display:\s*none\s*!important;?\s*\}/, 'one CSS rule hides every internal part');
  assert.match(html, /<button[^>]*data-view="seo"[^>]*class="[^"]*internal|<button[^>]*class="[^"]*internal[^"]*"[^>]*data-view="seo"/, 'the SEO room button');
  assert.match(html, /id="link-btn"[^>]*class="[^"]*internal|class="[^"]*internal[^"]*"[^>]*id="link-btn"/, 'the terminal link');
  assert.equal((html.match(/data-side="term"[^>]*class="[^"]*internal|class="[^"]*internal[^"]*"[^>]*data-side="term"/g) ?? []).length, 2, 'both Terminal buttons');
  assert.match(html, /id="client-btn"/, 'the switch is in the bar');
  assert.match(read('dom.js'), /class: 'flag-draft internal'/, 'Draft badges');
  assert.match(read('fields.js'), /class: 'field-where internal'/, 'where a value comes from');
  assert.match(read('fields.js'), /class: 'field-src num internal'/, 'database column names');
  assert.match(read('results.js'), /gaps \? h\('span', \{ class: 'internal' \}, gaps\)/, 'the "not on live data yet" line');
  const app = read('app.js');
  assert.match(app, /localStorage\.getItem\('wb-client'\)/, 'kept in this browser');
  assert.match(app, /document\.documentElement\.dataset\.client/, 'set on the page root');
  assert.match(read('seo-view.js'), /dataset\.client/, 'the SEO room does not open in client mode');
});

console.log(`check-client: ${passed} checks passed`);
