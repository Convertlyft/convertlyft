import { getPublicFunnelPayload } from '../../../../../lib/public-funnel';

/**
 * GET /api/public/funnel/[token] — public aggregate report. No auth: the
 * token IS the credential. Unknown or revoked token -> 403 with the same
 * message (no existence distinction). Serves AGGREGATED stage metrics only.
 *
 * CVL-257 — NO PRODUCTION CALLER, and CVL-262 is the ticket that answers it.
 * NOBODY IS EVER GIVEN THIS ADDRESS: the share flow hands out `/f/{token}`,
 * the page (`api/funnels/[id]/public-token/route.ts:45,72` return
 * `public_url: '/f/' + token`), and that page is a server component calling
 * `getPublicFunnelPayload` directly. So this route is either a deliberate
 * embed contract — in which case it belongs in `docs/API.md`, where it is not
 * — or it is what the first draft used. Publishing an unauthenticated JSON
 * endpoint as supported, and deleting a URL a customer may have embedded, are
 * both the owner's call rather than a lane's.
 */
export async function GET(
  _req: Request,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;
  const payload = await getPublicFunnelPayload(token);
  if (!payload) {
    return Response.json({ error: 'this link is not active' }, { status: 403 });
  }
  return Response.json(payload);
}
