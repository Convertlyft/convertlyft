import { redirectToTool } from '../../../lib/tool-route';

/**
 * GET /api/whoami — a spec-declared mirror of `cvl_whoami`. Measured 404 on
 * production 2026-09-02. A bearer caller is sent to `/api/tools/cvl_whoami`,
 * the one REST door for catalogue reads (lib/tool-route.ts); there is no
 * session shape at this path, so a cookie caller gets the same pointer.
 */
export async function GET(req: Request): Promise<Response> {
  return redirectToTool(req, 'cvl_whoami');
}
