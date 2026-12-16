import { FLAG_REASON_MAX, flagApiToken, getDb, isUuid } from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../../lib/auth';
import { assertSameOrigin } from '../../../../../lib/same-origin';

/**
 * POST /api/tokens/[id]/flag — the 2am path, after revoke moved to `owner`.
 *
 * WHY THIS EXISTS. `DELETE /api/tokens/[id]` used to accept `member`, and its
 * docblock said why: "a teammate who spots a leaked token at 2am should not
 * have to find the owner." Owner decision 2026-08-27 made `member` strictly
 * read-only, which is the right rule and which took that path away. This is the
 * replacement: the teammate can still act immediately, and what they produce is
 * a RECORD rather than a revocation.
 *
 * `member`, and that is the whole design. A flag changes nothing a credential
 * can do — `verifyApiToken` reads `revoked_at` and `expires_at` and neither of
 * them moves here, so a flagged token keeps working until an owner decides.
 * Anything stronger would be revoke wearing a different name, and the role rule
 * would be back to being a list of exceptions.
 *
 * Cross-tenant: `flagApiToken` keys on (id, workspace_id) exactly as
 * `revokeApiToken` does, so another workspace's token id is `not_found` — the
 * same answer an id that never existed gets, and for the same anti-oracle
 * reason spelled out on the DELETE above.
 *
 * Cookie-authenticated state change, so it carries the CSRF guard every other
 * one carries (68-csrf-coverage.test.ts). Note that `assertSameOrigin` fails
 * OPEN when neither `Origin` nor `Sec-Fetch-Site` is present — it is CSRF
 * protection and not authorization, and the role check below is what actually
 * decides.
 *
 * WHAT IS NOT HERE. The owner is not PUSHED anything: the flag lands on the
 * token row and surfaces in `GET /api/tokens`, which is the surface that offers
 * revoke. There is no transactional channel to push it down that would not have
 * to be invented — `EmailProvider` requires an `unsubscribeUrl` because it was
 * built for the briefing, and a security warning must not be unsubscribable;
 * the alert lane delivers inside that same once-a-day briefing; Telegram is
 * linked per workspace, not per owner, and lives in another service. Naming
 * that gap here rather than half-building a channel: see the Phase 2 report.
 */
export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'invalid JSON body' }, { status: 400 });
  }
  const { reason } = (body ?? {}) as { reason?: unknown };
  if (typeof reason !== 'string') {
    return Response.json(
      { error: 'reason is required — say what you saw, so the owner can act on it' },
      { status: 400 },
    );
  }

  const { id } = await ctx.params;
  // Same guard as the DELETE: a non-uuid never reaches the `uuid` column, so it
  // is the 404 it means rather than a driver error.
  if (!isUuid(id)) return Response.json({ error: 'token not found' }, { status: 404 });

  const driver = (await getDb()).rawDriver();
  let result;
  try {
    result = await flagApiToken(driver, {
      workspaceId: authz.workspaceId,
      id,
      flaggedBy: authz.account.userId,
      reason,
    });
  } catch (error) {
    // The two shape refusals `flagApiToken` throws — empty reason, over
    // FLAG_REASON_MAX. Its messages are written for a human and carry nothing
    // but the caller's own input bounds.
    return Response.json({ error: (error as Error).message }, { status: 400 });
  }
  if (!result.ok) return Response.json({ error: 'token not found' }, { status: 404 });

  return Response.json({
    flagged: true,
    already_flagged: result.alreadyFlagged,
    flagged_at: result.flaggedAt,
    reason_max: FLAG_REASON_MAX,
  });
}
