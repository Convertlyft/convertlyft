/**
 * GET /api/crawl/{id} — where a crawl stands and a page of its rows
 * (reports:read). ?limit= ?offset= page the rows; ?format=jsonl answers one
 * JSON object per line: the crawl first, then each row.
 */
import { intParam, serveCrawlTool } from '../../../../lib/crawl-route';
import { resolvePrincipal } from '../../../../lib/principal';
import { authErrorResponse } from '../../../../lib/auth';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const url = new URL(req.url);
  // The seam, for the allowlist walk (213); serveCrawlTool resolves it again.
  const gate = await resolvePrincipal(req, url, ['reports:read']);
  if (!gate.ok) return authErrorResponse(gate);
  const args: Record<string, unknown> = { crawl_id: id };
  const limit = intParam(url, 'limit');
  const offset = intParam(url, 'offset');
  if (limit !== undefined) args.limit = limit;
  if (offset !== undefined) args.offset = offset;
  const out = await serveCrawlTool(req, 'cvl_crawl_status', args);
  if ('response' in out) return out.response;
  if (url.searchParams.get('format') === 'jsonl') {
    const { pages, ...crawl } = out.payload as { pages?: unknown[] } & Record<string, unknown>;
    const lines = [JSON.stringify({ type: 'crawl', ...crawl }), ...(pages ?? []).map((p) => JSON.stringify({ type: 'page', ...(p as object) }))];
    return new Response(`${lines.join('\n')}\n`, { headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store' } });
  }
  return Response.json(out.payload, { headers: { 'cache-control': 'no-store' } });
}
