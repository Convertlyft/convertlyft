import { createPublicKey, verify } from 'node:crypto';

/**
 * CLOUDFLARE ACCESS, CHECKED AT THE ORIGIN (admin.convertlyft.example only).
 *
 * Cloudflare Access sits in front of the admin host (owner-only, one-time PIN)
 * and signs a JWT onto every request it lets through: the
 * `Cf-Access-Jwt-Assertion` header, and the `CF_Authorization` cookie. A
 * request that reaches Vercel directly — skipping Cloudflare — carries no
 * valid token, and staging/middleware.js refuses it with 403 before anything
 * else on the admin host runs (pages AND /api/admin/*). The admin sign-in and
 * TOTP behind it are unchanged; this is a layer in front of them.
 *
 * Enforced ONLY when both CF_ACCESS_TEAM_DOMAIN (e.g. `x.cloudflareaccess.com`)
 * and CF_ACCESS_AUD (the Access application's AUD tag) are set, so this ships
 * inert and turns on with the env. Everything that goes wrong — no token, a bad
 * signature, the certs endpoint down — is a refusal, never a pass.
 *
 * RS256 only, verified with node:crypto against the team's published certs
 * (https://<team>/cdn-cgi/access/certs), cached for an hour per instance and
 * refetched early (at most once a minute) when a token names an unknown key,
 * which is how Cloudflare's key rotation shows up.
 */

const CERTS_TTL_MS = 60 * 60 * 1000;
const REFETCH_MIN_MS = 60 * 1000;
const CLOCK_SKEW_S = 60;

/** @type {Map<string, { at: number, keys: Map<string, import('node:crypto').KeyObject> }>} */
let certCache = new Map();

export function resetCfAccessCacheForTesting() { certCache = new Map(); }

/**
 * The enforcement config, or null when either env var is missing (= off).
 * @param {Record<string, string | undefined>} env
 * @returns {{ teamDomain: string, aud: string } | null}
 */
export function cfAccessConfig(env) {
  const teamDomain = String(env?.CF_ACCESS_TEAM_DOMAIN ?? '').trim().toLowerCase()
    .replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const aud = String(env?.CF_ACCESS_AUD ?? '').trim();
  return teamDomain && aud ? { teamDomain, aud } : null;
}

/** @param {unknown} url */
async function defaultFetchJwks(url) {
  const res = await fetch(String(url), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(5_000) }); // CVL-400
  if (!res.ok) throw new Error(`certs ${res.status}`);
  return res.json();
}

/**
 * @param {string} teamDomain
 * @param {(url: string) => Promise<any>} fetchJwks
 * @param {boolean} force
 */
async function loadKeys(teamDomain, fetchJwks, force) {
  const hit = certCache.get(teamDomain);
  const age = hit ? Date.now() - hit.at : Infinity;
  if (hit && age < CERTS_TTL_MS && (!force || age < REFETCH_MIN_MS)) return hit.keys;
  const body = await fetchJwks(`https://${teamDomain}/cdn-cgi/access/certs`);
  /** @type {Map<string, import('node:crypto').KeyObject>} */
  const keys = new Map();
  for (const jwk of Array.isArray(body?.keys) ? body.keys : []) {
    if (jwk?.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
    keys.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' }));
  }
  certCache.set(teamDomain, { at: Date.now(), keys });
  return keys;
}

/** @param {string} part */
function decodeJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * True only for an RS256 token signed by the team's current keys, for this
 * app's AUD, from this team's issuer, inside its validity window.
 * @param {string | null | undefined} token
 * @param {{ teamDomain: string, aud: string, fetchJwks?: (url: string) => Promise<any>, nowS?: number }} opts
 */
export async function verifyCfAccessJwt(token, { teamDomain, aud, fetchJwks = defaultFetchJwks, nowS }) {
  try {
    const parts = String(token ?? '').split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return false;
    const [h, p, s] = /** @type {[string, string, string]} */ (parts);
    const header = decodeJson(h);
    if (header?.alg !== 'RS256' || typeof header.kid !== 'string') return false;
    let keys = await loadKeys(teamDomain, fetchJwks, false);
    if (!keys.has(header.kid)) keys = await loadKeys(teamDomain, fetchJwks, true);
    const key = keys.get(header.kid);
    if (!key) return false;
    if (!verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, Buffer.from(s, 'base64url'))) return false;
    const claims = decodeJson(p);
    const now = nowS ?? Math.floor(Date.now() / 1000);
    const auds = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud];
    if (!auds.includes(aud)) return false;
    if (claims.iss !== `https://${teamDomain}`) return false;
    if (typeof claims.exp !== 'number' || claims.exp + CLOCK_SKEW_S <= now) return false;
    if (claims.nbf != null && (typeof claims.nbf !== 'number' || claims.nbf - CLOCK_SKEW_S > now)) return false;
    return true;
  } catch {
    return false;
  }
}

/** @param {string | null} cookieHeader */
function readAccessCookie(cookieHeader) {
  for (const part of String(cookieHeader ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === 'CF_Authorization') return part.slice(i + 1).trim();
  }
  return '';
}

export function cfAccessRefused() {
  return new Response('Forbidden: sign in through Cloudflare Access.\n', {
    status: 403,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex, nofollow',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

/**
 * What the middleware runs on every admin-host request. Off (env unset):
 * undefined, synchronously — behaviour unchanged. On: a Promise of undefined
 * (token good, carry on) or the 403.
 * @param {Request} request
 * @param {Record<string, string | undefined>} env
 * @param {{ fetchJwks?: (url: string) => Promise<any> }} [deps]
 * @returns {undefined | Promise<Response | undefined>}
 */
export function cfAccessGate(request, env, deps = {}) {
  const config = cfAccessConfig(env);
  if (!config) return undefined;
  const token = request.headers.get('cf-access-jwt-assertion') || readAccessCookie(request.headers.get('cookie'));
  return verifyCfAccessJwt(token, { ...config, ...deps })
    .then((ok) => (ok ? undefined : cfAccessRefused()), () => cfAccessRefused());
}
