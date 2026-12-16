/**
 * GET /api/crawl/{id}/page?url= — one crawled page: Markdown of its main
 * content, headings and links (reports:read). With ?screenshot=1 the answer is
 * the page as a browser draws it, image/jpeg.
 */
import { serveCrawlTool } from '../../../../../lib/crawl-route';
import { resolvePrincipal } from '../../../../../lib/principal';
import { authErrorResponse } from '../../../../../lib/auth';

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const url = new URL(req.url);
  // The seam, for the allowlist walk (213); serveCrawlTool resolves it again.
  const gate = await resolvePrincipal(req, url, ['reports:read']);
  if (!gate.ok) return authErrorResponse(gate);
  const screenshot = url.searchParams.get('screenshot') === '1' || url.searchParams.get('screenshot') === 'true';
  const out = await serveCrawlTool(req, 'cvl_crawl_page', { crawl_id: id, url: url.searchParams.get('url') ?? '', screenshot });
  if ('response' in out) return out.response;
  if (screenshot) {
    const shot = out.payload.screenshot as { mime_type?: string; data_base64?: string } | undefined;
    if (!shot?.data_base64) return Response.json({ error: 'the page could not be shot', code: 'screenshot_failed' }, { status: 503 });
    return new Response(Buffer.from(shot.data_base64, 'base64'), {
      headers: { 'content-type': shot.mime_type ?? 'image/jpeg', 'cache-control': 'no-store' },
    });
  }
  return Response.json(out.payload, { headers: { 'cache-control': 'no-store' } });
}
