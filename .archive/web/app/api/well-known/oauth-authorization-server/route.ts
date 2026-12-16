/**
 * RFC 8414 metadata for the OAuth door (lib/oauth-door.ts), served at
 * /.well-known/oauth-authorization-server on the app origin and, for clients
 * that look there first, on the MCP host. The issuer is the app origin either
 * way: that is where the endpoints are.
 */
import { authorizationServerMetadata } from '../../../../../../apps/mcp-server/lib/oauth/metadata';
import { authorizationServerOrigin } from '../../../../lib/mcp/resource';
import { PUBLIC_CORS, metadataOptions } from '../../../../lib/mcp/metadata-response';

export function GET(): Response {
  return Response.json(authorizationServerMetadata(authorizationServerOrigin()), {
    headers: { 'cache-control': 'public, max-age=3600, must-revalidate', ...PUBLIC_CORS },
  });
}

/** Agent Surface S2 / P8: a read-only discovery document, readable from any origin. */
export const OPTIONS = metadataOptions;
