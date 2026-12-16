import { getDb } from '@convertlyft/db';
import { composeBehavior } from '../../../../lib/composers/behavior';
import { BadCursor } from '../../../../../../apps/mcp-server/lib/paging';
import { resolveReportScope } from '../../../../lib/report-scope';

/**
 * GET /api/reports/behavior — the Funnel & behavior section (CVL-68 / S5):
 * top pages by engagement and scroll depth, rage clicks, dead clicks, and the
 * form start-vs-submit funnel.
 *
 * Rage and dead clicks are classified at READ TIME from click rows the tracker
 * already stores, on the PRD's pinned constants (>= 3 clicks on one target
 * within 1s; a click with no captured event in the same session within 1s).
 * The tracker is frozen this epic — nothing here asked it for a new event.
 *
 * The thresholds ride along in the payload so the view can say in plain words
 * what it counted without keeping a second copy of the numbers.
 *
 * CVL-182 — the shaping moved to `composers/behavior.ts` when
 * `cvl_behavior_report` became the second door onto it. This handler is the
 * scope resolution and nothing else, which is what makes the two doors compare.
 *
 * Auth: the reader model (secret_key OR an account that is a member of the
 * session workspace) — member -> 200, cross-tenant -> 403.
 */
export async function GET(req: Request): Promise<Response> {
  const resolved = await resolveReportScope(req, 'sessions:read');
  if (!resolved.ok) return resolved.response;
  // MCP/API backlog 7: the same paging the tool takes, as query parameters.
  const q = new URL(req.url).searchParams;
  const limit = q.get('limit');
  const cursor = (k: string) => q.get(k) ?? undefined;
  try {
    return Response.json(
      await composeBehavior(await getDb(), resolved.scope, {
        limit: limit !== null && /^\d{1,4}$/.test(limit) ? Number(limit) : undefined,
        pages_cursor: cursor('pages_cursor'),
        rage_clicks_cursor: cursor('rage_clicks_cursor'),
        dead_clicks_cursor: cursor('dead_clicks_cursor'),
      }),
    );
  } catch (error) {
    if (!(error instanceof BadCursor)) throw error;
    return Response.json({ error: 'a cursor is the next_cursor an earlier answer gave, unchanged', code: 'bad_cursor' }, { status: 400 });
  }
}
