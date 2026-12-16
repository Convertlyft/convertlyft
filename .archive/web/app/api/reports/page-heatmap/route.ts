import { redirectToTool } from '../../../../lib/tool-route';

/**
 * GET /api/reports/page-heatmap — the REST twin of `cvl_heatmap` (one page's
 * heatmap, as data and a picture; Agent Surface S7). A caller is sent to
 * `/api/tools/cvl_heatmap`, the one REST door for catalogue reads
 * (lib/tool-route.ts), query intact. There is no session shape at this path,
 * so a cookie caller gets the same pointer.
 */
export async function GET(req: Request): Promise<Response> {
  return redirectToTool(req, 'cvl_heatmap');
}
