// Vercel Routing Middleware for the whole deployment (SEO-1 story 31).
//
// It runs before every request, static files included, which is why it exists:
// [removed when published: a note that named a real site or a private business detail]
// and vercel.json's rewrites run only AFTER the filesystem, so they cannot
// stop `/app/index.html` or the marketing pages from being served there. On
// our own hosts it steps aside at once; on an agency's host it lets through a
// share link's page, its data read and the files that page loads, and answers
// every other path 404. The rule and why it is shaped this way:
// apps/web/report-host.mjs, vendored here by scripts/build-staging.mjs with
// the report page's own asset list beside it.
//
// ONE PATH FILTER, and only one (owner, 2026-10-19, CVL-388 Vercel-cost brief):
// the four tracker upload routes skip this middleware. They are ~all of our
// request bytes (replay uploads, events), and Vercel bills Fast Origin Transfer
// for each middleware pass as well as the function's. Every other path still
// runs here on every host, so an agency's host is still refused everywhere else
// (apps/web/tests/middleware-matcher.test.ts). Those four answer on any host
// anyway: a public key + Origin check in the function decides, not the host.
// Returning nothing lets the request continue.
// The Node.js runtime, said out loud: without it the CLI builds this on the
// deprecated edge runtime (measured on a staging preview, 2026-10-05).
//
// THE COST, AND THE FAILURE MODE. Every request to convertlyft.example now passes
// through here — the site, the app, the tag and its beacons — for one set
// lookup. A missing vendored file is a BUILD error (the import is bundled), so
// it can never ship. Anything that throws at run time falls through on our own
// hosts (the product keeps working) and is a 404 on an agency's (nothing of
// ours leaks); the alternative that costs our hosts nothing is a separate
// report-only Vercel project for agency domains, noted on the PR.
import { ADMIN_HOST, agencyNotFound, isOwnHost, normalizeHost, routeByHost } from './vendor/web/report-host.mjs';
import REPORT_ASSETS from './vendor/web/report-assets.mjs';
// The admin console's files (admin module A1): served only on
// admin.convertlyft.example, 404 on every other host. Same rule module.
import ADMIN_ASSETS from './vendor/web/admin-assets.mjs';
// Cloudflare Access in front of the admin host, checked here too: a request that
// reached Vercel without passing Access is 403 on every admin path, API included.
// Inert until CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are both set.
import { cfAccessGate } from './vendor/web/cf-access.mjs';

// Vercel compiles `matcher` with path-to-regexp 6 (exact routes only: /api/ingest/x and /api/replay/recx still run here).
export const config = {
  runtime: 'nodejs',
  matcher: ['/((?!api/(?:ingest|replay/ingest|replay/rec|heatmap/ingest)$).*)'],
};

// CVL-607 (epic CVL-599 S7): a result link, /seo-audit?scan=<id> with the scan API's own id shape
// (staging/api/scan/stream.mjs), goes to /api/scan/page on our own hosts, which adds the scan's site and score to the
// page's share tags. vercel.json's rewrites run after the static page, so only here can that URL be routed. The exact
// path and nothing else; any other request steps aside as before.
const SCAN_ID = /^[A-Za-z0-9_-]{1,128}$/;
function scanPage(url, host) {
  if (url.pathname !== '/seo-audit' || !isOwnHost(host) || normalizeHost(host) === ADMIN_HOST) return undefined;
  const scan = url.searchParams.get('scan');
  if (scan === null || !SCAN_ID.test(scan)) return undefined;
  return new Response(null, { headers: { 'x-middleware-rewrite': new URL(`/api/scan/page?scan=${scan}`, url).href } });
}

export default function middleware(request) {
  // The host Vercel routed on, read first, so even a request whose URL cannot
  // be read is judged by it.
  const named = request.headers.get('host') ?? '';
  try {
    const url = new URL(request.url);
    const host = named || url.host;
    const route = () => routeByHost({ host, pathname: url.pathname }, REPORT_ASSETS, ADMIN_ASSETS);
    // Only where the host's own rule would step aside for /seo-audit: every partition (the admin host, the MCP host,
    // an agency's) keeps its answer (review of #1911: mcp.convertlyft.example serves the agent door and nothing else).
    const page = scanPage(url, host);
    if (page && route() === undefined) return page;
    const gate = normalizeHost(host) === ADMIN_HOST ? cfAccessGate(request, process.env) : undefined;
    return gate ? gate.then((refused) => refused ?? route()) : route();
  } catch {
    // The admin host is ours but never steps aside: an unreadable request there is a 404.
    return isOwnHost(named) && normalizeHost(named) !== ADMIN_HOST ? undefined : agencyNotFound();
  }
}
