// FIRST, and the order is load-bearing: `lib/openapi.ts` reaches the registry
// through `principal` -> `mcp/resource`, the entry order every other door uses.
// Importing `mcp/registry` first starts the cycle from the other end, and
// `mcp/resource` calls `publishedTools()` before the registry has finished
// loading ("Cannot access 'extended' before initialization").
import { openApiDocument } from '../../../../lib/openapi';
import { API_VERSION } from '../../../../lib/api-version';
import { etagged, headOf } from '../../../../lib/etag';
import { publishedTools } from '../../../../lib/mcp/registry';

/**
 * GET /api/public/openapi — served at `/openapi.json` (Agent Surface S12, D32).
 *
 * Generated from the same tool list the MCP door and the capabilities manifest
 * read (`publishedTools()`), never written by hand; `lib/openapi.ts` says how.
 * Public and unauthenticated like the manifest, and `access-control-allow-origin: *`
 * so a browser-side client or a docs viewer on another origin can load it.
 * ETag / 304 like the other public documents.
 */
export async function GET(req?: Request): Promise<Response> {
  return etagged(req, JSON.stringify(openApiDocument(publishedTools())), {
    'content-type': 'application/json',
    'cache-control': 'public, max-age=3600, must-revalidate',
    'access-control-allow-origin': '*',
    'Convertlyft-API-Version': API_VERSION,
  });
}

/** HEAD: the same headers (ETag, 304 on If-None-Match), no body. */
export const HEAD = headOf(GET);
