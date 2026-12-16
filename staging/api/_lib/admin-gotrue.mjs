import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { oauthEnv, oauthFetch } from './oauth.mjs';
import { forwardedFor } from './gotrue-forwarded.mjs';

/**
 * The GoTrue calls the admin sign-in makes after the PKCE exchange: TOTP
 * enrol / challenge / verify, refresh, logout (decisions doc §2, R2 A).
 * Raw REST, no SDK — the same posture as oauth.mjs, and the same fetch seam
 * (setOAuthFetchForTesting) so tests stub one thing.
 *
 * THE TOKENS STAY HERE. GoTrue's access and refresh tokens are sealed with
 * AES-256-GCM under a key derived from ADMIN_SESSION_SECRET and stored on the
 * admin_sessions row; the browser holds only the opaque `__Host-cvl_admin`
 * token. That is what lets aal2 outlive the 1 h JWT: a refreshed session keeps
 * its aal, and the refresh token never reaches a browser.
 */

function sealKey() {
  const secret = process.env.ADMIN_SESSION_SECRET ?? '';
  if (secret.length < 32) return null;
  return createHash('sha256').update(secret).digest();
}

/** True when sign-in can store tokens at all. */
export function sealingConfigured() {
  return sealKey() !== null;
}

/** { accessToken, refreshToken, expiresAt } -> opaque string. Throws without a key. */
export function sealTokens(tokens) {
  const key = sealKey();
  if (!key) throw new Error('ADMIN_SESSION_SECRET is not set (32+ characters)');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(tokens), 'utf8'), cipher.final()]);
  return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

/** The opposite, or null when it cannot be read (wrong key, tampered, malformed). */
export function unsealTokens(sealed) {
  const key = sealKey();
  if (!key || typeof sealed !== 'string') return null;
  const [v, iv, tag, body] = sealed.split('.');
  if (v !== 'v1' || !iv || !tag || !body) return null;
  // GCM checks only as many tag bytes as it is handed: anything but the full 16 is refused.
  const authTag = Buffer.from(tag, 'base64url');
  if (authTag.length !== 16) return null;
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
    decipher.setAuthTag(authTag);
    const json = Buffer.concat([decipher.update(Buffer.from(body, 'base64url')), decipher.final()]).toString('utf8');
    return JSON.parse(json);
  } catch {
    return null;
  }
}

/**
 * A claim from a token GoTrue itself just handed us over TLS (never one a
 * browser sent — those are verified in account.mjs). Used to read `aal`.
 */
export function tokenClaims(accessToken) {
  try {
    return JSON.parse(Buffer.from(String(accessToken).split('.')[1] ?? '', 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}

/** `ip`: the sender as the platform reports it, for GoTrue's per-address /token limit (H8; review of #1791). */
async function call(method, path, { accessToken, body, ip } = {}) {
  const env = oauthEnv();
  if (!env) return { ok: false, status: 503, body: null };
  let res;
  try {
    res = await oauthFetch()(`${env.supabaseUrl}/auth/v1${path}`, {
      method,
      headers: {
        apikey: env.anonKey,
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
        ...forwardedFor(ip),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    console.error(`[cvl-admin] GoTrue ${method} ${path} unreachable:`, error?.message ?? error);
    return { ok: false, status: 502, body: null };
  }
  const parsed = await res.json().catch(() => null);
  return { ok: res.ok, status: res.status, body: parsed };
}

function tokensFrom(body) {
  if (!body?.access_token || !body?.refresh_token) return null;
  const expiresAt = typeof body.expires_at === 'number'
    ? body.expires_at
    : Math.floor(Date.now() / 1000) + (Number(body.expires_in) || 3600);
  return { accessToken: body.access_token, refreshToken: body.refresh_token, expiresAt };
}

/** A new token pair from a refresh token, or null. GoTrue keeps the session's aal. */
export async function refreshTokens(refreshToken, ip) {
  const r = await call('POST', '/token?grant_type=refresh_token', { body: { refresh_token: refreshToken }, ip });
  return r.ok ? tokensFrom(r.body) : null;
}

/**
 * Tokens good for at least a minute more, refreshing if needed. Returns
 * { tokens, changed } or null when the stored pair is unreadable or refresh fails
 * (the caller signs the session out).
 */
export async function freshTokens(sealed, ip) {
  const tokens = unsealTokens(sealed);
  if (!tokens?.accessToken) return null;
  if ((tokens.expiresAt ?? 0) - Math.floor(Date.now() / 1000) > 60) return { tokens, changed: false };
  const next = tokens.refreshToken ? await refreshTokens(tokens.refreshToken, ip) : null;
  return next ? { tokens: next, changed: true } : null;
}

/** The person's MFA factors: [{ id, type, status, name }]. null on failure. */
export async function listFactors(accessToken) {
  const r = await call('GET', '/user', { accessToken });
  if (!r.ok) return null;
  return (r.body?.factors ?? []).map((f) => ({
    id: f.id, type: f.factor_type, status: f.status, name: f.friendly_name ?? null,
  }));
}

export async function unenrollFactor(accessToken, factorId) {
  const r = await call('DELETE', `/factors/${encodeURIComponent(factorId)}`, { accessToken });
  return r.ok;
}

/** Start a TOTP enrolment: { factorId, qrCode, secret } or null. */
export async function enrollTotp(accessToken, issuer = 'Convertlyft admin') {
  const r = await call('POST', '/factors', {
    accessToken,
    body: { factor_type: 'totp', friendly_name: `${issuer} ${new Date().toISOString().slice(0, 10)}`, issuer },
  });
  if (!r.ok || !r.body?.id || !r.body?.totp) return null;
  return { factorId: r.body.id, qrCode: r.body.totp.qr_code, secret: r.body.totp.secret };
}

/**
 * Challenge then verify one TOTP code. Returns { ok: true, tokens, aal } with
 * the new (aal2) session, or { ok: false, status }.
 */
export async function verifyTotp(accessToken, factorId, code) {
  const challenge = await call('POST', `/factors/${encodeURIComponent(factorId)}/challenge`, { accessToken, body: {} });
  if (!challenge.ok || !challenge.body?.id) return { ok: false, status: challenge.status };
  const verified = await call('POST', `/factors/${encodeURIComponent(factorId)}/verify`, {
    accessToken, body: { challenge_id: challenge.body.id, code },
  });
  const tokens = verified.ok ? tokensFrom(verified.body) : null;
  if (!tokens) return { ok: false, status: verified.status };
  return { ok: true, tokens, aal: tokenClaims(tokens.accessToken).aal ?? null };
}

/** Best effort: end the GoTrue session(s) behind these tokens. */
export async function gotrueLogout(accessToken, scope = 'local') {
  const r = await call('POST', `/logout?scope=${scope === 'global' ? 'global' : 'local'}`, { accessToken });
  return r.ok;
}

// --- GoTrue's admin API, with the service role (owner ruling Q38) --------------

/** The service-role key, or null when this deployment has none. */
export function serviceRoleKey() {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  return key || null;
}

async function adminCall(method, path) {
  const env = oauthEnv();
  const key = serviceRoleKey();
  if (!env || !key) return { ok: false, status: 503, body: null };
  try {
    const res = await oauthFetch()(`${env.supabaseUrl}/auth/v1${path}`, {
      method, headers: { apikey: key, authorization: `Bearer ${key}` },
    });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
  } catch (error) {
    console.error(`[cvl-admin] GoTrue admin ${method} ${path} unreachable:`, error?.message ?? error);
    return { ok: false, status: 502, body: null };
  }
}

/** Another person's MFA factors: [{ id, type, status }], or null on failure. */
export async function adminListFactors(userId) {
  const r = await adminCall('GET', `/admin/users/${encodeURIComponent(userId)}/factors`);
  if (!r.ok) return null;
  const list = Array.isArray(r.body) ? r.body : r.body?.factors;
  if (!Array.isArray(list)) return null;
  return list.map((f) => ({ id: f.id, type: f.factor_type ?? null, status: f.status ?? null }));
}

/** Remove one of another person's factors. True only on GoTrue's 2xx. */
export async function adminDeleteFactor(userId, factorId) {
  const r = await adminCall('DELETE', `/admin/users/${encodeURIComponent(userId)}/factors/${encodeURIComponent(factorId)}`);
  return r.ok;
}
