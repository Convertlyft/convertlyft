import { FREE_SCAN_PAGES } from '../../db/src/free-scan';
import type { ToolSpec } from './spec';

/**
 * THE NO-ACCOUNT DOOR (Agent Surface S5 — D6, D7, P14).
 *
 * Four tools anyone may call on the MCP door with no token: a free SEO scan of
 * a public site, its result, the agent-readiness view of the same crawl, and a
 * search of the public docs. Signed-in callers may use them too.
 *
 * CLASS `read`, chosen on purpose. A scan starts a crawl, but the crawl only
 * fetches public pages (robots.txt obeyed, FREE_SCAN_PAGES pages, no JavaScript run), it
 * changes nothing on any site, spends no credits and drafts nothing — it is the
 * free /seo-audit page asked by an AI instead of a person, and a finished scan
 * of the same site is reused for 24 hours. `openWorldHint` is true for the two
 * tools that can start a crawl (door-shape.ts `OPEN_WORLD`): they reach a site
 * we do not own. `_result` and the docs search only read.
 *
 * Spread onto the END of `SERVER_TOOL_SPECS` (append-only published order).
 * Implementations: `apps/mcp-server/lib/tools/public.ts`; the production door's
 * no-token path: `.archive/web/lib/mcp/public-door.ts`.
 */
const SCAN_LIMITS =
  'No account needed. Without one, the limits per address are 20 calls a minute and 200 a day, and 10,000 calls a day across everyone without an account (past one, HTTP 429 naming it, with Retry-After); and 25 new scans a day per address, or per workspace when signed in (a reused scan does not count). Past the scan limit the answer is an error naming it, with retry_after_seconds.';

const LIFETIME =
  'A scan_id stays readable for at least 24 hours (a finished scan of the same site is reused for 24 hours); the crawler may delete scans older than 30 days.';

export const PUBLIC_TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: 'cvl_public_seo_scan',
    title: 'SEO scan of any public site (no account needed)',
    description:
      `Scan a public website for SEO problems with the Convertlyft crawler: up to ${FREE_SCAN_PAGES} pages, robots.txt obeyed, no JavaScript run, nothing changed on the site. Waits up to about 45 seconds and returns the crawler's own summary: the score out of 100 with its four parts, how many critical issues, warnings and notes, the top 3 issues with up to 3 example pages each, the first fix, what this scan did not check, what AI agents could reach, and report_url — the full result on convertlyft.example/seo-audit. If the scan is still running at 45 seconds it returns {status: "running", scan_id}; call cvl_public_seo_scan_result with that scan_id. ${LIFETIME} ${SCAN_LIMITS}`,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', maxLength: 2048, description: 'The site to scan, like https://example.com or example.com. The scan starts at the home page.' },
      },
      required: ['url'],
    },
    class: 'read',
    surfaces: ['mcp'],
    scopes: [],
    keepFields: ['scan_id'],
    untrustedContent: true,
  },
  {
    name: 'cvl_public_seo_scan_result',
    title: 'The result of an SEO scan',
    description:
      `The result of a scan cvl_public_seo_scan started, by its scan_id. Same shape as that tool's answer; waits up to about 45 seconds if the scan is still running, then returns {status: "running", scan_id} again. Does not start a scan and does not count against the 25 scans a day. ${LIFETIME}`,
    inputSchema: {
      type: 'object',
      properties: {
        scan_id: { type: 'string', maxLength: 80, description: 'The scan_id cvl_public_seo_scan returned.' },
      },
      required: ['scan_id'],
    },
    class: 'read',
    surfaces: ['mcp'],
    scopes: [],
    untrustedContent: true,
  },
  {
    name: 'cvl_public_agent_readiness',
    title: 'Can AI agents use this site?',
    description:
      `What the scan found about AI agents on a public site: its agent-readiness level (L0 unreachable to L4 agent-native) with what holds it there, each AI crawler or assistant robots.txt lets in or not and what our request in its name got, whether llms.txt exists, and report_url — the full view on convertlyft.example/agent-readiness. Reads the same crawl as cvl_public_seo_scan, never a second one: pass the scan_id you already have, or a url (which starts or reuses that scan). Waits up to about 45 seconds. ${SCAN_LIMITS}`,
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', maxLength: 2048, description: 'The site, like https://example.com. Send this or scan_id.' },
        scan_id: { type: 'string', maxLength: 80, description: 'A scan_id from cvl_public_seo_scan. Send this or url.' },
      },
    },
    class: 'read',
    surfaces: ['mcp'],
    scopes: [],
    keepFields: ['scan_id'],
    untrustedContent: true,
  },
  {
    name: 'cvl_docs_search',
    title: 'Search the Convertlyft docs',
    description:
      'Search Convertlyft’s public documentation for agents — https://convertlyft.example/llms.txt and https://convertlyft.example/llms-full.txt (the API, the MCP door, dates, limits, worked examples). Returns the best-matching sections, quoted, each with where it came from. Plain word matching, not a summary. No account needed; same per-address limits as the other public tools.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', maxLength: 200, description: 'What to look for, like "rate limit" or "connect Claude".' },
      },
      required: ['query'],
    },
    class: 'read',
    surfaces: ['mcp'],
    scopes: [],
  },
];

/** The four names, for the door that lets them through with no token. */
export const PUBLIC_TOOL_NAMES: ReadonlySet<string> = new Set(PUBLIC_TOOL_SPECS.map((s) => s.name));
