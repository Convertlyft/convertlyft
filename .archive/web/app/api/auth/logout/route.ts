import { clearAccountCookieHeader, clearLegacyAccountCookieHeader, clearRefreshCookieHeader, readAccountToken } from '../../../../lib/account';
import { getAuthProvider } from '../../../../lib/auth-provider';
import { assertSameOrigin } from '../../../../lib/same-origin';
import { clearSessionCookieHeader } from '../../../../lib/session';

/**
 * POST /api/auth/logout — expire both auth cookies and best-effort revoke
 * the Supabase session. Same-origin guarded (state-changing, cookie-auth).
 * Always 200: logging out an already-logged-out browser is fine.
 */
export async function POST(req: Request): Promise<Response> {
  const csrf = assertSameOrigin(req);
  if (csrf) return csrf;

  const token = readAccountToken(req);
  if (token) {
    await getAuthProvider().signOut(token);
  }

  const headers = new Headers();
  headers.append('set-cookie', clearAccountCookieHeader());
  headers.append('set-cookie', clearRefreshCookieHeader()); // CVL-618
  headers.append('set-cookie', clearLegacyAccountCookieHeader());
  headers.append('set-cookie', clearSessionCookieHeader());
  return Response.json({ ok: true }, { status: 200, headers });
}
