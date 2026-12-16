import type { NextConfig } from 'next';
import { API_VERSION } from './lib/api-version';

/**
 * CVL-180 — the MCP host.
 *
 * `mcp.convertlyft.example` is one domain on this same Vercel project, mapped onto
 * the `/api/mcp` route handlers by static rewrites. No middleware: this repo
 * has one and it is the Basic-auth wall; a rewrite costs nothing per request
 * and adds no code to the hot path.
 *
 * WHY A SEPARATE HOST AT ALL, from the design record: both cookies here are
 * host-only, so on this host the browser never sends `cvl_session` or
 * `__Host-cvl_account`. An ambient dashboard session cannot authorize an agent call
 * even if a future refactor forgets the resolver's no-fall-through rule.
 * Today that rule is code; on its own host it is the platform. The condition
 * that makes it true is a standing one: NO COOKIE IN THIS PRODUCT EVER GETS A
 * `Domain=` ATTRIBUTE.
 *
 * The advertised paths are `/mcp` and `/.well-known/oauth-protected-resource`;
 * `/api/mcp` stays the implementation target and stays unadvertised, because
 * it is how localhost works where no subdomain exists.
 *
 * `351-mcp-host-rewrites.test.ts` cross-checks this table against the route
 * files on disk and against what `lib/mcp/resource.ts` advertises — a rewrite
 * pointing at a route that does not exist, or an advertised URL nothing routes,
 * is red rather than a 404 nobody sees until a customer's client tries it.
 */
export const MCP_HOST = process.env.CONVERTLYFT_MCP_HOST ?? 'mcp.convertlyft.example';

const onMcpHost = [{ type: 'host' as const, value: MCP_HOST }];

export const MCP_REWRITES = [
  { source: '/mcp', has: onMcpHost, destination: '/api/mcp' },
  { source: '/mcp/w/:workspaceId', has: onMcpHost, destination: '/api/mcp/w/:workspaceId' },
  {
    source: '/.well-known/oauth-protected-resource',
    has: onMcpHost,
    destination: '/api/well-known/oauth-protected-resource',
  },
  {
    // RFC 9728 §3.1's path-inserted form, which is what the 401 challenge
    // points at. Both are served because clients try one or the other.
    source: '/.well-known/oauth-protected-resource/mcp',
    has: onMcpHost,
    destination: '/api/well-known/oauth-protected-resource/mcp',
  },
];

/**
 * CVL-189 — the distribution surfaces, on the APEX host and not the MCP one.
 *
 * The implementations live under `/api/public/`, which is already on the
 * Basic-auth wall's exempt list, so these are reachable on a walled preview
 * with no change to `middleware.ts`. The rewrite gives each the path a model
 * will actually try: nothing looks for `/api/public/llms`.
 *
 * THE WALL SEES THE SOURCE, NEVER THE DESTINATION. `middleware.ts` runs before
 * route matching and `beforeFiles` rewrites are part of route matching, so it
 * reads `/llms.txt` and not `/api/public/llms`. This block used to record that
 * as a gap it could not close from here — CVL-259 closed it: every source
 * above is now on `PUBLIC_PREFIXES` beside its destination, and
 * `323-wall-advertised-paths.test.ts` derives the pairing FROM THESE TABLES,
 * so a rewrite added here without the matching exemption fails rather than
 * going dark the day the wall is switched on.
 *
 * Which is the only thing to remember when adding a rewrite: if its
 * destination is public, its source needs the same entry. The test will say
 * so.
 *
 * NO `has` CLAUSE, deliberately, unlike `MCP_REWRITES` above. Those are scoped
 * to the MCP host because they are that host's whole reason to exist. These
 * describe the API a model reaches on `convertlyft.example`, so they answer
 * wherever the app answers — including localhost, where there is no subdomain
 * at all.
 */
/**
 * CVL-357: the tag URL every snippet already loads, served by the config-
 * baking route. beforeFiles wins over the static public/tracker.js, so the
 * committed artifact stays (the CI drift gate's subject and the route's
 * template source) while the response is per-workspace when ?k= is given.
 * Its own table, NOT a DISTRIBUTION_REWRITES entry: gate 362 pins that list
 * as exactly the model-facing documents, and the tag is not one.
 */
export const TRACKER_REWRITES = [{ source: '/tracker.js', destination: '/api/public/tracker' }];

export const DISTRIBUTION_REWRITES = [
  { source: '/llms.txt', destination: '/api/public/llms' },
  { source: '/llms-full.txt', destination: '/api/public/llms-full' },
  { source: '/.well-known/convertlyft-capabilities.json', destination: '/api/public/capabilities' },
];

const nextConfig: NextConfig = {
  transpilePackages: ['@convertlyft/db', '@convertlyft/test-fixtures', '@convertlyft/tracker'],
  // CVL-357: the serve route templates from the committed artifact — the
  // file must ride into the function bundle or production throws on read.
  outputFileTracingIncludes: { '/api/public/tracker': ['./public/tracker.js'] },
  // Load the db drivers from node_modules at runtime — pglite passes URL
  // instances to real fs, which Next's bundled fs shim rejects.
  serverExternalPackages: ['@electric-sql/pglite', 'pg'],
  async rewrites() {
    // `beforeFiles`, not `afterFiles`: these must win before the filesystem is
    // consulted, so `/mcp` on the MCP host can never be shadowed by a page or
    // a static file that happens to share the path.
    //
    // CVL-189's entries come AFTER the MCP ones in the same list. Order is
    // load-bearing here even though the two sets cannot collide today: the MCP
    // entries carry a host `has` clause and would be skipped on the apex
    // anyway, and putting the host-scoped rules first keeps "the MCP host is
    // decided before anything else" true for the next rule anyone adds.
    return { beforeFiles: [...MCP_REWRITES, ...DISTRIBUTION_REWRITES, ...TRACKER_REWRITES], afterFiles: [], fallback: [] };
  },
  async headers() {
    return [
      {
        // Static client tracker: cacheable, but revalidate so deploys roll out.
        source: '/tracker.js',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=3600, must-revalidate' }],
      },
      {
        // CVL-189 — every API response says which contract answered it.
        //
        // HERE RATHER THAN IN `middleware.ts`, for two reasons: that file is
        // the Basic-auth wall and it SHORT-CIRCUITS, so a 401 from the wall
        // would carry no version at all; and a static header costs nothing per
        // request while the wall already runs on every one.
        //
        // The value is a build-time constant, so a deployed response naming a
        // version is naming the version that was deployed — which is the only
        // claim it could honestly make.
        source: '/api/:path*',
        headers: [{ key: 'Convertlyft-API-Version', value: API_VERSION }],
      },
    ];
  },
};

export default nextConfig;
