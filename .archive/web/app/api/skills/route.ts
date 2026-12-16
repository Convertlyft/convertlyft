import { API_VERSION } from '../../../lib/api-version';
import { SKILLS_SOURCE, skillIndex } from '../../../lib/mcp/skills';

/**
 * GET /api/skills — backlog 20: the Convertlyft skills by name, for a REST
 * caller. The same pinned copy the MCP door serves as `cvl_skills_list` and
 * `convertlyft://skills/` resources. No workspace data, so no credential.
 */
export async function GET(): Promise<Response> {
  return Response.json(
    { skills: skillIndex(), read: '/api/skills/{name}', source: SKILLS_SOURCE },
    { headers: { 'cache-control': 'public, max-age=3600, must-revalidate', 'access-control-allow-origin': '*', 'Convertlyft-API-Version': API_VERSION } },
  );
}
