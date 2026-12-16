import { redirectToTool } from '../../../../lib/tool-route';

/**
 * GET /api/todos/{id} — the spec-declared mirror of `cvl_todo_detail` (CVL-388 S9). The id in the
 * path rides on as `todo_id`, and the caller is sent to `/api/tools/cvl_todo_detail` like every
 * other mirror (lib/tool-route.ts). Marking one is POST /api/tools/cvl_todo_mark (board:write).
 */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const url = new URL(req.url);
  url.searchParams.set('todo_id', id);
  return redirectToTool(new Request(url, req), 'cvl_todo_detail');
}
