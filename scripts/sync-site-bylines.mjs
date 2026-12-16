// THE BYLINE AND DATES ON GUIDES AND COMPARISON PAGES (CVL-890 D7; owner, 12 Nov 2026).
//
//   node scripts/sync-site-bylines.mjs           write each page's byline and Article node, and the store
//   node scripts/sync-site-bylines.mjs --check   change nothing; exit 1 and name each page that differs
//
// Every page whose body says data-segment "guides" or "comparison" (the blog keeps its own byline) carries
// "By the Convertlyft Team", the day it was published and the day it last changed, and one Article node with the
// same dates, written by the one Organization node. scripts/site-bylines.json holds, per page, the two days and a
// hash of the page's <main>. A page whose <main> has changed since gets today (UTC) as its "Updated" day; a new page
// gets today as both. This never writes any day but today: the first days in the store were read from git history
// (the day each file landed on master). apps/web/tests/site-byline-cvl890.test.ts fails when a page and the store
// disagree, so a page cannot change and keep an old "Updated" day.
//
// Two changes that both touch scripts/site-bylines.json: merge master, then run this again. Never merge a hash or a
// day by hand.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(repo, 'Home Page', 'site');
export const BYLINE_STORE = path.join(repo, 'scripts', 'site-bylines.json');

const BYLINE = /<p class="byline">[^\n]*<\/p>\n/;
const ARTICLE = /<script type="application\/ld\+json">\n\{\n  "@context": "https:\/\/schema\.org",\n  "@type": "Article",[\s\S]*?<\/script>\n/;
const ORG = { '@id': 'https://convertlyft.example/#org' };

const walk = (dir) =>
  readdirSync(path.join(SITE, dir), { withFileTypes: true }).flatMap((e) => {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) return e.name === 'assets' ? [] : walk(rel);
    return e.name.endsWith('.html') ? [rel] : [];
  });

/** The pages that carry the byline, by path under the site folder, sorted. */
export const bylinePages = () =>
  walk('')
    .filter((f) => f !== 'blog.html' && !f.startsWith('blog/') && /<body[^>]*data-segment="(guides|comparison)"/.test(readFileSync(path.join(SITE, f), 'utf8')))
    .sort();

/** A hash of the page's <main>, the byline left out: what "the page changed" means here. */
// CVL-958: the sign-up bar's data-after only says when the bar shows; it is not the page's content, so it never moves "Updated".
export const mainHash = (html) =>
  createHash('sha256').update((/<main\b[\s\S]*?<\/main>/.exec(html)?.[0] ?? '').replace(BYLINE, '').replace(/ data-after="[^"]*"/, '')).digest('hex').slice(0, 16);

/** Today as a UTC day, never the machine's local date. */
export const utcDay = (now = new Date()) => now.toISOString().slice(0, 10);

/** A page's two days: a new page gets today as both; a page whose <main> changed gets today as its "Updated" day. */
export const daysFor = (was, main, today) =>
  !was ? { published: today, modified: today } : { published: was.published, modified: was.main && was.main !== main ? today : was.modified };

export const BYLINE_FIX = 'run node scripts/sync-site-bylines.mjs (after a merge that touched scripts/site-bylines.json: merge master first, then run it; never merge a hash or a day by hand)';

const long = (day) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const plain = (s) => s.replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The page with its byline and Article node written from the two days. */
export function withByline(html, { published, modified }, file = 'the page') {
  const bare = html.replace(ARTICLE, '').replace(BYLINE, '');
  const one = (re, what) => {
    const m = re.exec(bare);
    if (!m) throw new Error(`${file}: no ${what}`);
    return plain(m[1]);
  };
  const updated = modified === published ? '' : ` · Updated <time datetime="${modified}">${long(modified)}</time>`;
  const byline = `<p class="byline">By the <a class="tlink" href="/about">Convertlyft Team</a> · Published <time datetime="${published}">${long(published)}</time>${updated}</p>\n`;
  const url = one(/<link rel="canonical" href="([^"]+)">/, 'canonical link');
  const node = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    '@id': `${url}#article`,
    headline: one(/<h1[^>]*>([\s\S]*?)<\/h1>/, 'h1').replace(/<[^>]+>/g, '').trim(),
    description: one(/<meta name="description" content="([^"]+)">/, 'meta description'),
    url,
    mainEntityOfPage: url,
    image: one(/<meta property="og:image" content="([^"]+)">/, 'og:image'),
    datePublished: published,
    dateModified: modified,
    inLanguage: 'en-US',
    author: ORG,
    publisher: ORG,
    isPartOf: { '@id': 'https://convertlyft.example/#website' },
  };
  const block = `<script type="application/ld+json">\n${JSON.stringify(node, null, 2)}\n</script>\n`;
  const lede = /<h1[^>]*>[\s\S]*?<\/h1>\n<p class="lede">[\s\S]*?<\/p>\n/;
  const first = /<script type="application\/ld\+json">[\s\S]*?<\/script>\n/;
  if (!lede.test(bare)) throw new Error(`${file}: no <p class="lede"> right after the h1 to put the byline under`);
  if (!first.test(bare)) throw new Error(`${file}: no JSON-LD block to put the Article node after`);
  return bare.replace(lede, (m) => m + byline).replace(first, (m) => m + block);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const check = process.argv.includes('--check');
  const today = utcDay();
  const store = JSON.parse(readFileSync(BYLINE_STORE, 'utf8'));
  const next = {};
  const drift = [];
  for (const f of bylinePages()) {
    const file = path.join(SITE, f);
    const html = readFileSync(file, 'utf8');
    const main = mainHash(html);
    const was = store[f];
    const days = daysFor(was, main, today);
    next[f] = { ...days, main };
    const out = withByline(html, days, f);
    if (out !== html || JSON.stringify(next[f]) !== JSON.stringify(was)) drift.push(f);
    if (!check && out !== html) writeFileSync(file, out);
  }
  const text = `${JSON.stringify(next, null, 2)}\n`;
  if (!check && text !== readFileSync(BYLINE_STORE, 'utf8')) writeFileSync(BYLINE_STORE, text);
  if (check && drift.length) {
    console.error(`these pages and scripts/site-bylines.json disagree — ${BYLINE_FIX}:\n${drift.join('\n')}`);
    process.exit(1);
  }
  console.log(check ? 'every byline matches its page' : `${drift.length} page(s) written`);
}
