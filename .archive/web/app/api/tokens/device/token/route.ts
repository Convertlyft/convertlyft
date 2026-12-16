import { getDb, pollDeviceCode } from '@convertlyft/db';

/**
 * POST /api/tokens/device/token — RFC 8628 step 3 (CVL-175). Unauthenticated:
 * `device_code` IS the credential this call proves possession of.
 *
 * Response shapes follow RFC 8628 §3.5's error vocabulary so an off-the-shelf
 * device-flow client needs no product-specific branch.
 */
export async function POST(req: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: 'invalid_request' }, { status: 400 });
  }
  const { device_code, client_id } = (body ?? {}) as { device_code?: unknown; client_id?: unknown };
  if (typeof device_code !== 'string' || device_code === '' || typeof client_id !== 'string' || client_id === '') {
    return Response.json({ error: 'invalid_request' }, { status: 400 });
  }

  const db = await getDb();
  const result = await pollDeviceCode(db.rawDriver(), device_code, client_id);

  switch (result.kind) {
    case 'authorization_pending':
      return Response.json({ error: 'authorization_pending', interval: result.interval }, { status: 400 });
    case 'slow_down':
      return Response.json({ error: 'slow_down', interval: result.interval }, { status: 400 });
    case 'access_denied':
      return Response.json({ error: 'access_denied' }, { status: 400 });
    case 'expired_token':
      return Response.json({ error: 'expired_token' }, { status: 400 });
    case 'invalid_grant':
      return Response.json({ error: 'invalid_grant' }, { status: 400 });
    case 'ok':
      return Response.json(
        { access_token: result.token, token_type: 'bearer', scope: result.scopes.join(' ') },
        { status: 200 },
      );
  }
}
