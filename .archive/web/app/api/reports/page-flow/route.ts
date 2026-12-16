import { redirectToTool } from '../../../../lib/tool-route';

/**
 * GET /api/reports/page-flow — the REST twin of `cvl_paths` (the Paths page read; Agent Surface S8).
 * A caller is sent to `/api/tools/cvl_paths`, the one REST door for catalogue
 * reads (lib/tool-route.ts), query intact. There is no session shape at this
 * path, so a cookie caller gets the same pointer.
 */
export async function GET(req: Request): Promise<Response> {
  return redirectToTool(req, 'cvl_paths');
}
