// GRW-31 (Orch, 6 Nov; owner data decisions 1–10 of 6 Nov): /research/platform-seo-benchmark, rendered from its
// snapshot.json and nothing else.
//
// Every word that states the study (its method, what it does not show, what v1 needs, how it was built, removal) and
// every figure is the snapshot's: Research writes the snapshot, this only lays it out. There is no database read when
// the page is served: build-staging.mjs renders the deployed page with this, and the committed page is its output
// (apps/web/tests/site-research-page.test.ts), so the file opens right locally.
//
// v1 (grw30-snapshot/2, GRW-30 v1 cut 7 Nov 2026): the figures live in snapshot.results as STRINGS, written by Research
// from the frozen CSVs (results.mjs on the study box), so every number on the page is one the snapshot holds. A cell
// under 30 sites is "too few sites" (decision 2); Wix and Custom-built get cells only, no platform summary (decision 2).
// The search-visibility block is a provider's estimate and stays its own section, never beside the problem rates.
//
// /bot carries the study's removal line (decision 8), the snapshot's `bot_line`, written into bot.html by the same
// re-render and held to the snapshot by the same test.
//
// Re-render: RESEARCH_WRITE=1 node scripts/research-page.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { freeScanPages } from './sync-free-scan-pages.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SNAPSHOT_FILE = path.join(repo, 'Home Page', 'research', 'platform-seo-benchmark', 'snapshot.json');
export const PAGE_FILE = path.join(repo, 'Home Page', 'site', 'research', 'platform-seo-benchmark.html');
export const BOT_FILE = path.join(repo, 'Home Page', 'site', 'bot.html');
export const PAGE_URL = 'https://convertlyft.example/research/platform-seo-benchmark';
const ORG = 'https://convertlyft.example/#org';
const OG_IMAGE = 'https://convertlyft.example/assets/og/research-platform-seo-benchmark.png';
/** The licences a snapshot may name (decision 3), and the deed each must link. */
const LICENCES = { 'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/' };

/** The page's sections, in order: [snapshot key, heading]. A key holds a list of paragraphs (removal: one). */
export const SECTIONS = [
  ['method', 'How the study works'],
  ['limits', 'What this does not show'],
  ['v1_criteria', 'What v1 needs'],
  ['built_by', 'How we built it'],
  ['removal', 'Removal and robots.txt'],
];
const TEXT = ['title', 'author', 'description', 'version', 'version_label', 'ai_credit', 'date_published', 'licence', 'licence_url', 'removal', 'bot_line', 'cite_as', 'credit_line'];
/** The one number a snapshot carries: sites removed on request (decision 8). Every figure is a string. */
const COUNTS = new Set(['removed_on_request']);

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Throws unless `s` is a v1 snapshot this page can render: every field set, figures as strings, one count. */
export function checkSnapshot(s) {
  if (s?.schema !== 'grw30-snapshot/2') throw new Error(`snapshot schema ${s?.schema}: this page renders grw30-snapshot/2`);
  if (s.status !== 'v1') throw new Error(`snapshot status ${s.status}: this page renders the v1 state`);
  if (!Array.isArray(s.findings) || s.findings.length > 0) throw new Error('findings live in snapshot.results; snapshot.findings stays empty');
  if (!Array.isArray(s.corrections) || s.corrections.length > 0) throw new Error('no corrections yet: a correction needs its dated note on the page (decision 10)');
  for (const k of TEXT) if (typeof s[k] !== 'string' || !s[k].trim()) throw new Error(`snapshot.${k}: a string`);
  if (LICENCES[s.licence] !== s.licence_url) throw new Error(`snapshot.licence ${s.licence} (${s.licence_url}): not one of ${Object.keys(LICENCES).join(', ')}`);
  for (const [k] of SECTIONS.filter(([key]) => key !== 'removal')) {
    if (!Array.isArray(s[k]) || s[k].length === 0 || s[k].some((p) => typeof p !== 'string' || !p.trim())) throw new Error(`snapshot.${k}: a list of paragraphs`);
  }
  // CVL-851: the BibTeX takes these as they are; a brace, % , & or backslash would break the .bib.
  for (const k of ['author', 'title', 'version', 'licence']) if (/[{}%&\\]/.test(s[k])) throw new Error(`snapshot.${k}: no { } % & or \\ (BibTeX)`);
  const r = s.results;
  for (const k of ['totals', 'set_aside', 'bias', 'outcomes', 'v1_check', 'headline', 'by_platform', 'problems', 'platforms', 'measures', 'dfs', 'definitions']) if (!r?.[k]) throw new Error(`snapshot.results.${k}: missing`);
  if (!Array.isArray(s.files) || s.files.length === 0) throw new Error('snapshot.files: the v1 downloads');
  for (const k of COUNTS) if (!Number.isInteger(s[k]) || s[k] < 0) throw new Error(`snapshot.${k}: a count`);
  const numbers = (v, at) => {
    if (typeof v === 'number') throw new Error(`${at} is a number: figures are strings, as the frozen CSV prints them`);
    if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) numbers(x, `${at}.${k}`);
  };
  numbers(Object.fromEntries(Object.entries(s).filter(([k]) => !COUNTS.has(k))), 'snapshot');
  // A headline never carries a row Research marked tables-only (Orch, 7 Nov).
  const tablesOnly = new Set(r.problems.filter((p) => p.not_headline).map((p) => p.id));
  for (const h of r.headline) if (tablesOnly.has(h.id)) throw new Error(`snapshot.results.headline: ${h.id} is tables-only`);
  return s;
}

/** Article, Dataset and BreadcrumbList, from the snapshot; the Dataset lists each v1 download. */
export function renderLd(s) {
  const licence = s.licence_url;
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Article', '@id': `${PAGE_URL}#article`, headline: s.title, description: s.description, url: PAGE_URL,
        // CVL-890 S7: the page's own social card; modified = published while checkSnapshot allows no correction.
        image: OG_IMAGE, datePublished: s.date_published, dateModified: s.date_published, inLanguage: 'en-US', license: licence,
        author: { '@id': ORG }, publisher: { '@id': ORG }, isPartOf: { '@id': 'https://convertlyft.example/#website' },
        mainEntityOfPage: PAGE_URL, about: { '@id': `${PAGE_URL}#dataset` },
      },
      {
        '@type': 'Dataset', '@id': `${PAGE_URL}#dataset`, name: s.title, description: s.description, url: PAGE_URL,
        version: s.version ?? s.version_label, datePublished: s.date_published, license: licence, isAccessibleForFree: true,
        creator: { '@id': ORG }, publisher: { '@id': ORG }, citation: s.cite_as,
        distribution: s.files.map((f) => ({ '@type': 'DataDownload', name: f.name, description: f.description, encodingFormat: 'text/csv', contentUrl: `${PAGE_URL}/${s.version}/${f.name}` })),
      },
      // CVL-478 row 8b: every indexable site page carries a crumb from Home to its canonical (site-seo-foundation).
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://convertlyft.example/' },
          { '@type': 'ListItem', position: 2, name: s.title, item: PAGE_URL },
        ],
      },
    ],
  };
  return `<!-- research-ld -->\n<script type="application/ld+json">\n${JSON.stringify(ld, null, 2).replace(/</g, '\\u003c')}\n</script>\n<!-- /research-ld -->`;
}


// ---- v1 figures. Every value is the snapshot's string; the markup adds words, never a number.
// CVL-842 (owner 8 Nov, "more crisp"): a share shows as its percentage; its sites and 95% interval ride along for screen
// readers and on hover, once per cell, and in the CSVs. Platform columns name their usable sites once, in the header.
const LIMIT = 'Share of a platform\'s usable sites with the problem on at least one page. Darker means more sites. Each figure\'s sites and 95% interval are on hover and in the downloads.';
/** Severity as a word in a badge: the badge's shape tells the levels apart, never its colour alone. */
const sev = (x) => `<span class="rs-sev rs-sev-${esc(x)}">${esc(x)}</span>`;
const ci = (c) => `${c.k} of ${c.n} sites; 95% interval ${c.lo} to ${c.hi}`;
/** One share as a shaded cell: the shade is the share (one hue, light to dark), the words are the figure. */
const heat = (c) => (c.too_few ? `<td class="rs-few">too few sites (${esc(c.n)})</td>`
  : `<td class="rs-h" style="--v:${esc(c.pct)}" title="${esc(ci(c))}"><b>${esc(c.pct)}%</b><span class="rs-sr">, ${esc(ci(c))}</span></td>`);
const medCell = (c) => (c.too_few ? `<td class="rs-few">too few sites (${esc(c.n)})</td>`
  : `<td title="${esc(`${c.n} sites; 95% interval ${c.lo} to ${c.hi}`)}"><b>${esc(c.median)}</b><span class="rs-sr">, ${esc(`${c.n} sites; 95% interval ${c.lo} to ${c.hi}`)}</span></td>`);
const estCell = (c) => (c.too_few ? `<td class="rs-few">too few sites (${esc(c.with_data)} of ${esc(c.usable)} with data)</td>`
  : `<td title="${esc(`${c.with_data} of ${c.usable} sites with data; 95% interval ${c.lo} to ${c.hi}`)}"><b>${esc(c.median)}</b><span class="rs-sr">, ${esc(`${c.with_data} of ${c.usable} sites with data; 95% interval ${c.lo} to ${c.hi}`)}</span></td>`);

/** A table of figures: a row header, then one cell per platform, already rendered as <td>. */
const grid = (caption, head, rows, { cls = '', label = caption, fig } = {}) => `<div class="rs-scroll" role="region" aria-label="${esc(label)}" tabindex="0">
<table class="rs-table${cls}">
<caption>${fig ? `Figure ${fig}. ` : ''}${esc(caption)}</caption>
<thead><tr>${head.map((h, i) => `<th scope="col"${i ? '' : ' class="rs-first"'}>${h}</th>`).join('')}</tr></thead>
<tbody>
${rows.map((r) => `<tr><th scope="row">${r[0]}</th>${r.slice(1).join('')}</tr>`).join('\n')}
</tbody>
</table>
</div>`;
/** A plain table of words (the sample's counts). */
const table = (caption, head, rows, cls = '', fig) => grid(caption, head.map(esc), rows.map((r) => [r[0], ...r.slice(1).map((c) => `<td>${c}</td>`)]), { cls, fig });
/** CVL-851: under each figure, what to know about it and the frozen CSV it comes from. */
const figNote = (s, file, note) => `<p class="rs-meta rs-fig-note">${note ? `${esc(note)} ` : ''}Data: <a href="/research/platform-seo-benchmark/${esc(s.version)}/${esc(file)}" download>${esc(file)}</a></p>`;
const PROBLEMS_CSV = 'problems-by-platform.csv';

/** The SEO basics: the checks most SEO guides start with, in the order a page is read. Ids are the crawler's. */
export const BASICS = [
  ['Page titles', ['missing-title', 'title-too-long', 'title-too-short', 'title-duplicate']],
  ['Meta descriptions', ['missing-meta-description', 'meta-description-too-long', 'meta-description-too-short', 'duplicate-description']],
  ['Headings', ['missing-h1', 'multiple-h1', 'heading-hierarchy-broken']],
  ['Images', ['missing-alt-attribute']],
  ['Canonicals and indexing', ['missing-canonical', 'blocked-by-directive']],
  ['Links', ['broken-links']],
  ['Social sharing', ['missing-social-meta']],
];
/** The crawler's categories as words, for the full table's groups. */
const CATEGORY = {
  'page-titles': 'Page titles', 'meta-description': 'Meta descriptions', headings: 'Headings', images: 'Images', canonicals: 'Canonicals',
  directives: 'Indexing directives', links: 'Links', 'open-graph': 'Social sharing', 'structured-data': 'Structured data', content: 'Content',
  sitemap: 'Sitemap', hreflang: 'Hreflang', pagination: 'Pagination', url: 'URLs', 'response-codes': 'Response codes', performance: 'Performance',
  mobile: 'Phones (mobile)', javascript: 'JavaScript', security: 'Security headers', accessibility: 'Accessibility', 'ai-access': 'AI crawler access',
  validation: 'HTML validation', 'deprecated-html': 'Deprecated HTML', amp: 'AMP',
};

/** The v1 sections, each a plain section with its id. */
export function renderFigures(s) {
  const r = s.results, t = r.totals, P = r.platforms;
  const usable = Object.fromEntries(r.outcomes.map((o) => [o.platform, o.usable]));
  const cols = (first) => [first, ...P.map((p) => `${esc(p)}<span>${esc(usable[p])} sites</span>`)];
  const byId = Object.fromEntries(r.problems.map((p) => [p.id, p]));
  const name = (p) => `${esc(p.problem)}${p.note ? `<span class="rs-meta">${esc(p.note)}</span>` : ''}`;
  const sec = (id, head, body, cls = '') => `<section class="info-sec rs-sec${cls}" id="${id}">\n<h2>${head}</h2>\n${body}\n</section>`;

  // CVL-851 pattern 2: a results heading says what its figure shows, by What we found's rule (the highest platform's 95%
  // interval sits above the lowest's), in the snapshot's own figures. Words added, never a number; where the rule finds
  // nothing, the plain label stays. ponytail: a tie goes to the platform first in the snapshot's order.
  const num = (x) => Number(String(x).replace(/,/g, ''));
  const lc = (t) => (/^[A-Z][a-z]/.test(t) ? t[0].toLowerCase() + t.slice(1) : t);
  const gap = (hi, lo) => `${esc(hi.pct)}% of usable ${esc(hi.platform)} sites, against ${esc(lo.pct)}% of usable ${esc(lo.platform)} sites`;
  const widest = (rows) => rows.map((p) => {
    const cells = p.cells.map((c, i) => ({ ...c, platform: P[i] })).filter((c) => !c.too_few);
    const hi = cells.reduce((a, b) => (num(b.pct) > num(a.pct) ? b : a)), lo = cells.reduce((a, b) => (num(b.pct) < num(a.pct) ? b : a));
    return { p, hi, lo, d: num(hi.lo) > num(lo.hi) ? num(hi.pct) - num(lo.pct) : -1 };
  }).filter((x) => x.d > 0).sort((a, b) => b.d - a.d)[0];
  // Figure 1's heading claims the widest gap among the warning-level problems, so it is used only while the snapshot's
  // headline[0] is that row (SEO v2 Lead, #2408): a point release with a wider row brings back the plain label.
  const top = widest(r.problems.filter((p) => p.severity === 'warning' && !p.not_headline))?.p.id === r.headline[0]?.id ? r.headline[0] : null;
  const at = (p) => top.cells.find((c) => c.platform === p);
  const basicsGap = widest(BASICS.flatMap(([, ids]) => ids).map((id) => byId[id]).filter((p) => p && p.severity === 'warning' && !p.not_headline));
  const tops = new Set(r.by_platform.map((b) => b.warning_critical[0]?.problem));

  const findings = sec('differ', top ? `Of the warning-level problems, the widest gap between platforms is ${esc(lc(top.problem))}: ${gap(at(top.high), at(top.low))}` : 'Where platforms differ most', [
    `<p>The warning-level problems with the widest gap between platforms: the highest platform's 95% interval sits above the lowest platform's. A figure describes sites built on a platform; it does not say the platform causes it.</p>`,
    grid('Share of usable sites with the problem, per platform', cols('Problem'), r.headline.map((h) => [`${esc(h.problem)} ${sev(h.severity)}`, ...h.cells.map(heat)]), { cls: ' rs-heat', fig: 1 }),
    figNote(s, PROBLEMS_CSV, LIMIT)].join('\n'));

  const basics = sec('basics', basicsGap ? `Of the SEO basics at warning level, ${esc(lc(basicsGap.p.problem))} differs most: ${gap(basicsGap.hi, basicsGap.lo)}` : 'SEO basics by platform', [
    '<p>The checks most SEO guides start with: page titles, meta descriptions, headings, image alt text, canonicals, indexing, broken links and social cards. Each figure is the share of a platform\'s usable sites with the problem on at least one page, so a site with one stray page counts the same as a site where every page has it.</p>',
    grid('SEO basics: share of usable sites with the problem, per platform', cols('Check'),
      BASICS.flatMap(([group, ids]) => [[`<span class="rs-group">${esc(group)}</span>`, `<td colspan="${P.length}" class="rs-gap"></td>`], ...ids.filter((id) => byId[id]).map((id) => [name(byId[id]), ...byId[id].cells.map(heat)])]),
      { cls: ' rs-heat', fig: 2 }),
    figNote(s, PROBLEMS_CSV, LIMIT)].join('\n'));

  const bar = (x) => `<li><span class="rs-li-h">${esc(x.problem)}${x.severity ? ` ${sev(x.severity)}` : ''}</span><span class="rs-bar" style="--v:${esc(x.pct)}" aria-hidden="true"></span><span class="rs-li-v"><b>${esc(x.pct)}%</b> of sites <span class="rs-sr">(${esc(ci(x))})</span>· median ${esc(x.pages)}% of a site's pages</span></li>`;
  const platforms = sec('platforms', tops.size === 1 && [...tops][0] ? `${esc([...tops][0])} is the most common warning or critical problem on every platform with 100 or more usable sites` : 'By platform', [
    `<p>The five most common warning and critical problems on each platform with 100 or more usable sites, by share of sites, with the median share of each site's pages that have it. Wix and Custom-built have fewer than 100 usable sites in v1; they appear in the tables only.</p>`,
    '<p class="rs-fig-h">Figure 3. The most common problems on each platform with 100 or more usable sites</p>',
    `<div class="rs-cards">\n${r.by_platform.map((b) => `<article class="rs-card" aria-labelledby="pl-${esc(b.platform.toLowerCase())}">\n<h3 id="pl-${esc(b.platform.toLowerCase())}">${esc(b.platform)} <span>${esc(usable[b.platform])} usable sites</span></h3>\n<ul class="rs-bars">\n${b.warning_critical.map(bar).join('\n')}\n</ul>\n<details><summary>Most common info-level items</summary>\n<ul class="rs-bars">\n${b.info.map(bar).join('\n')}\n</ul>\n</details>\n</article>`).join('\n')}\n</div>`,
    figNote(s, PROBLEMS_CSV, 'Each bar is the share of a platform\'s usable sites with the problem; it describes those sites, not what the platform causes.')].join('\n'));

  const sample = sec('sample', `${esc(t.usable)} of the ${esc(t.crawled)} sites crawled were usable`, [
    `<p>The sampler tried ${esc(t.tried)} domains. By the v1 cut (${esc(t.cut)}) it had accepted ${esc(t.accepted)} sites; ${esc(t.crawled)} were crawled and the other ${esc(t.queued)} were queued and not crawled before the cut. ${esc(t.unresolved)} domains were counted as tried but neither accepted nor set aside: they were mid-check when the sampler saved its count or restarted.</p>`,
    `<p>${esc(r.bias.robots_unreadable)} of the ${esc(t.tried)} tried (${esc(r.bias.share)}%) were set aside because robots.txt did not answer, still after a second try. Their platform is not known: robots.txt is read before the homepage. ${esc(r.bias.platform_full)} were set aside because their platform already had its sites; their platform was not tallied. If sites that do not answer differ from the rest, the figures lean toward sites that do.</p>`,
    table('Domains set aside before any crawl', ['Reason', 'Domains'], r.set_aside.map((x) => [esc(x.label), esc(x.count)]), '', 7),
    figNote(s, 'sample.csv'),
    table('Every crawl by outcome, per platform', ['Platform', 'Crawled', 'Completed', 'Partial', 'Blocked', 'Refused by robots.txt', 'robots.txt unreadable', 'No pages read', 'Failed', 'Reached 1,000 pages', 'Usable'],
      r.outcomes.map((o) => [esc(o.platform), o.crawled, o.completed, o.partial, o.blocked, o.robots_refused, o.robots_unreadable, o.no_pages_read, o.failed, o.capped_at_max_pages, o.usable].map(String).map(esc)), ' rs-wide', 8),
    figNote(s, 'outcomes-by-platform.csv'),
    `<p>A crawl stops at 1,000 pages. The crawler goes breadth-first from the homepage, pages nearest the homepage first, and sitemap URLs join the same queue. On a site that reached the cap, the shares cover the pages read, not the whole site.</p>`].join('\n'));

  const groups = [...new Set(r.problems.map((p) => p.category))].sort((a, b) => (CATEGORY[a] ?? a).localeCompare(CATEGORY[b] ?? b));
  const all = sec('table', 'Every problem, every platform', [
    `<p>All of the crawler's problems, grouped by what they check. Open a group to see its rows.</p>`,
    '<p class="rs-fig-h">Figure 4. Share of usable sites with each problem, per platform, by group</p>',
    ...groups.map((g) => `<details class="rs-cat">\n<summary>${esc(CATEGORY[g] ?? g)}</summary>\n${grid(`${CATEGORY[g] ?? g}: share of usable sites with each problem, per platform`, cols('Problem'),
      r.problems.filter((p) => p.category === g).map((p) => [`${name(p)} ${sev(p.severity)}`, ...p.cells.map(heat)]), { cls: ' rs-heat' })}\n</details>`),
    figNote(s, PROBLEMS_CSV, LIMIT)].join('\n'));
  const measures = sec('measures', 'Measures', [
    '<p>Each figure is the median across a platform\'s usable sites; its sites and 95% interval are on hover and in the downloads. A site counts toward a sitemap measure only when its sitemap was read whole.</p>',
    grid('Median per platform', cols('Measure'), r.measures.map((m) => [esc(m.label), ...m.cells.map(medCell)]), { cls: ' rs-wide', fig: 5 }),
    figNote(s, 'measures-by-platform.csv', 'A median describes the sampled sites on a platform, not what the platform causes.')].join('\n'));
  const dfs = sec('search-visibility', 'Search visibility: estimated', [
    '<p class="rs-note"><strong>Estimated, not counted.</strong> These figures are model estimates from a third-party search data provider, one per usable site, taken on 7 Nov 2026. Sites with no estimate are left out, not counted as zero; each cell says how many sites had one. They describe the sampled sites. They are not caused by the platform, and are not compared with the problem rates.</p>',
    grid('Search visibility per platform, estimated', cols('Estimate'), r.dfs.map((m) => [esc(m.label), ...m.cells.map(estCell)]), { cls: ' rs-wide', fig: 6 }),
    figNote(s, 'search-visibility-estimated-by-platform.csv', 'Estimated, not counted.')].join('\n'));
  const defs = sec('definitions', 'Definitions', r.definitions.map((g) => `<details class="rs-cat">\n<summary>${esc(g.head)}</summary>\n<dl class="rs-defs">\n${g.items.map((d) => `<dt>${esc(d.term)}</dt><dd>${esc(d.text)}</dd>`).join('\n')}\n</dl>\n</details>`).join('\n'), ' rs-appx');
  const downloads = sec('downloads', 'Download the data', [
    `<p>${esc(s.credit_line)}.</p>`,
    '<h3 id="cite">Cite this work</h3>',
    `<pre class="kit-copy">${esc(s.cite_as)}</pre>`,
    '<h3>BibTeX</h3>',
    `<pre class="kit-copy">${esc(bibtex(s))}</pre>`,
    `<ul class="info-rows">\n${s.files.map((f) => `<li><a href="/research/platform-seo-benchmark/${esc(s.version)}/${esc(f.name)}" download>${esc(f.name)}</a> (${esc(f.bytes)} bytes). ${esc(f.description)}<br><code>sha256 ${esc(f.sha256)}</code></li>`).join('\n')}\n</ul>`,
    `<p><a href="/research/platform-seo-benchmark/${esc(s.version)}/SHA256SUMS">SHA256SUMS</a> lists the same checksums. Frozen files never change; a correction gets a dated note and a point release.</p>`].join('\n'), ' rs-appx');
  return { findings, basics, platforms, sample, all, measures, dfs, defs, downloads };
}

/** CVL-851: the citation as BibTeX, every field the snapshot's. */
const bibtex = (s) => `@misc{convertlyft_platform_seo_benchmark_${s.version},
  author = {{${s.author}}},
  title = {${s.title}},
  year = {${s.date_published.slice(0, 4)}},
  version = {${s.version}},
  url = {${PAGE_URL}},
  note = {${s.licence}}
}`;
/** "2026-11-07" as "7 Nov 2026", the way the page writes dates. */
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** A method paragraph, its lead phrase ("Which sites.") in bold. */
const lead = (p) => {
  const cut = p.indexOf('. ');
  return cut > 0 ? `<p><strong>${esc(p.slice(0, cut + 1))}</strong> ${esc(p.slice(cut + 2))}</p>` : `<p>${esc(p)}</p>`;
};
const rows = (xs) => `<ul class="info-rows">\n${xs.map((p) => `<li>${esc(p)}</li>`).join('\n')}\n</ul>`;

/** The site's free-audit form, as /bot and the other pages carry it: the page's WebMCP tool (scripts/tests/site-webmcp.test.ts).
 *  Its count is the free scan's own (FREE_SCAN_PAGES), in the agent's description only, never in the page's text. */
const freeScanForm = () => [
  `<form action="/seo-audit" class="inputrow" method="get" tooldescription="Runs a free SEO audit of one website: a real crawl of up to ${freeScanPages()} pages that reads robots.txt and the sitemap and audits each page it opens. Opens the audit page, which gives a link where the result appears when the scan finishes. The person presses the button to start it." toolname="run_free_seo_audit" tooltitle="Run a free SEO audit">`,
  '<input aria-label="Your website address" autocapitalize="none" autocomplete="url" class="field" inputmode="url" name="url" placeholder="yoursite.com" required toolparamdescription="The website address to audit, for example example.com" type="text">',
  '<button class="btn brand" type="submit">Audit my site</button>',
  '</form>',
].join('\n');

/** The rail, in the page's order: results first, then how they were made. */
const RAIL = [['key-results', 'What we found'], ['differ', 'Where platforms differ'], ['basics', 'SEO basics'], ['platforms', 'By platform'], ['table', 'Every problem'], ['measures', 'Measures'],
  ['search-visibility', 'Search visibility (estimated)'], ['sample', 'The sample'], ['method', 'Method'], ['limits', 'Limits'], ['v1_criteria', 'What v1 needs'],
  ['definitions', 'Definitions'], ['built_by', 'How we built it'], ['downloads', 'Data and citation'], ['removal', 'Removal']];

/** The hero's side: the three widest gaps, each as its lowest and highest platform on one 0 to 100% line. */
const gaps = (r) => r.headline.slice(0, 3).map((h) => {
  const hi = h.cells.find((c) => c.platform === h.high), lo = h.cells.find((c) => c.platform === h.low);
  return `<li><span class="rs-gap-h">${esc(h.problem)}</span><span class="rs-range" aria-hidden="true" style="--lo:${esc(lo.pct)};--hi:${esc(hi.pct)}"><i></i></span><span class="rs-gap-v"><b>${esc(lo.pct)}%</b> ${esc(lo.platform)} <span>to</span> <b>${esc(hi.pct)}%</b> ${esc(hi.platform)}</span></li>`;
}).join('\n');

/** CVL-851: the widest gaps as numbered sentences, each pointing at Figure 1. Words added, never a number. */
const keyResults = (r) => `<section class="info-sec rs-sec" id="key-results">
<h2>What we found</h2>
<ol class="rs-keys">
${r.headline.map((h) => {
    const hi = h.cells.find((c) => c.platform === h.high), lo = h.cells.find((c) => c.platform === h.low);
    return `<li><strong>${esc(h.problem)}:</strong> ${esc(hi.pct)}% of usable ${esc(h.high)} sites, against ${esc(lo.pct)}% of usable ${esc(lo.platform)} sites. <a href="#differ">Figure 1</a></li>`;
  }).join('\n')}
</ol>
<aside class="rs-note rs-how" aria-label="How we did this"><strong>How we did this.</strong> Which sites were sampled, how each was crawled and how a share is counted are under <a href="#method">How the study works</a>; what the figures cannot show is under <a href="#limits">What this does not show</a>. A figure describes sites built on a platform; it does not say the platform causes it.</aside>
</section>`;

/** Everything inside <main>: the hero, the snapshot's sections, then the free scan. */
export function renderBody(s) {
  const section = ([key, head]) => {
    const body = key === 'method' ? s[key].map(lead).join('\n')
      : key === 'removal' ? `<p>${esc(s.removal)}</p>\n<p><a href="/bot">ConvertlyftBot: what our crawler does and how to block it</a></p>`
        // Decision 7: the credit line, then the box of who did what.
        : key === 'built_by' ? `<p>${esc(s.ai_credit)}</p>\n${rows(s[key])}`
          : key === 'v1_criteria' ? `${rows(s[key])}\n<p>${esc(`All three are met for v1: ${s.results.v1_check.platforms} platforms have 100 or more usable sites; on the ${s.results.v1_check.control_sites} control sites, ${s.results.v1_check.control_usable} were usable in both crawls and the repeat check agrees.`)}</p>`
            : rows(s[key]);
    return `<section class="info-sec rs-sec rs-appx" id="${key}">\n<h2>${head}</h2>\n${body}\n</section>`;
  };
  const text = Object.fromEntries(SECTIONS.map((x) => [x[0], section(x)]));
  const f = renderFigures(s);
  const t = s.results.totals;
  return [
    '<!-- research-body -->',
    '<section class="wrap replay-head hiw-hero info-hero rs-hero">',
    '<div class="replay-act">',
    `<p class="rs-badge">${esc(s.version_label)}</p>`,
    `<h1>${esc(s.title)}</h1>`,
    `<p class="lede">${esc(s.description)}</p>`,
    '<p><a class="btn brand" href="#differ">See the results</a> <a class="btn brand ghost" href="#downloads">Download the data</a></p>',
    `<p class="rs-meta rs-byline">By ${esc(s.author)}. Published <time datetime="${esc(s.date_published)}">${esc(day(s.date_published))}</time>, version ${esc(s.version)}. No corrections.</p>`,
    `<p class="rs-meta">${esc(t.usable)} usable sites of ${esc(t.crawled)} crawled, from ${esc(t.tried)} domains tried. Cut ${esc(t.cut)}.</p>`,
    '</div>',
    '<aside class="rs-hero-side" aria-labelledby="rs-gaps-h">',
    '<h2 id="rs-gaps-h">The widest gaps</h2>',
    `<ul class="rs-gaps">\n${gaps(s.results)}\n</ul>`,
    '<p class="rs-meta">Share of usable sites with the problem on at least one page: lowest and highest platform.</p>',
    '</aside>',
    '</section>',
    // Laid out as a paper, the way the legal pages read: a sticky "On this page" rail, then results before method.
    '<div class="wrap read-grid rs-doc">',
    `<nav class="rail" aria-label="On this page">\n<strong class="rail-h">On this page</strong>\n${RAIL.map(([id, label]) => `<a href="#${id}">${label}</a>`).join('')}\n</nav>`,
    '<div class="rs-main">',
    keyResults(s.results), f.findings, f.basics, f.platforms, f.all, f.measures, f.dfs, f.sample,
    text.method, text.limits, text.v1_criteria, f.defs, text.built_by, f.downloads, text.removal,
    '</div>',
    '</div>',
    '<section class="wrap split" id="free-scan">',
    '<div class="split-t">',
    '<h2>See what ConvertlyftBot reads on your site</h2>',
    '<p>The free SEO audit sends the same crawler to your site now.</p>',
    freeScanForm(),
    '</div>',
    '</section>',
    '<!-- /research-body -->',
  ].join('\n');
}

/** The page with its snapshot parts filled in: the head's words, the JSON-LD and everything in <main>. */
export function renderResearchPage(html, snapshot) {
  const s = checkSnapshot(snapshot);
  const head = [
    // CVL-478 Q33 (owner "A"): the title adds the brand; the H1 stays s.title. CVL-890 S7: with the brand the title ran to
    // 73 characters and the description to 209, so the snapshot may hold shorter words for the head (search_title,
    // search_description); the H1, lede, citation and JSON-LD keep the full ones.
    [/(<title>)[^<]*(<\/title>)/, `${s.search_title ?? s.title} | Convertlyft`],
    [/(<meta property="og:title" content=")[^"]*(">)/, s.title],
    [/(<meta name="twitter:title" content=")[^"]*(">)/, s.title],
    [/(<meta name="description" content=")[^"]*(">)/, s.search_description ?? s.description],
    [/(<meta property="og:description" content=")[^"]*(">)/, s.search_description ?? s.description],
    [/(<meta name="twitter:description" content=")[^"]*(">)/, s.search_description ?? s.description],
  ];
  const blocks = [
    [/<!-- research-ld -->[\s\S]*?<!-- \/research-ld -->/, renderLd(s)],
    [/<!-- research-body -->[\s\S]*?<!-- \/research-body -->/, renderBody(s)],
  ];
  let out = html;
  for (const [re, v] of head) {
    if (!re.test(out)) throw new Error(`platform-seo-benchmark.html: no ${re.source}`);
    out = out.replace(re, (_m, a, b) => `${a}${esc(v)}${b}`);
  }
  for (const [re, v] of blocks) {
    if (!re.test(out)) throw new Error(`platform-seo-benchmark.html: no ${re.source.slice(0, 20)} block`);
    out = out.replace(re, () => v);
  }
  return out;
}

/** The study's line on /bot (decision 8), its name linked to the research page. */
export function renderBotLine(s) {
  const name = 'the Convertlyft Platform SEO Benchmark';
  const line = esc(checkSnapshot(s).bot_line);
  if (!line.includes(name)) throw new Error(`snapshot.bot_line: does not name "${name}"`);
  return `<!-- research-bot-line -->\n<p>${line.replace(name, `<a href="/research/platform-seo-benchmark">${name}</a>`)}</p>\n<!-- /research-bot-line -->`;
}

/** bot.html with its research line from the snapshot. */
export function renderBotPage(html, snapshot) {
  const block = /<!-- research-bot-line -->[\s\S]*?<!-- \/research-bot-line -->/;
  if (!block.test(html)) throw new Error('bot.html: no <!-- research-bot-line --> block');
  return html.replace(block, () => renderBotLine(snapshot));
}

if (process.env.RESEARCH_WRITE === '1') {
  const snapshot = JSON.parse(readFileSync(SNAPSHOT_FILE, 'utf8'));
  writeFileSync(PAGE_FILE, renderResearchPage(readFileSync(PAGE_FILE, 'utf8'), snapshot));
  writeFileSync(BOT_FILE, renderBotPage(readFileSync(BOT_FILE, 'utf8'), snapshot));
  console.log('research/platform-seo-benchmark.html and bot.html: rendered from the snapshot');
}
