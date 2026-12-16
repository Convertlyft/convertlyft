// CVL-994 A3: one date range across the Pages tabs (rendering review 30 Nov, finding 6).
//   The Pages view has the header's range control, every tab opens with one sentence of the same dates in the header's
//   words, says when its days are UTC while the header counts the site's own days, and says plainly when it reads fewer
//   days (scroll) or when the page's clicks start inside the range.
// Run: node check-pages-range.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pagesDates, pagesSince } from './window-state.js';

let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log(`  ok  ${name}`); };
const T = (d) => Date.parse(`${d}T00:00:00Z`);

ok('the dates sentence uses the header range words and dates, in whole UTC days', () => {
  assert.equal(pagesDates({ range: '7d', from: T('2026-11-23'), to: T('2026-11-30') }, null), 'Last 7 days: 23 Nov to 29 Nov, whole UTC days.');
  assert.equal(pagesDates({ range: '1d', from: T('2026-11-29'), to: T('2026-11-30') }, null), 'Yesterday: 29 Nov, a whole UTC day.');
});

ok('a site counting its own days is named, with its dates when they differ', () => {
  const zoned = { from: T('2026-11-24') - 11 * 3600e3, to: T('2026-12-01') - 11 * 3600e3, zone: 'Australia/Sydney' };
  assert.equal(pagesDates({ range: '7d', from: T('2026-11-23'), to: T('2026-11-30') }, zoned),
    'Last 7 days: 23 Nov to 29 Nov, whole UTC days. The Users answer counts the site\'s own days (Australia/Sydney): 24 Nov to 30 Nov.');
  const same = { from: T('2026-11-23') - 11 * 3600e3, to: T('2026-11-30') - 11 * 3600e3, zone: 'Australia/Sydney' };
  assert.equal(pagesDates({ range: '7d', from: T('2026-11-23'), to: T('2026-11-30') }, same),
    'Last 7 days: 23 Nov to 29 Nov, whole UTC days. The Users answer counts the site\'s own days (Australia/Sydney).');
  assert.equal(pagesDates({ range: '7d', from: T('2026-11-23'), to: T('2026-11-30') }, { from: T('2026-11-23'), to: T('2026-11-30'), zone: null }),
    'Last 7 days: 23 Nov to 29 Nov, whole UTC days.');
});

ok('fixed days say so', () => {
  assert.equal(pagesDates({ range: '7d', to_day: '2026-11-10', from: T('2026-11-04'), to: T('2026-11-11') }, null), '7 days to 2026-11-10: 4 Nov to 10 Nov, whole UTC days.');
});

ok('clicks that start inside the range are named; ones from before it are not', () => {
  assert.equal(pagesSince('2026-11-26', T('2026-11-23')), 'This page\'s clicks are stored from 26 Nov, so the days before have none.');
  assert.equal(pagesSince('2026-10-26', T('2026-11-23')), '');
  assert.equal(pagesSince(null, T('2026-11-23')), 'This page has no stored clicks.');
  assert.equal(pagesSince('2026-11-23', T('2026-11-23')), '', 'clicks that start on the first day: nothing to say');
});

ok('the Pages view has the range control and uses one sentence on every tab', () => {
  const v = readFileSync(new URL('./pages-view.js', import.meta.url), 'utf8');
  assert.match(v, /RANGES\.map/, 'the header\'s ranges');
  assert.match(v, /setRange\(e\.target\.value\)/, 'a pick moves the shared question');
  assert.equal((v.match(/pagesDates\(/g) ?? []).length, 1, 'one place writes the dates');
  assert.doesNotMatch(v, /Click counts start/, 'the old start-date line is gone');
  assert.match(readFileSync(new URL('./app.js', import.meta.url), 'utf8'), /initPages\(.*act\.range/, 'app.js hands the range move to the view');
});

ok('the sentence follows the question on screen, and each tab says what it reads', () => {
  const v = readFileSync(new URL('./pages-view.js', import.meta.url), 'utf8'), app = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  assert.match(v, /pagesDates\(\{ range: s\.range, to_day: s\.to, from: list\.from, to: list\.to \}, s\.header\)/, 'the dates of the page list, not of one tab');
  assert.match(v, /d\.capped \? ` in \$\{day\(d\.from\)\} to \$\{day\(d\.to - 1\)\}\. \$\{d\.note\}` : '\.'/, 'scroll says when it reads fewer days');
  assert.match(v, /disabled: Boolean\(s\.to\)/, 'fixed days are not picked here');
  assert.match(app, /header: model && !model\.needsSite && model\.source === state\.src && model\.view\?\.ws === state\.ws && model\.view\?\.range === state\.range && model\.view\?\.to === state\.to \?/, 'the site days only from the Users answer for these days');
  assert.match(app, /dispatchEvent\(new Event\('wb-answer'\)\)/, 'the Users answer landing is announced');
  assert.match(v, /addEventListener\('wb-answer', \(\) => \{ if \(!box\.hidden && !busy\) draw\(\); \}\)/, 'and Pages redraws with it');
});

console.log(`check-pages-range: ${passed} checks passed`);
