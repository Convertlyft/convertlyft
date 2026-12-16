import { API_VERSION } from '../api-version';
import { protectedResourceMetadata } from './resource';

/**
 * The RFC 9728 document as an HTTP response, shared by the bare well-known
 * path and its RFC 9728 §3.1 path-inserted variant (CVL-180).
 *
 * One function, because the two routes are the same document at two URLs and
 * the failure mode of writing it twice is the two drifting — a client that
 * tried the other path would then discover a different server.
 */
/** S2 / P8 — read-only discovery documents carry nothing private: any origin may read them. */
export const PUBLIC_CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, OPTIONS',
  'access-control-allow-headers': 'mcp-protocol-version',
  'access-control-max-age': '86400',
} as const;

export function metadataOptions(_req?: Request): Response {
  return new Response(null, { status: 204, headers: PUBLIC_CORS });
}

export function metadataResponse(_req?: Request, workspaceId?: string | null): Response {
  return Response.json(protectedResourceMetadata(workspaceId), {
    headers: {
      ...PUBLIC_CORS,
      // Discovery is read once per client session and the answer only moves
      // when the host does. Public because it carries nothing private.
      'cache-control': 'public, max-age=3600, must-revalidate',
      // CVL-323. Served on the MCP host at `/.well-known/...`, which
      // `next.config`'s `/api/:path*` header rule does not match — the same
      // gap the transport had, on the document that describes it.
      'Convertlyft-API-Version': API_VERSION,
    },
  });
}
