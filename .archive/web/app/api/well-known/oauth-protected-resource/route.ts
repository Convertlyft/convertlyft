import { metadataOptions, metadataResponse } from '../../../../lib/mcp/metadata-response';

/**
 * GET /.well-known/oauth-protected-resource (CVL-180).
 *
 * RFC 9728 protected resource metadata, reached on the MCP host through the
 * host-scoped `beforeFiles` rewrite in `next.config.ts`. Implemented under
 * `app/api/well-known/` rather than `app/.well-known/` because a leading-dot
 * route segment is a fight with the framework for no benefit — the design
 * record says so and the rewrite is what makes the dotted path real.
 *
 * No credential. That is the point of it: this is what a client reads AFTER
 * the 401 and BEFORE it has anything to present.
 */
export function GET(req?: Request): Response {
  return metadataResponse(req);
}

export const OPTIONS = metadataOptions;
