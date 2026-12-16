import { redirectToTool } from '../../../lib/tool-route';

/**
 * GET /api/todos — the spec-declared mirror of `cvl_todos_list` (CVL-388 S9). A caller is sent to
 * `/api/tools/cvl_todos_list`, query intact (?tab=, ?area=), the one REST door for catalogue reads
 * (lib/tool-route.ts). The room reads its to-dos through the connect service, so there is no session
 * shape at this path and a cookie caller gets the same pointer.
 */
export async function GET(req: Request): Promise<Response> {
  return redirectToTool(req, 'cvl_todos_list');
}
