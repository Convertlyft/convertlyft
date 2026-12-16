import { metadataOptions, metadataResponse } from '../../../../../lib/mcp/metadata-response';

/**
 * GET /.well-known/oauth-protected-resource/mcp (CVL-180).
 *
 * RFC 9728 §3.1's path-INSERTED URL for the resource `https://<host>/mcp`,
 * which is the form the spec actually specifies and the form the 401 challenge
 * points at. The bare sibling exists because clients in the wild try that one
 * first; `lib/mcp-client.ts` measured exactly this split against Meta's live
 * server, where only one of the two forms answers.
 *
 * Identical document, deliberately: this host serves one resource, so there is
 * no second thing for the bare path to describe.
 */
export function GET(req?: Request): Response {
  return metadataResponse(req);
}

export const OPTIONS = metadataOptions;
