// THE FREE SCAN'S FIX TEXT, FROM THE DASHBOARD'S ONE CATALOGUE (CVL-601; epic CVL-599 S1, owner grill Q3/Q11).
//
//   node scripts/sync-scan-fixes.mjs           write Home Page/site/data/scan-fixes.json
//   node scripts/sync-scan-fixes.mjs --check   change nothing; exit 1 when the file is not what the catalogue says
//
// The free result shows each to-do's fix, and the MCP readout carries it. Both read this ONE generated file, built from
// what the SEO room itself shows for an id: copy-table.js copyFor(id) (the registry's words, under the crawler's ids and
// the room's own spellings, so `missing-alt-attribute` gets `images-missing-alt`'s fix), over every id the crawler can
// send (crawler-issues.json) and every registry id (audit-map.js ISSUE_REGISTRY). Only two fields leave it: the title
// and the fix (howToFix). An id with no fix is not in the file, so it shows no fix line: never invented text. A fix that
// names a crawler other than ours (CRAWLER_NAMES) fails --check: the free page and the MCP publish it.
// A DEV-TIME sync like sync-site-chrome.mjs; apps/web/tests/scan-fixes-sync.test.ts fails when the file drifts.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const repo = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
export const SCAN_FIXES_FILE = path.join(repo, 'Home Page', 'site', 'data', 'scan-fixes.json');
const SEO_DIR = path.join(repo, 'apps', 'web', 'src', 'dashboard', 'seo');
/** Our crawler's name (/bot): ConvertlyftBot/1.0. A fix that names another audit crawler as the one to allowlist is
 *  wrong on our page (the room's fix once said "OpenSEO-Audit"). AI crawlers a fix may rightly name (GPTBot, ClaudeBot)
 *  are not audit crawlers and pass. */
export const CRAWLER_NAMES = /OpenSEO|\b[\w]+-Audit\b/;
/** The room's fix may end "Then re-run the audit." (a signed-in crawl reads the site again); a free scan of the same
 *  site answers with its stored result for 24 hours, so the free page and the MCP say that instead (CVL-601 review).
 *  @type {Array<[RegExp, string]>} */
export const FREE_SCAN_ENDINGS = [[/ Then re-run the audit\.$/, ' Then audit it again: a free scan of the same site shows its stored result for 24 hours.']];
/** No fix the free page shows may tell a reader to scan again for a fresh answer: within 24 h it is the stored one. */
export const RESCAN_WORDS = /\bre-?crawl|\bre-?run\b|\bre-?scan/i;

/** The room's modules, loaded as the room bundles them (their imports have no extensions, so plain node cannot). */
async function room() {
  // Double quotes: scripts/tests/scripts-imports.test.ts reads single-quoted `from '…'` as this file's own imports.
  // CVL-695 (Q51): the free scan names our crawler, as our app does (crawler-name-ours.js sets it; a report never does).
  const entry = 'import "./crawler-name-ours"; export { ISSUE_REGISTRY } from "./audit-map"; export { copyFor } from "./copy-table";';
  const out = await build({ stdin: { contents: entry, resolveDir: SEO_DIR, loader: 'js' }, bundle: true, format: 'esm', platform: 'neutral', write: false, logLevel: 'silent' });
  return import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`);
}

/** { [issueId]: { title, fix } }, ids sorted, as the file's text (2-space JSON and a final newline). */
export async function scanFixesText() {
  const { ISSUE_REGISTRY, copyFor } = await room();
  const crawlerIds = JSON.parse(readFileSync(path.join(SEO_DIR, 'crawler-issues.json'), 'utf8')).ids;
  const fixes = {};
  for (const id of [...new Set([...crawlerIds, ...Object.keys(ISSUE_REGISTRY)])].sort()) {
    const d = copyFor(id) ?? ISSUE_REGISTRY[id];
    if (typeof d?.title === 'string' && d.title.trim() && typeof d?.howToFix === 'string' && d.howToFix.trim()) {
      fixes[id] = { title: d.title, fix: FREE_SCAN_ENDINGS.reduce((f, [from, to]) => f.replace(from, to), d.howToFix) };
    }
  }
  const wrong = Object.entries(fixes).filter(([, f]) => CRAWLER_NAMES.test(f.fix)).map(([id]) => id);
  if (wrong.length) throw new Error(`a fix names a crawler that is not ours (ConvertlyftBot): ${wrong.join(', ')}`);
  const rescan = Object.entries(fixes).filter(([, f]) => RESCAN_WORDS.test(f.fix)).map(([id]) => id);
  if (rescan.length) throw new Error(`a fix tells a free scan to run again (it reads the stored result for 24 h): ${rescan.join(', ')}`);
  return `${JSON.stringify(fixes, null, 2)}\n`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const want = await scanFixesText();
  let have = null;
  try { have = readFileSync(SCAN_FIXES_FILE, 'utf8'); } catch { /* not written yet */ }
  if (process.argv.includes('--check')) {
    if (have !== want) {
      console.error('scan-fixes.json is not what the catalogue says: run node scripts/sync-scan-fixes.mjs');
      process.exit(1);
    }
    console.log('scan-fixes.json matches the catalogue');
  } else {
    mkdirSync(path.dirname(SCAN_FIXES_FILE), { recursive: true });
    writeFileSync(SCAN_FIXES_FILE, want);
    console.log(`wrote ${path.relative(repo, SCAN_FIXES_FILE)} (${Object.keys(JSON.parse(want)).length} fixes)`);
  }
}
