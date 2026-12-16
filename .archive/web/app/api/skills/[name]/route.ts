import { API_VERSION } from '../../../../lib/api-version';
import { readSkillFile } from '../../../../lib/mcp/skills';

/**
 * GET /api/skills/{name} — backlog 20: one skill's SKILL.md, or a reference
 * file with `?file=references/x.md`, or one playbook section with `?section=PB-…` (CVL-388 S11). The same text as `cvl_skill_read`.
 */
export async function GET(req: Request, { params }: { params: Promise<{ name: string }> }): Promise<Response> {
  const { name } = await params;
  const file = new URL(req.url).searchParams.get('file') || undefined;
  const read = readSkillFile(name, file, new URL(req.url).searchParams.get('section') || undefined);
  const headers = { 'access-control-allow-origin': '*', 'Convertlyft-API-Version': API_VERSION };
  if (!read.ok) return Response.json({ error: read.message, code: read.code }, { status: 404, headers });
  const { ok: _ok, ...body } = read;
  return Response.json(body, { headers: { ...headers, 'cache-control': 'public, max-age=3600, must-revalidate' } });
}
