import { getDb } from '@convertlyft/db';
import { composeErrors } from '../../../../lib/composers/errors';
import { archivedResponse, resolveReportScope } from '../../../../lib/report-scope';

/**
 * GET /api/reports/errors — the Errors section (CVL-69 / S6): grouped issues,
 * crash-free rate, and symbolicated stacks.
 *
 * Crash-free% is `kpiTotals`, the SAME function and therefore the same
 * population as S4's KPI tile: 100% - (sessions with >=1 error event / total
 * sessions). Two implementations of one rate is how the Overview and this
 * section end up disagreeing about whether the site is healthy.
 *
 * S4 fixed a fabrication where the tile was SELECTED on all error events but
 * RATED on session-bearing ones, so a session-less server error printed
 * "100.0% crash-free" over a range that provably contained an error. This
 * section's tile is fixed by the draft and cannot swap itself out, so it
 * carries the gap explicitly: a 100% rate with session-less errors in range
 * reports state 'unmeasurable', and the view names what it could not see.
 *
 * Titles render exactly as the ingest stored them — `type: message`
 * fingerprints. A humanizer is explicitly out of scope this epic (PRD A5).
 *
 * `issues` is the RENDERED list and is capped; `totals` is computed
 * independently over the full grouped set (see `issueTallies`), so the tiles
 * keep counting past the cap instead of freezing at it.
 *
 * Auth: the reader model — member -> 200, cross-tenant -> 403.
 *
 * CVL-182: the shaping moved to `lib/composers/errors.ts` so the MCP tool
 * answering this same question reads one implementation rather than repeating
 * the crash-free arithmetic, the `site_wide` rule and the symbolication. That
 * is CVL-181's law, and `361-composer-parity` is what enforces it per tool.
 */
export async function GET(req: Request): Promise<Response> {
  const resolved = await resolveReportScope(req, ['issues:read', 'sessions:read']);
  if (!resolved.ok) return resolved.response;
  try {
    return Response.json(await composeErrors(await getDb(), resolved.scope));
  } catch (err) {
    // CVL-582 S17c GATE 8: a comparison window over an archived month is the scope's 400, in its own sentence.
    return archivedResponse(err);
  }
}
