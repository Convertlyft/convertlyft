// THE FREE SCAN'S PAGE COUNT, IN EVERY SENTENCE THAT SAYS IT (CVL-605; epic CVL-599 S5).
//
//   node scripts/sync-free-scan-pages.mjs           write each count phrase from FREE_SCAN_PAGES
//   node scripts/sync-free-scan-pages.mjs --check   change nothing; exit 1 and name each phrase that differs
//
// packages/db/src/free-scan.ts FREE_SCAN_PAGES is the one number (CVL-568). Code reads it; the static site (its pages
// and scripts), the OG headlines and the glossary cannot import it, so this writes their sentences from it: "up to N pages", "up to N of
// your pages", "more than N pages", "open N pages at most", "for the N pages we reached", and seo-audit.html's "Up to
// N-1 more pages from your sitemap (N in all)". A DEV-TIME sync like sync-site-chrome.mjs; the number is read from
// free-scan.ts's own text (raw node cannot import TypeScript here), and
// apps/web/tests/free-scan-pages.test.ts fails when any sentence differs from it.
//
// Not written here: skills/ is pinned from the Convertlyft/skills packs (sync-skills.mjs), and the skill files built
// from it are generated; the test checks their number too, so a change of the constant is not done until those say it.
// A count phrase never sits in an executable inline script (its CSP hash would change with it): the test holds that.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const FREE_SCAN_SOURCE = path.join(repo, 'packages', 'db', 'src', 'free-scan.ts');

/** FREE_SCAN_PAGES, read from free-scan.ts's text. */
export function freeScanPages() {
  const m = /export const FREE_SCAN_PAGES = (\d+);/.exec(readFileSync(FREE_SCAN_SOURCE, 'utf8'));
  if (!m) throw new Error('packages/db/src/free-scan.ts no longer says `export const FREE_SCAN_PAGES = <n>;`');
  return Number(m[1]);
}

/** CVL-872: one crawl's cap, CRAWL_MAX_PAGES read from seo-crawl-config.mjs's text. A phrase carrying it is the
 *  account's crawl ("crawl up to 5,000 pages", written with its comma, which no phrase below matches), not the free
 *  scan's, and is left as it is. ponytail: told apart by the number alone, so the two numbers must differ (25 and 5000). */
export function crawlCap() {
  const m = /export const CRAWL_MAX_PAGES = (\d+);/.exec(readFileSync(path.join(repo, 'apps', 'web', 'seo-crawl-config.mjs'), 'utf8'));
  if (!m) throw new Error('apps/web/seo-crawl-config.mjs no longer says `export const CRAWL_MAX_PAGES = <n>;`');
  return Number(m[1]);
}

/** Every way a sentence says the count. `n` is FREE_SCAN_PAGES; `fix` gives the numbers the phrase must carry. */
export const PHRASES = [
  { re: /\b([Uu]p\s+to\s+|more\s+than\s+)(\d+)(\s+(?:of\s+(?:your|its)\s+)?pages\b)/g, fix: (n) => [n] },
  { re: /\b(open\s+)(\d+)(\s+pages\s+at\s+most)\b/g, fix: (n) => [n] },
  { re: /\b(for\s+the\s+)(\d+)(\s+pages\s+we\s+reached)\b/g, fix: (n) => [n] },
  { re: /\b(Up\s+to\s+)(\d+)(\s+more\s+pages\s+from\s+your\s+sitemap\s+\()(\d+)(\s+in\s+all\))/g, fix: (n) => [n - 1, n] },
  // CVL-890 S10: the count in /seo-audit's title. Held to the title's own words: any other "N-page crawl" is a crawl of
  // some other size (a 40-page crawl in the sample report, a 5,000-page crawl), not the free scan's count.
  { re: /(:\s+)(\d+)(-Page\s+Crawl,\s+No\s+Signup\b)/g, fix: (n) => [n] },
];

/** The text with every count phrase saying `n`, and each phrase that differed. */
export function syncText(text, n) {
  const changes = [];
  const cap = crawlCap();
  let out = text;
  for (const { re, fix } of PHRASES) {
    out = out.replace(re, (whole, ...groups) => {
      const want = fix(n);
      const parts = groups.slice(0, -2); // the match's groups, without offset and whole string
      if (parts.some((g, i) => i % 2 === 1 && Number(g) === cap)) return whole; // the crawl's cap (CVL-872), not the scan's
      let w = 0;
      const next = parts.map((g, i) => (i % 2 === 1 && /^\d+$/.test(g) ? String(want[w++]) : g)).join('');
      if (next !== whole) changes.push({ from: whole, to: next });
      return next;
    });
  }
  return { text: out, changes };
}

const walk = (dir) => (existsSync(dir) ? readdirSync(dir).flatMap((name) => {
  const full = path.join(dir, name);
  return statSync(full).isDirectory() ? walk(full) : [full];
}) : []);

/** The files this writes: the static site's pages and scripts (not the generated skills), the OG headlines, the
 *  glossary. */
export function syncedFiles() {
  const site = path.join(repo, 'Home Page', 'site');
  const skip = path.join(site, '.well-known');
  return [
    ...walk(site).filter((f) => /\.(html|js)$/.test(f) && !f.startsWith(skip)),
    path.join(site, 'assets', 'og', 'headlines.json'),
    path.join(repo, 'docs', 'GLOSSARY.md'),
  ].sort();
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const n = freeScanPages();
  const check = process.argv.includes('--check');
  const drift = [];
  for (const file of syncedFiles()) {
    const before = readFileSync(file, 'utf8');
    const { text, changes } = syncText(before, n);
    for (const c of changes) drift.push(`${path.relative(repo, file)}: "${c.from}" → "${c.to}"`);
    if (!check && text !== before) writeFileSync(file, text);
  }
  if (check && drift.length) {
    console.error(`the free scan reads ${n} pages (packages/db/src/free-scan.ts); these say otherwise — run node scripts/sync-free-scan-pages.mjs:\n${drift.join('\n')}`);
    process.exit(1);
  }
  console.log(check ? `every count phrase says ${n}` : `${drift.length} phrase(s) now say ${n}`);
}
