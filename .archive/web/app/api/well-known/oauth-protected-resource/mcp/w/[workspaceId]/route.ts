import { metadataOptions, metadataResponse } from '../../../../../../../lib/mcp/metadata-response';

/**
 * Agent Surface S2 / P6 — the workspace-pinned MCP URL (`/mcp/w/<uuid>`) is a
 * resource of its own, so it gets its own RFC 9728 document, and the pinned
 * door's 401 points here. Only a UUID is a workspace; anything else is 404.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(req: Request, { params }: { params: Promise<{ workspaceId: string }> }): Promise<Response> {
  const { workspaceId } = await params;
  if (!UUID.test(workspaceId)) return Response.json({ error: 'not a workspace address', code: 'not_found' }, { status: 404 });
  return metadataResponse(req, workspaceId.toLowerCase());
}

export const OPTIONS = metadataOptions;
