import { redirectToTool } from '../../../../lib/tool-route';

/**
 * GET /api/reports/funnel — the REST twin of `cvl_funnel_report` (the Funnels page count; Agent Surface S8).
 * A caller is sent to `/api/tools/cvl_funnel_report`, the one REST door for catalogue
 * reads (lib/tool-route.ts), query intact. There is no session shape at this
 * path, so a cookie caller gets the same pointer.
 */
export async function GET(req: Request): Promise<Response> {
  return redirectToTool(req, 'cvl_funnel_report');
}
