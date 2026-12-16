import { API_SCOPES } from '@convertlyft/db';
import { API_VERSION, changelogDocument } from '../../../../lib/api-version';
import { capabilityManifest } from '../../../../lib/distribution';
import { etagged, headOf } from '../../../../lib/etag';
import { canonicalResource } from '../../../../lib/mcp/resource';
import { SPEC_REVISION } from '../../../../lib/mcp/transport';
// THE LIVE CATALOGUE, NOT THIS DIRECTORY'S COPY OF IT.
//
// Measured on production 2026-09-01: the manifest advertised 19 tools while the
// server dispatched on 28 — it was missing every reading added since apps/web
// was archived, `cvl_dead_clicks` among them, which had been live for a day.
// The cause is that `.archive/web/lib/mcp/registry` is the OLD Next app's own
// registry, frozen at the archive migration, and this route is the one file
// still reading it.
//
// A manifest that says "every list in it is derived" while deriving from a
// snapshot is worse than one that says nothing, because a program believes it.
// So it reads the catalogue the MCP door actually serves.
//
// CORRECTED 2026-09-01, measured on the live door: `/api/mcp` on production
// dispatched on the archived registry (nineteen tools) while this route,
// reading `apps/mcp-server/lib/catalogue`, advertised twenty-eight — so the
// fix above had the manifest promising `cvl_ask` on a door that answered
// `no tool named cvl_ask`. `publishedTools()` is what `visibleTools` resolves
// from now: the archived nineteen plus the catalogue bridge. One list, the
// door's own.
import { publishedTools } from '../../../../lib/mcp/registry';

/**
 * GET /api/public/capabilities — served at
 * `/.well-known/convertlyft-capabilities.json` (CVL-189).
 *
 * The machine manifest: which endpoints exist, what scopes each demands, what
 * the MCP door speaks, and what changed at this version. Unauthenticated on
 * purpose — a model deciding whether to spend turns here must be able to read
 * it before it has a credential, and none of it is a secret.
 *
 * EVERY LIST IN IT IS DERIVED. Endpoints come from `PAT_ROUTES`, scopes from
 * `API_SCOPES`, tools from the MCP registry, the revision from the transport's
 * own constant. A manifest with its own copy of any of those is a manifest
 * that is wrong the first time one of them moves, and it would be wrong
 * silently — which is worse than absent, because a program would believe it.
 */
export async function GET(req?: Request): Promise<Response> {
  const manifest = capabilityManifest({
    tools: publishedTools().map((t) => ({
      name: t.name,
      title: t.title,
      scopes: t.scopes,
    })),
    mcpSpecRevision: SPEC_REVISION,
    mcpEndpoint: canonicalResource(),
    scopes: API_SCOPES,
    changelog: changelogDocument().changelog,
  });
  // S12: ETag / 304 (lib/etag.ts).
  return etagged(req, JSON.stringify(manifest), {
    'content-type': 'application/json',
    'cache-control': 'public, max-age=3600, must-revalidate',
    'Convertlyft-API-Version': API_VERSION,
  });
}

/** HEAD: the same headers (ETag, 304 on If-None-Match), no body. */
export const HEAD = headOf(GET);
