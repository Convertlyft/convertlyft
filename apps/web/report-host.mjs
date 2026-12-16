// WHICH HOST A REQUEST CAME IN ON, AND WHAT AN AGENCY'S HOST MAY SERVE
// (SEO-1 story 31).
//
// [removed when published: a note that named a real site or a private business detail]
// the same Vercel project that serves convertlyft.example (apps/web/seo-domains.mjs).
// From then on every request to that host reaches this deployment — the
// marketing site, the dashboard, every API — unless something stops it. This
// module is that something's rule, read by three callers:
//
//   staging/middleware.js        runs before every request, static files
//                                included (vercel.json rewrites run AFTER the
//                                filesystem, so they cannot refuse a static
//                                file), and 404s every path on an agency host
//                                that is not a share link or what its page loads;
//   staging/api/seo-report/[token].mjs
//                                tells the public read which host it is on, so
//                                an agency's host opens that workspace's links
//                                and no other (apps/web/seo-share.mjs);
//   apps/web/seo-white-label.mjs refuses one of our own hosts as an agency's
//                                domain.
//
// OUR HOSTS ARE A CLOSED LIST, AND EVERY OTHER HOST IS AN AGENCY'S. Vercel
// routes a host to this project only once it has been added to the project,
// and the only code that adds one is the agency's own "Add domain" — so a
// host that is not ours is an agency's by construction. The list is closed on
// purpose: a new host of our own that nobody adds here is served as an agency
// host (share links and nothing else), which fails visibly and safely, where a
// wildcard such as "*.convertlyft.example" would quietly serve the whole product
// on any subdomain an agency could be handed. `*.vercel.app` is ours: it is the
// deployment and preview addresses of our own projects, and Vercel never
// routes another account's project there.
//
// THE MIDDLEWARE IS PURE AND FAST ON OUR HOSTS: one set lookup and it steps
// aside. It touches no database, so it cannot take convertlyft.example down with
// a slow query; the one decision that needs the database (whose links this
// host may open) is the public read's.

/** Our own hosts, exactly. Lower-case, no port. */
export const OWN_HOSTS = Object.freeze([
  'convertlyft.example',
  'www.convertlyft.example',
  'mcp.convertlyft.example',
  'staging.convertlyft.example',
  // The admin console (admin module A1). Ours, but partitioned: routeByHost
  // serves it ONLY the admin page and API, and no other host serves those.
  'admin.convertlyft.example',
  'localhost',
  '127.0.0.1',
]);

const OWN = new Set(OWN_HOSTS);
const OWN_SUFFIXES = ['.vercel.app'];

/** The host a request names, lower-cased, without a port or a trailing dot. */
export function normalizeHost(raw) {
  const value = String(raw ?? '').trim().toLowerCase();
  // An IPv6 literal keeps its brackets; anything else loses `:port`.
  const host = value.startsWith('[') ? value.replace(/\]:\d+$/, ']') : value.replace(/:\d+$/, '');
  return host.replace(/\.$/, '');
}

/** True for a host of ours: the product is served there in full. */
export function isOwnHost(raw) {
  const host = normalizeHost(raw);
  if (OWN.has(host)) return true;
  return OWN_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length);
}

/** A share link's page, as an address: `/r/` and the 24-character token. */
const LINK_PAGE = /^\/r\/[A-Za-z0-9]{24}$/;
/** The page's one data read (staging/api/seo-report/[token].mjs). */
const LINK_DATA = /^\/api\/seo-report\/[A-Za-z0-9]{24}$/;
/** The two typefaces the page's own stylesheet loads (apps/web/public/fonts.css). */
const FONTS = /^\/app\/fonts\/[A-Za-z0-9._-]+\.woff2$/;

/**
 * Whether an agency's host serves this path. `reportAssets` is the report
 * page's own bundle — the scripts, styles and files the report entry loads,
 * read from Vite's manifest at build time (scripts/build-staging.mjs writes
 * them to staging/vendor/web/report-assets.mjs) — so the dashboard's bundle
 * is not served on an agency's host either. Anything else answers 404.
 */
export function agencyPathAllowed(pathname, reportAssets = []) {
  const path = String(pathname ?? '');
  if (LINK_PAGE.test(path) || LINK_DATA.test(path)) return true;
  if (path === '/app/fonts.css' || FONTS.test(path)) return true;
  return reportAssets.includes(path);
}

/**
 * The report page's own files, from Vite's build manifest: the entry's
 * script, every chunk it imports (statically or lazily) and every stylesheet
 * and file those pull in, as absolute paths under `base`. Shared chunks
 * (React, the theme) are on the list because the report loads them; the
 * dashboard's own entry and chunks are not, so they 404 on an agency's host.
 * Run by scripts/build-staging.mjs, which writes the result beside the
 * middleware; an empty answer fails that build.
 */
export function reportAssetsFromManifest(manifest, base = '/app/', entry = 'report.html') {
  const out = new Set();
  const seen = new Set();
  const walk = (key) => {
    const chunk = manifest?.[key];
    if (!chunk || seen.has(key)) return;
    seen.add(key);
    for (const file of [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])]) {
      if (typeof file === 'string' && file !== '') out.add(`${base}${file}`);
    }
    for (const next of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) walk(next);
  };
  walk(entry);
  return [...out].sort();
}

/**
 * The 404 an agency's host answers for everything else. Plain text and the
 * same for every path, with nothing in it of ours: no page, no logo, no name.
 * Never cached, never indexed, never framed.
 */
export function agencyNotFound() {
  return new Response('Not found', {
    status: 404,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

// --- the admin partition (admin module A1, decisions doc §3) ------------------

/** The one host the admin console is served on. */
export const ADMIN_HOST = 'admin.convertlyft.example';
/** Where `/` on the admin host sends the browser (the admin.html entry, clean URL). */
export const ADMIN_PAGE = '/app/admin';

/**
 * The admin entry's files, from the same Vite manifest: `all` is what the admin
 * page loads (shared chunks included), `only` is what nothing else loads — the
 * part every other host must 404. Written by scripts/build-staging.mjs.
 */
export function adminAssetsFromManifest(manifest, base = '/app/') {
  const all = reportAssetsFromManifest(manifest, base, 'admin.html');
  const others = new Set(['index.html', 'widget.html', 'report.html']
    .flatMap((entry) => reportAssetsFromManifest(manifest, base, entry)));
  return { all, only: all.filter((f) => !others.has(f)) };
}

/**
 * What scripts/build-staging.mjs does with the admin entry. Production keeps it
 * and vendors both lists for the middleware. Every other build (staging and its
 * previews, which hold production's database credentials) REMOVES the admin
 * page and its own files from what is served, and the middleware still 404s
 * their paths by name. A production build without the admin entry is an error.
 */
export function adminBuildPlan(manifest, isProd, base = '/app/') {
  const split = adminAssetsFromManifest(manifest, base);
  if (isProd && !split.all.some((f) => /\/assets\/admin-[^/]+\.js$/.test(f))) {
    throw new Error('the build manifest names no admin entry script (apps/web/vite.config.js admin.html)');
  }
  return isProd
    ? { vendored: split, remove: [] }
    : { vendored: { all: [], only: split.only }, remove: [`${base}admin.html`, ...split.only] };
}

/** A path that belongs to the admin console: its page, its API, its own files. */
export function isAdminPath(pathname, adminOnly = []) {
  const path = String(pathname ?? '');
  if (path === ADMIN_PAGE || path === `${ADMIN_PAGE}.html` || path === `${ADMIN_PAGE}/`) return true;
  if (path === '/api/admin' || path.startsWith('/api/admin/')) return true;
  return adminOnly.includes(path);
}

/** What the admin host serves: the admin page, its API and files, and the typefaces. */
export function adminHostAllowed(pathname, adminAll = []) {
  const path = String(pathname ?? '');
  if (isAdminPath(path, adminAll)) return true;
  return path === '/app/fonts.css' || FONTS.test(path);
}

/**
 * CVL-462 row 6 (REA F02): the MCP host is the agent door and nothing else. Its whole point is that no
 * dashboard cookie is ever sent there (both are host-only), so it must not serve the app or its sign-in
 * either. The OAuth server is the apex (the protected-resource document names it), so this host needs the
 * MCP endpoint, the discovery documents (vercel.json's mcp-host rewrites, sources and destinations) and
 * the two files a crawler asks for. Everything else is 404; its root points a person at the docs.
 */
export const MCP_HOST = 'mcp.convertlyft.example';
const MCP_PATH = /^\/(?:(?:api\/)?mcp(?:\/w\/[A-Za-z0-9_-]+)?\/?|mcp\/server-card|(?:api\/well-known|\.well-known)(?:\/[A-Za-z0-9._-]+)+|robots\.txt|favicon\.ico)$/;

/** What the MCP host serves. */
export function mcpHostAllowed(pathname) {
  const path = String(pathname ?? '');
  return MCP_PATH.test(path) && !path.includes('..');
}

/**
 * The middleware's whole decision: undefined steps aside, a Response answers.
 * @param {{ host: string | null | undefined, pathname: string }} request
 * @param {string[]} [reportAssets]
 * @param {{ all: string[], only: string[] }} [adminAssets]
 */
export function routeByHost({ host, pathname }, reportAssets = [], adminAssets = { all: [], only: [] }) {
  if (normalizeHost(host) === ADMIN_HOST) {
    if (pathname === '/') {
      return new Response(null, { status: 302, headers: { location: ADMIN_PAGE, 'cache-control': 'no-store' } });
    }
    return adminHostAllowed(pathname, adminAssets.all) ? undefined : agencyNotFound();
  }
  // Every other host — ours included — refuses the admin console outright.
  if (isAdminPath(pathname, adminAssets.only)) return agencyNotFound();
  if (normalizeHost(host) === MCP_HOST) {
    if (pathname === '/') {
      return new Response(null, { status: 302, headers: { location: 'https://convertlyft.example/developers', 'cache-control': 'no-store' } });
    }
    return mcpHostAllowed(pathname) ? undefined : agencyNotFound();
  }
  if (isOwnHost(host)) return undefined;
  return agencyPathAllowed(pathname, reportAssets) ? undefined : agencyNotFound();
}
