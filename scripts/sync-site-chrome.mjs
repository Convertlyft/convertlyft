// ONE FOOTER, ONE SOCIAL CARD BLOCK, ONE SCRIPT BLOCK ON EVERY MARKETING PAGE.
//
//   node scripts/sync-site-chrome.mjs           write every Home Page/site/*.html
//   node scripts/sync-site-chrome.mjs --check   change nothing; exit 1 and name the pages that drifted
//
// The footer was copy-pasted into 17 files and drifted: "Live demo" on some,
// "Demo" on others, an API link to /product#api on two, /bot linked from
// nowhere (audit 2026-10-14, SEO-LINKS-COMPETITORS.md §1.2). This script is the
// one place the footer is written. It is a DEV-TIME sync, not a build step:
// the pages stay plain static HTML that a person can open and read, and
// scripts/build-staging.mjs copies them as they are. The test
// apps/web/tests/site-chrome-sync.test.ts fails when any page differs from what
// this script would write, so an edit by hand to one footer cannot ship.
//
// What it owns, per page, and nothing else:
//   1. the <footer>…</footer> element (the current page's own link carries
//      class="cur" aria-current="page");
//   2. the social-card tags: og:site_name, og:locale, og:image (one image per
//      page, rendered by scripts/render-og-images.mjs), its size and alt, and
//      twitter:image / twitter:image:alt (twitter:card is the page's own);
//   3. three external scripts at the end of <head>: the WebMCP origin-trial
//      token, the site's two read-only WebMCP tools, and the signed-in header
//      swap. No inline script: every inline script needs a CSP hash.
// Node only, no shell, Windows-safe line endings (it keeps whatever the file has).
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(fileURLToPath(new URL('.', import.meta.url)), '..');
export const SITE_DIR = path.join(repo, 'Home Page', 'site');
export const ORIGIN = 'https://convertlyft.example';

/**
 * The footer, as columns. A new comparison page joins "Compare" only once its
 * file exists: a footer link to a page that does not exist is a 404 (the test
 * checks every link here against Home Page/site).
 */
export const FOOTER_COLUMNS = [
  {
    head: 'Product',
    links: [
      ['/product', 'Product'],
      ['/session-replay', 'Visit recordings'],
      ['/heatmaps', 'Heatmaps'],
      ['/funnel-analysis', 'Funnel analysis'],
      // CVL-787 (owner grill, 4 Nov; GLOSSARY D38): the four landing pages, in the header's order, by its labels.
      ['/error-tracking', 'Error tracking'],
      ['/page-speed', 'Page speed'],
      ['/rank-tracking', 'Rank tracking'],
      ['/search-console', 'Search Console'],
      ['/seo-content-brief', 'SEO content briefs'],
      // CVL-787 A1: the paid SEO reports (the header's own label). The sample site review stays linked from /product only
      // (G14, owner 29 Oct: scripts/tests/site-reviews-sample.test.ts).
      ['/pricing#seo-reports', 'SEO reports'],
      ['/how-it-works', 'How it works'],
      ['/plugins', 'Plugins'],
      ['/pricing', 'Pricing'],
      ['/try', 'Demo'],
      ['/developers', 'Developers'],
    ],
  },
  {
    head: 'Free tools',
    links: [
      ['/seo-audit', 'Free SEO audit'],
      ['/agent-readiness', 'AI agent readiness check'],
      ['/webmcp', 'WebMCP checker'],
      // CVL-927 (owner, 15 Nov): the ROAS calculator, before the SEO tools hub it is not part of.
      ['/roas-calculator', 'ROAS calculator'],
      ['/free-tools', 'All free SEO tools'],
    ],
  },
  {
    head: 'Compare',
    links: [
      ['/hotjar-alternative', 'Hotjar alternative'],
      ['/google-analytics-alternative', 'Google Analytics alternative'],
      ['/microsoft-clarity-alternative', 'Microsoft Clarity alternative'],
      ['/mixpanel-alternative', 'Mixpanel alternative'],
      ['/posthog-alternative', 'PostHog alternative'],
      ['/mouseflow-alternative', 'Mouseflow alternative'],
      // CVL-927: the two comparison pages from CVL-890 (13 Nov) that no footer linked; 2 and 1 pages linked them.
      ['/amplitude-alternative', 'Amplitude alternative'],
      ['/hotjar-vs-microsoft-clarity', 'Hotjar vs Microsoft Clarity'],
      ['/cro-consultant-alternative', 'CRO consultant alternative'],
    ],
  },
  {
    // CVL-787 A1: the blog and the guides, linked from no page outside the blog until now. Each label is the page's own
    // name (its H1, or the words other pages already link it with); CRO tools moves here from Compare.
    head: 'Resources',
    links: [
      ['/blog', 'Blog'],
      ['/conversion-rate-optimization-tools', 'CRO tools'],
      ['/what-is-an-seo-audit', 'What is an SEO audit?'],
      ['/web-analytics-platforms', 'Web analytics platforms'],
      ['/product-analytics-tools', 'Product analytics tools'],
      ['/free-website-analytics', 'Free website analytics'],
      // CVL-850 (owner grill, 8 Nov): the GA4 terms hub, the only one of the new guides in the menu and the footer.
      ['/ga4-terms', 'GA4 terms'],
      // GRW-31 (Orch, 6 Nov): the research page, linked so it is found and indexed before v1 (decision 4).
      ['/research/platform-seo-benchmark', 'Platform SEO benchmark'],
    ],
  },
  {
    head: 'Company and legal',
    links: [
      // CVL-890 S4: the company page, so a search for the name has a page that says who makes Convertlyft.
      ['/about', 'About'],
      ['/affiliates', 'Affiliates'],
      ['/privacy', 'Privacy'],
      ['/terms', 'Terms'],
      ['/dpa', 'DPA'],
      ['/subprocessors', 'Subprocessors'],
      ['/featured', 'Featured on'],
      ['mailto:support@convertlyft.example', 'support@convertlyft.example'],
    ],
  },
];

/** CVL-787 A1: the footer's bottom row, what is there for AI tools (moved out of Company and legal, labels unchanged). */
export const FOOTER_AI = {
  head: 'For AI tools:',
  links: [
    ['/llms.txt', 'llms.txt'],
    ['/bot', 'ConvertlyftBot'],
    // CVL-451: Google's preferred-source deeplink (no Google script on the page). Glossary D28.
    ['https://www.google.com/preferences/source?q=convertlyft.example', 'Add us on Google (preferred source)', ' target="_blank" rel="noopener"'],
  ],
};

/** CVL-787 (owner, 3 Nov): the footer's copyright line. */
export const COPYRIGHT_LINE = '© 2026 Convertlyft';

/**
 * Where the service runs, as /subprocessors states it (Vercel: "Germany
 * (application servers)"; Supabase: "Germany"). staging/vercel.json pins the
 * functions to fra1; the database is Supabase eu-central-1.
 */
/**
 * The header, before Sign in, on every page that has the site header (owner, 2026-11-03, CVL-787 A2: regrouped).
 * An entry is a link [href, label] or a group { label, links }; a group is a native <details> of plain <a> links, so
 * every link stays crawlable and the menu works with JavaScript off. Labels are the footer's, but /product's
 * ("Product overview", owner). Product ▾ is the owner's order of 4 Nov (GLOSSARY D38): the four landing pages join it and
 * "Errors and speed" (/product#p-errors) leaves it; /product keeps that card. Affiliates is not here while
 * the program is parked (Orch, 3 Nov: no more prominence than today); the footer keeps it. Plugins stays top-level:
 * the row fits at 1024px. Written here so a link added by hand to one page cannot ship: --check names the page.
 * /try and /start keep their stripped header (Back to site, Pricing) and are left alone. The phone menu is the same HTML.
 */
export const HEADER_GROUPS = [
  {
    label: 'Product',
    links: [
      ['/product', 'Product overview'],
      ['/how-it-works', 'How it works'],
      ['/session-replay', 'Visit recordings'],
      ['/heatmaps', 'Heatmaps'],
      ['/funnel-analysis', 'Funnel analysis'],
      ['/error-tracking', 'Error tracking'],
      ['/page-speed', 'Page speed'],
      ['/pricing#seo-reports', 'SEO reports'],
      ['/rank-tracking', 'Rank tracking'],
      ['/search-console', 'Search Console'],
      ['/seo-content-brief', 'SEO content briefs'],
    ],
  },
  ['/seo-audit', 'Free SEO audit'],
  {
    label: 'Free tools',
    links: [
      ['/agent-readiness', 'AI agent readiness check'],
      ['/webmcp', 'WebMCP checker'],
      ['/free-tools', 'All free SEO tools'],
    ],
  },
  ['/plugins', 'Plugins'],
  ['/developers', 'Developers'],
  {
    label: 'Resources',
    links: [
      ['/blog', 'Blog'],
      ['/conversion-rate-optimization-tools', 'CRO tools'],
      ['/what-is-an-seo-audit', 'What is an SEO audit?'],
      ['/web-analytics-platforms', 'Web analytics platforms'],
      ['/product-analytics-tools', 'Product analytics tools'],
      ['/free-website-analytics', 'Free website analytics'],
      // CVL-850 (owner grill, 8 Nov): the GA4 terms hub, the only one of the new guides in the menu and the footer.
      ['/ga4-terms', 'GA4 terms'],
      // CVL-842 (owner 8 Nov): the research page in the header menu too, under the footer's label.
      ['/research/platform-seo-benchmark', 'Platform SEO benchmark'],
    ],
  },
  ['/pricing', 'Pricing'],
  ['/try', 'Demo'],
];

/** Every header link, in order, the groups' links included. */
export const HEADER_LINKS = HEADER_GROUPS.flatMap((e) => (Array.isArray(e) ? [e] : e.links));

export const HOSTING_LINE = 'Hosted on Vercel (application servers in Germany); database on Supabase (Germany)';

/** The clean URL a file serves: index.html is /, 404.html serves no URL of its own, blog/x.html is /blog/x. */
export function pathFor(file) {
  const rel = file.split(path.sep).join('/').replace(/\.html$/, '');
  if (rel === 'index') return '/';
  if (rel === '404') return null;
  return `/${rel}`;
}

/** The social image's file name under assets/og/ (blog/x.html draws blog-x.png). */
export function ogSlug(file) {
  const rel = file.split(path.sep).join('/').replace(/\.html$/, '');
  return rel === 'index' ? 'home' : rel.split('/').join('-');
}

const escapeAttr = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const decode = (s) =>
  s.replace(/&rsquo;/g, '’').replace(/&mdash;/g, '—').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The page's H1 as plain text — the social card's headline and its alt text. */
export function headlineOf(html) {
  const h1 = /<h1[^>]*>([^]*?)<\/h1>/.exec(html)?.[1] ?? '';
  return decode(h1.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim()).replace(/\.$/, '');
}

const curAttr = (href, current) => (href === current ? ' class="cur" aria-current="page"' : '');

/** CVL-795: the footer of every page on the new chrome. 404 and /funnel-audit keep renderOldFooter until they move. */
export function renderFooter(current) {
  const anchor = ([href, label, attrs = '']) => `<a href="${href}"${curAttr(href, current)}${attrs}>${label}</a>`;
  return [
    '<footer class="foot wrap">',
    '<div class="foot-cols">',
    ...FOOTER_COLUMNS.map((col) => `<div><h2>${col.head}</h2>${col.links.map(anchor).join('')}</div>`),
    '</div>',
    `<p class="foot-ai">${FOOTER_AI.head} ${FOOTER_AI.links.map(anchor).join(' · ')}</p>`,
    `<div class="foot-base"><a class="wordmark" href="/"><svg aria-hidden="true" class="markicon"><use href="#mark"></use></svg>convertlyft</a><span>${COPYRIGHT_LINE}</span><span>Convertlyft LLC · Dubai, UAE</span><a href="/subprocessors">${HOSTING_LINE}</a></div>`,
    '</footer>',
  ].join('\n');
}

/** CVL-920 Q7d (owner, 17 Nov): /start, the sign-up page, has a short footer: home, Privacy, Terms, Contact, then who runs
 * the site and where its data is hosted (owner, 17 Nov: "B"), as on every other page. */
export const SHORT_FOOTER = new Set(['/start']);
export function renderShortFooter() {
  return [
    '<footer class="foot wrap foot-short">',
    `<div class="foot-base"><a class="wordmark" href="/"><svg aria-hidden="true" class="markicon"><use href="#mark"></use></svg>convertlyft</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="mailto:support@convertlyft.example">Contact</a><span>${COPYRIGHT_LINE}</span><span>Convertlyft LLC · Dubai, UAE</span><a href="/subprocessors">${HOSTING_LINE}</a></div>`,
    '</footer>',
  ].join('\n');
}

/** CVL-795: what goes inside <nav class="nav-links">: the groups as <details class="drop">, then Sign in and Start free. */
export function renderHeaderLinks(current) {
  const anchor = ([href, label]) => `<a href="${href}"${curAttr(href, current)}>${label}</a>`;
  const entries = HEADER_GROUPS.map((e) => (Array.isArray(e)
    ? anchor(e)
    : `<details class="drop" name="site-nav"><summary>${e.label} <svg aria-hidden="true" class="i16"><use href="#chev"></use></svg></summary><div class="drop-panel">\n${e.links.map(anchor).join('')}\n</div></details>`));
  return [...entries, '<form class="signin" action="/app" method="get"><button type="submit">Sign in</button></form>', '<a class="btn brand small" href="/start">Start free</a>'].join('\n');
}

export function renderOldFooter(current) {
  const cols = FOOTER_COLUMNS.map((col) => {
    const links = col.links.map(([href, label, attrs = '']) => {
      const cur = href === current ? ' class="cur" aria-current="page"' : '';
      return `      <a href="${href}"${cur}${attrs}>${label}</a>`;
    });
    return [`    <div class="fcol"><span class="fhead">${col.head}</span>`, ...links, '    </div>'].join('\n');
  });
  const ai = FOOTER_AI.links.map(([href, label, attrs = '']) => {
    const cur = href === current ? ' class="cur" aria-current="page"' : '';
    return `<a href="${href}"${cur}${attrs}>${label}</a>`;
  });
  return [
    '<footer>',
    ...cols,
    // Each "·" rides with the link after it (review L1 of #2186: wrapped at 390 it hung at a line's end).
    `    <div class="fai"><span class="fhead">${FOOTER_AI.head}</span> ${ai[0]}${ai.slice(1).map((a) => ` <span class="fai-next"><span aria-hidden="true">·</span> ${a}</span>`).join('')}</div>`,
    `    <div class="fbase"><a href="/" class="wordmark">convertlyft</a><span class="fmeta">${COPYRIGHT_LINE}</span><span class="fmeta">Convertlyft LLC · Dubai, UAE</span>`,
    `      <a class="fmeta" href="/subprocessors">${HOSTING_LINE}</a></div>`,
    '  </footer>',
  ].join('\n');
}

// The origin-trial script must run before Chrome parses a declarative tool form (toolname=), so a page with
// one loads it blocking; every other page defers it (review pack 2026-10-19: no render-blocking scripts).
// Deferred scripts run in order, so the trial is still on before site-webmcp.js registers its tools.
const scriptsFor = (html) => [
  /<form\b[^>]*\btoolname=/.test(html) ? '<script src="/webmcp-trial.js"></script>' : '<script src="/webmcp-trial.js" defer></script>',
  '<script src="/site-webmcp.js" defer></script>',
  '<script src="/signed-in.js" defer></script>',
  '<script src="/nav-menu.js" defer></script>',
];

const metaLine = (attr, key, content) => `<meta ${attr}="${key}" content="${escapeAttr(content)}">`;

/** Every line this script owns in <head>, removed before it writes its own. */
const OWNED_HEAD = [
  /^[ \t]*<meta property="og:(?:site_name|locale|image(?::[a-z]+)?)" content="[^"]*">\r?\n/gm,
  /^[ \t]*<meta name="twitter:image(?::alt)?" content="[^"]*">\r?\n/gm,
  /^[ \t]*<script src="\/(?:webmcp-trial|site-webmcp|signed-in|nav-menu)\.js"(?: defer)?><\/script>\r?\n/gm,
];

export function syncHead(html, file) {
  const nl = html.includes('\r\n') ? '\r\n' : '\n';
  let out = html;
  for (const re of OWNED_HEAD) out = out.replace(re, '');

  if (/<meta property="og:description"/.test(out)) {
    const image = `${ORIGIN}/assets/og/${ogSlug(file)}.png`;
    const alt = `Convertlyft — ${headlineOf(out)}`;
    const og = [
      metaLine('property', 'og:site_name', 'Convertlyft'),
      metaLine('property', 'og:locale', 'en_US'),
      metaLine('property', 'og:image', image),
      metaLine('property', 'og:image:width', '1200'),
      metaLine('property', 'og:image:height', '630'),
      metaLine('property', 'og:image:alt', alt),
    ];
    const tw = [metaLine('name', 'twitter:image', image), metaLine('name', 'twitter:image:alt', alt)];
    out = out.replace(/(<meta property="og:description" content="[^"]*">\r?\n)/, (m) => m + og.map((l) => l + nl).join(''));
    out = out.replace(/(<meta name="twitter:description" content="[^"]*">\r?\n)/, (m) => m + tw.map((l) => l + nl).join(''));
  }
  out = out.replace(/<\/head>/, scriptsFor(out).join(nl) + nl + '</head>');
  return out;
}

export function syncFooter(html, file) {
  const nl = html.includes('\r\n') ? '\r\n' : '\n';
  if (!/<footer[\s>]/.test(html)) throw new Error(`${path.basename(file)} has no <footer>`);
  const render = SHORT_FOOTER.has(pathFor(file)) ? renderShortFooter : /<footer class="foot wrap">/.test(html) ? renderFooter : renderOldFooter;
  return html.replace(/<footer[\s>][^]*?<\/footer>/, () => render(pathFor(file)).replace(/\n/g, nl));
}

/**
 * The header's links. Two shapes: the home page's (`<a class="nl">` after the spacer) and every other page's
 * (`<nav class="links">`). Only the links are written; the Sign in form after them, and the markup around, stay.
 */
// /try and /start keep their stripped header ("← Back to site"), even with a Sign in form (/start has one since CRO-1).
const STRIPPED_HEADER = new Set(['/try', '/start']);

export function syncHeader(html, file) {
  const nl = html.includes('\r\n') ? '\r\n' : '\n';
  const current = pathFor(file);
  if (STRIPPED_HEADER.has(current)) return html;
  const NEW_NAV = /(<nav [^>]*class="nav-links"[^>]*>\r?\n)[^]*?(\r?\n<\/nav>)/;
  if (NEW_NAV.test(html)) return html.replace(NEW_NAV, (_, open, close) => open + renderHeaderLinks(current).replace(/\n/g, nl) + close);
  // The lines between the opening and the Sign in form, links or groups (never past </nav>).
  const shapes = [
    [/(<span class="spacer"><\/span>\r?\n)((?:(?![ \t]*(?:<form class="signin"|<\/nav>))[^\n]*\n)+)(?=[ \t]*<form class="signin")/, '    ', ' class="nl"'],
    [/(<nav class="links">\r?\n)((?:(?![ \t]*(?:<form class="signin"|<\/nav>))[^\n]*\n)+)(?=[ \t]*<form class="signin")/, '      ', ''],
  ];
  for (const [re, indent, cls] of shapes) {
    if (!re.test(html)) continue;
    const link = ([href, label], pad) => {
      const cur = href === current ? ' class="cur" aria-current="page"' : '';
      return `${pad}<a${cls} href="${href}"${cls ? '' : cur}${cls ? cur.replace(' class="cur"', '') : ''}>${label}</a>${nl}`;
    };
    const links = HEADER_GROUPS.map((e) => (Array.isArray(e)
      ? link(e, indent)
      : `${indent}<details class="ng" name="site-nav"><summary${cls}>${e.label}</summary><span class="ng-list">${nl}`
        + e.links.map((l) => link(l, `${indent}  `)).join('')
        + `${indent}</span></details>${nl}`)).join('');
    return html.replace(re, (_, open) => open + links);
  }
  if (/<form class="signin"/.test(html)) throw new Error(`${path.basename(file)}: a Sign in form without the header links this script writes`);
  return html;
}

/** The page as this script would write it. Pure: same input, same output, and syncPage(syncPage(x)) === syncPage(x). */
export function syncPage(html, file) {
  return syncHeader(syncFooter(syncHead(html, file), file), file);
}

/** The folders whose pages are marketing pages too: the blog's posts (CVL-466), the affiliate kit (CVL-593) and the
 *  research pages (GRW-31). */
export const SUBDIRS = ['blog', 'affiliates', 'research', 'ga4-terms'];

/**
 * Site rework (owner, 4 Nov; reports/site-rework-1104/PLAN.md §1): every page carries one segment, `<body
 * data-segment>`, and each segment one intent. These are the segments a page may name; a page names none of its own
 * until it is reworked (home, 404, /funnel-audit).
 */
export const SEGMENTS = {
  homepage: 'route people on, first impression',
  clp: 'the whole product, by job',
  plp: 'one feature, ranks for its search',
  comparison: 'switching from a rival (highest buying intent)',
  'free-tools': 'try now, then the account wall',
  conversion: 'decide and sign up',
  integrations: 'check fit',
  information: 'who we are / how we work',
  guides: 'answer a question, earn search',
  partner: 'affiliates',
  legal: 'required reading',
  utility: 'never reworked for search',
  // GRW-31 (Orch, 6 Nov): the research pages.
  research: 'earn citations, feed the free scan',
};

/** Every marketing page: the top-level files, and the pages in SUBDIRS, as posix paths. */
export function pages(dir = SITE_DIR) {
  const top = readdirSync(dir).filter((f) => f.endsWith('.html'));
  const sub = SUBDIRS.flatMap((d) => (existsSync(path.join(dir, d)) ? readdirSync(path.join(dir, d)).filter((f) => f.endsWith('.html')).map((f) => `${d}/${f}`) : []));
  return [...top, ...sub].sort();
}

/** Writes (or, with check, only lists) the pages that differ from the canonical chrome. */
export function syncAll({ dir = SITE_DIR, check = false } = {}) {
  const changed = [];
  for (const f of pages(dir)) {
    const file = path.join(dir, f);
    const html = readFileSync(file, 'utf8');
    const next = syncPage(html, f);
    if (next === html) continue;
    changed.push(f);
    if (!check) writeFileSync(file, next);
  }
  return changed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const changed = syncAll({ check });
  if (check && changed.length > 0) {
    console.error(`sync-site-chrome: ${changed.length} page(s) differ from the shared chrome: ${changed.join(', ')}`);
    console.error('run: node scripts/sync-site-chrome.mjs');
    process.exit(1);
  }
  console.log(check ? 'sync-site-chrome: every page matches' : `sync-site-chrome: ${changed.length} page(s) written${changed.length ? `: ${changed.join(', ')}` : ''}`);
}
