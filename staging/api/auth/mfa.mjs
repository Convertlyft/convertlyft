import { readAccount, readAccountToken, sessionCookieHeaders } from '../_lib/account.mjs';
import { renewSession } from '../_lib/session-renew.mjs';
import { readJsonBody } from '../_lib/admin-guard.mjs';
import { enrollTotp, listFactors, tokenClaims, unenrollFactor, verifyTotp } from '../_lib/admin-gotrue.mjs';
import { gatePool } from '../_lib/gate.mjs';
import { oauthEnv, oauthFetch } from '../_lib/oauth.mjs';
import { assertSameOrigin } from '../_lib/require-session.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * /api/auth/mfa — customer two-step sign-in (H7, docs/design/SPEED-SCALE-BUILD.md).
 * Supabase TOTP, through GoTrue with the person's own session token.
 *
 *   GET                                -> { enrolled, aal, recovery_codes_left }
 *   POST { step: 'enroll' }            -> { factor_id, qr_code, secret }
 *   POST { step: 'verify', code, factor_id? }
 *        confirms a new authenticator or passes the second factor; the account
 *        cookie is replaced with the aal2 session GoTrue returns. The first
 *        confirmation also returns ten recovery codes, shown once.
 *   POST { step: 'recover', code }     -> { ok }
 *        spends a recovery code: the authenticator is removed (service role) so
 *        the person can set a new one up. It never grants aal2 by itself.
 *   POST { step: 'regenerate' }        -> { recovery_codes }
 *        ten new codes, replacing any left. Needs this sign-in confirmed (aal2):
 *        an authenticator set up on the admin host has none until then.
 *   POST { step: 'disable' }           -> { ok }
 *        removes the authenticator and every code. Needs aal2 too.
 *
 * Owners need aal2 to change the team or API tokens (never billing, Q34) (packages/db mfa.ts);
 * everyone else may turn it on.
 */

const VERIFY_PER_MINUTE = 5;
const g = globalThis;
const LIB_KEY = '__cvlMfaLibForTesting__';

/** Test seam: the recovery-code store (vendor/db/mfa-recovery.mjs on Vercel). */
export function setMfaLibForTesting(lib) {
  if (lib) g[LIB_KEY] = lib;
  else delete g[LIB_KEY];
}

async function lib() {
  return g[LIB_KEY] ?? (await import('../../vendor/db/mfa-recovery.mjs'));
}

/** The pool as the db helpers expect it: query -> rows, exec -> nothing. */
function driver() {
  const pool = gatePool();
  if (!pool) return null;
  return {
    query: async (sql, params) => (await pool.query(sql, params)).rows,
    exec: async (sql, params) => {
      await pool.query(sql, params);
    },
  };
}

/** Per-person attempts a minute, in the shared api_quota table. Fails closed. */
async function overLimit(db, userId) {
  try {
    const [row] = await db.query(
      `insert into api_quota (credential, scope, bucket, bucket_start, count)
       values ($1, '', 'minute', date_trunc('minute', now()), 1)
       on conflict (credential, scope, bucket, bucket_start) do update set count = api_quota.count + 1
       returning count`,
      [`mfa-verify:${userId}`],
    );
    return Number(row?.count ?? 0) > VERIFY_PER_MINUTE;
  } catch {
    return true;
  }
}

/** Remove one factor with the service role — the recovery path, where the session is only aal1. */
async function adminDeleteFactor(userId, factorId) {
  const env = oauthEnv();
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!env || !key) return false;
  try {
    const res = await oauthFetch()(
      `${env.supabaseUrl}/auth/v1/admin/users/${encodeURIComponent(userId)}/factors/${encodeURIComponent(factorId)}`,
      { method: 'DELETE', headers: { apikey: key, authorization: `Bearer ${key}` } },
    );
    return res.ok;
  } catch {
    return false;
  }
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('allow', 'GET, POST');
    return json(res, 405, { error: 'method not allowed' });
  }
  if (req.method === 'POST') {
    const csrf = assertSameOrigin(req);
    if (csrf) return json(res, csrf.status, { error: csrf.error });
  }
  await renewSession(req, res); // CVL-618
  const account = await readAccount(req);
  const token = readAccountToken(req);
  if (!account || !token) return json(res, 401, { error: 'unauthenticated' });
  const db = driver();
  if (!db) return json(res, 503, { error: 'unavailable' });

  const factors = await listFactors(token);
  if (!factors) return json(res, 502, { error: 'auth_unreachable' });
  const totp = factors.filter((f) => f.type === 'totp');
  const verified = totp.filter((f) => f.status === 'verified');
  const codes = await lib();

  if (req.method === 'GET') {
    return json(res, 200, {
      enrolled: verified.length > 0,
      aal: tokenClaims(token).aal ?? null,
      recovery_codes_left: await codes.recoveryCodesLeft(db, account.userId),
    });
  }

  const body = (await readJsonBody(req)) ?? {};

  if (body.step === 'enroll') {
    if (verified.length > 0) return json(res, 409, { error: 'already_enrolled' });
    // An abandoned set-up leaves an unverified factor behind; clear it first.
    for (const f of totp) await unenrollFactor(token, f.id);
    const enrolled = await enrollTotp(token, 'Convertlyft');
    if (!enrolled) return json(res, 502, { error: 'enroll_failed' });
    return json(res, 200, { factor_id: enrolled.factorId, qr_code: enrolled.qrCode, secret: enrolled.secret });
  }

  // CUSTOMER-2FA-AUDIT slice 3: both need the code typed during THIS sign-in,
  // the same aal2 the gated changes need, so a stolen aal1 cookie can neither
  // read fresh codes nor switch the second factor off.
  if (body.step === 'regenerate' || body.step === 'disable') {
    if (verified.length === 0) return json(res, 409, { error: 'not_enrolled' });
    if (tokenClaims(token).aal !== 'aal2') return json(res, 403, { error: 'mfa_required' });
    if (body.step === 'regenerate') {
      return json(res, 200, { recovery_codes: await codes.issueRecoveryCodes(db, account.userId) });
    }
    for (const f of totp) {
      if (!(await unenrollFactor(token, f.id))) return json(res, 502, { error: 'disable_failed' });
    }
    await db.exec('delete from mfa_recovery_codes where user_id = $1', [account.userId]);
    return json(res, 200, { ok: true });
  }

  if (body.step === 'verify' || body.step === 'recover') {
    const code = String(body.code ?? '').trim();
    if (await overLimit(db, account.userId)) return json(res, 429, { error: 'rate_limited' });

    if (body.step === 'recover') {
      if (!(await codes.spendRecoveryCode(db, account.userId, code))) return json(res, 400, { error: 'bad_code' });
      for (const f of verified) {
        if (!(await adminDeleteFactor(account.userId, f.id))) return json(res, 502, { error: 'recover_failed' });
      }
      await db.exec('delete from mfa_recovery_codes where user_id = $1', [account.userId]);
      return json(res, 200, { ok: true });
    }

    const digits = code.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(digits)) return json(res, 400, { error: 'bad_code' });
    const pending = totp.find((f) => f.id === body.factor_id && f.status !== 'verified');
    const factorId = pending?.id ?? verified[0]?.id;
    if (!factorId) return json(res, 409, { error: 'not_enrolled' });
    const result = await verifyTotp(token, factorId, digits);
    if (!result.ok) return json(res, result.status === 422 || result.status === 400 ? 400 : 502, { error: 'bad_code' });
    const out = { ok: true, aal: result.aal };
    if (pending) out.recovery_codes = await codes.issueRecoveryCodes(db, account.userId);
    // CVL-618: the aal2 pair is kept like any sign-in's, both cookies for 30 days.
    return json(res, 200, out, { 'set-cookie': sessionCookieHeaders(result.tokens.accessToken, result.tokens.refreshToken) });
  }

  return json(res, 400, { error: 'unknown_step' });
}
