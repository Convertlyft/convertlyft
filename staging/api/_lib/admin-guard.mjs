import { timingSafeEqual } from 'node:crypto';
import { readCookie } from './account.mjs';
import {
  AdminStoreUnavailable,
  consumePendingAction,
  insertPendingAction,
  loadSession,
  rateLimitHit,
  recordRefusal,
  sha256,
} from './admin-store.mjs';
import { json } from './respond.mjs';

/**
 * THE ONE GUARD every /api/admin/* handler goes through (admin module A1;
 * decisions doc §3 "Host partition", "Session", "Writes"; R3 A). Later slices
 * call `adminRoute(handler, opts)` and get, in this order:
 *
 *   1. host + environment: Host must be admin.convertlyft.example AND VERCEL_ENV
 *      must be 'production'. Anything else is a plain 404 — staging previews
 *      point at the production database, so they must not open an admin door.
 *   2. a DB-backed rate limit per IP (in-memory limits are per instance).
 *   3. the opaque `__Host-cvl_admin` session, checked on every call with no
 *      cache, failing closed on any database error.
 *   4. aal2 (TOTP done) unless the route says otherwise (the MFA steps).
 *   5. for every non-GET: exact Origin, Sec-Fetch-Site: same-origin, and the
 *      `__Host-` CSRF token bound to the session. A missing header is a refusal.
 *
 * Refusals in 2 and 5 are written to admin_refusals so A8 can alert on them.
 */

export const ADMIN_HOST = 'admin.convertlyft.example';
export const ADMIN_ORIGIN = `https://${ADMIN_HOST}`;
export const SESSION_COOKIE = '__Host-cvl_admin';
export const CSRF_COOKIE = '__Host-cvl_admin_csrf';
export const OAUTH_COOKIE = '__Host-cvl_admin_oauth';
export const CSRF_HEADER = 'x-cvl-csrf';

/** Money actions need a TOTP no older than this (decisions doc §2: 15 min). */
export const STEP_UP_MAX_AGE_MS = 15 * 60 * 1000;
/** Requests per IP per minute across /api/admin/*, and sign-in starts/callbacks. */
export const RATE_LIMIT_PER_MINUTE = 120;
export const SIGN_IN_LIMIT_PER_MINUTE = 20;
/** TOTP attempts per session per minute (GoTrue limits too; this one we can see). */
export const TOTP_LIMIT_PER_MINUTE = 5;

/** Lower-case, no port, no trailing dot (the same rule as apps/web/report-host.mjs). */
export function normalizeHost(raw) {
  return String(raw ?? '').trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
}

/** True only on the admin host of a production deployment. */
export function onAdminHost(req) {
  return normalizeHost(req.headers?.host) === ADMIN_HOST && process.env.VERCEL_ENV === 'production';
}

/**
 * The caller's address, for the rate limit. Vercel's x-real-ip (it overwrites what the client
 * sent). Behind Cloudflare Access (both CF_ACCESS_* set: the middleware refuses any admin request
 * without a valid Access token, so every request here came through Cloudflare) x-real-ip is
 * Cloudflare's edge and the caller is cf-connecting-ip; without Access that header is the
 * client's own and is ignored. X-Forwarded-For is never read: every entry can be forged.
 */
export function clientIp(req, env = process.env) {
  const one = (name) => {
    const v = req.headers?.[name];
    return typeof v === 'string' && v.trim() ? v.trim().slice(0, 64) : null;
  };
  if (env.CF_ACCESS_TEAM_DOMAIN?.trim() && env.CF_ACCESS_AUD?.trim()) {
    const cf = one('cf-connecting-ip');
    if (cf) return cf;
  }
  return one('x-real-ip');
}

export function pathOf(req) {
  return String(req.url ?? '').split('?')[0].slice(0, 200);
}

const COOKIE_BASE = 'Path=/; Secure; SameSite=Strict';

/** The session cookie: HttpOnly, host-only (`__Host-`), Strict. */
export function sessionCookie(token, maxAgeSeconds) {
  return `${SESSION_COOKIE}=${token}; ${COOKIE_BASE}; HttpOnly; Max-Age=${maxAgeSeconds}`;
}

/** The CSRF cookie: readable by the admin page, which echoes it in x-cvl-csrf. */
export function csrfCookie(token, maxAgeSeconds) {
  return `${CSRF_COOKIE}=${token}; ${COOKIE_BASE}; Max-Age=${maxAgeSeconds}`;
}

export function clearSessionCookies() {
  return [`${SESSION_COOKIE}=; ${COOKIE_BASE}; HttpOnly; Max-Age=0`, `${CSRF_COOKIE}=; ${COOKIE_BASE}; Max-Age=0`];
}

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length === 0 || a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/**
 * Why a state-changing request is refused, or null when it may proceed.
 * Unlike require-session.mjs assertSameOrigin, a MISSING header is a refusal.
 */
export function writeRefusal(req, csrfHash) {
  if (req.headers?.origin !== ADMIN_ORIGIN) return 'bad_origin';
  if (req.headers?.['sec-fetch-site'] !== 'same-origin') return 'bad_fetch_site';
  const header = req.headers?.[CSRF_HEADER];
  const cookie = readCookie(req, CSRF_COOKIE);
  if (!sameToken(header, cookie) || !sameToken(sha256(header), csrfHash)) return 'bad_csrf';
  return null;
}

export function notFound(res) {
  return json(res, 404, { error: 'not_found' }, { 'cache-control': 'no-store', 'x-robots-tag': 'noindex' });
}

/**
 * Host gate + per-IP rate limit, for every admin route including sign-in.
 * Returns true when the request may go on; otherwise it has answered.
 */
export async function admitRequest(req, res, { bucket = 'ip', limit = RATE_LIMIT_PER_MINUTE } = {}) {
  if (!onAdminHost(req)) {
    notFound(res);
    return false;
  }
  res.setHeader('cache-control', 'no-store');
  const ip = clientIp(req);
  try {
    const hit = await rateLimitHit(`${bucket}:${ip ?? 'unknown'}`, limit);
    if (hit.over) {
      if (hit.first) await recordRefusal({ reason: `rate_limited:${bucket}`, path: pathOf(req), ip });
      json(res, 429, { error: 'rate_limited' });
      return false;
    }
  } catch (error) {
    unavailable(res, error);
    return false;
  }
  return true;
}

export function unavailable(res, error) {
  console.error('[cvl-admin] refused, store unavailable:', error instanceof AdminStoreUnavailable ? error.message : error);
  return json(res, 503, { error: 'unavailable' });
}

/**
 * CVL-400 (CF NV-01): what `support` may change, one row per admin write route, chosen by
 * the owner. Nothing is ticked yet, so support reads only. A new write route must be added
 * here (admin-role-gate.test.mjs fails otherwise), and stays refused to support until ticked.
 */
export const SUPPORT_MAY = Object.freeze({
  '/api/admin/alerts': false,
  '/api/admin/allowances/grant': false,
  '/api/admin/allowances/preview': false,
  '/api/admin/amend': false,
  '/api/admin/calibration': false,
  '/api/admin/controls': false,
  '/api/admin/controls/run': false,
  '/api/admin/credits/clawback': false,
  '/api/admin/credits/grant': false,
  '/api/admin/credits/preview': false,
  '/api/admin/flags': false,
  '/api/admin/jobs': false,
  '/api/admin/judgements': false,
  '/api/admin/mcp-usage': false,
  '/api/admin/people': false,
  '/api/admin/plans/preview': false,
  '/api/admin/plans/run': false,
  '/api/admin/pricing': false,
  '/api/admin/pricing/run': false,
  '/api/admin/promos': false,
  '/api/admin/promos/run': false,
  '/api/admin/revenue': false,
  '/api/admin/workspaces': false,
});

/** A viewer reads; admin and super_admin change anything; support changes what SUPPORT_MAY ticks. */
export function mayWrite(session, path, supportMay = SUPPORT_MAY) {
  if (session.role === 'super_admin' || session.role === 'admin') return true;
  return session.role === 'support' && Object.hasOwn(supportMay, path) && supportMay[path] === true;
}

/**
 * Wrap an admin handler. opts:
 *   methods  — allowed methods (default ['GET'])
 *   aal      — 'aal2' (default) or 'aal1' for the MFA steps and sign-out
 * Every non-GET at aal2 passes the role gate (mayWrite); the aal1 sign-in steps are open to every role.
 * The handler receives (req, res, ctx) with ctx = { session, ip }.
 */
export function adminRoute(handler, { methods = ['GET'], aal = 'aal2' } = {}) {
  return async function guarded(req, res) {
    if (!(await admitRequest(req, res))) return undefined;
    const method = req.method ?? 'GET';
    if (!methods.includes(method)) {
      res.setHeader('allow', methods.join(', '));
      return json(res, 405, { error: 'method_not_allowed' });
    }
    const ip = clientIp(req);
    let session;
    try {
      session = await loadSession(readCookie(req, SESSION_COOKIE));
    } catch (error) {
      return unavailable(res, error);
    }
    if (!session) return json(res, 401, { error: 'signed_out' }, { 'set-cookie': clearSessionCookies() });
    if (method !== 'GET' && method !== 'HEAD') {
      const reason = writeRefusal(req, session.csrfHash);
      if (reason) {
        await recordRefusal({ reason, path: pathOf(req), ip, actorId: session.actorId });
        return json(res, 403, { error: 'refused' });
      }
    }
    if (aal === 'aal2' && session.aal !== 'aal2') return json(res, 403, { error: 'mfa_required' });
    if (aal === 'aal2' && method !== 'GET' && method !== 'HEAD' && !mayWrite(session, pathOf(req))) {
      return json(res, 403, { error: 'read_only_role' });
    }
    try {
      return await handler(req, res, { session, ip });
    } catch (error) {
      // Fail closed and say nothing specific: the detail is for the log.
      console.error(`[cvl-admin] ${pathOf(req)} failed:`, error?.message ?? error);
      if (!res.writableEnded) return json(res, error instanceof AdminStoreUnavailable ? 503 : 500, { error: 'failed' });
      return undefined;
    }
  };
}

// --- step-up: the primitive later slices call ---------------------------------

/** Whether this session's last TOTP is within STEP_UP_MAX_AGE_MS. */
export function stepUpFresh(session, now = Date.now()) {
  return Boolean(session?.stepUpAt) && now - session.stepUpAt.getTime() <= STEP_UP_MAX_AGE_MS;
}

/**
 * Park a money action until step-up. Returns { nonce, expiresAt }; the page
 * sends the nonce back with a POST once the TOTP is fresh. The payload is kept
 * server-side, so what runs is what was previewed, not what the browser resends.
 */
export async function holdPendingAction(ctx, { action, payload }) {
  return insertPendingAction({
    sessionId: ctx.session.id, actorId: ctx.session.actorId, action, payload,
    minutes: STEP_UP_MAX_AGE_MS / 60000,
  });
}

/**
 * Run a parked money action: POST only, step-up fresh, the nonce unused,
 * unexpired, issued to this session for this action. Returns
 * { ok: true, payload } or { ok: false, status, error } — the nonce is spent
 * only when everything else passed.
 */
export async function takePendingAction(req, ctx, { nonce, action }) {
  if (req.method !== 'POST') return { ok: false, status: 405, error: 'method_not_allowed' };
  if (!stepUpFresh(ctx.session)) return { ok: false, status: 403, error: 'step_up_required' };
  if (typeof nonce !== 'string' || nonce.length < 20) return { ok: false, status: 400, error: 'bad_nonce' };
  const payload = await consumePendingAction({ sessionId: ctx.session.id, nonce, action });
  if (payload === null) return { ok: false, status: 409, error: 'nonce_used_or_expired' };
  return { ok: true, payload };
}

/** Read a small JSON body (the admin API never takes more than this). */
export async function readJsonBody(req, max = 16 * 1024) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return null; }
  }
  if (typeof req.on !== 'function') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > max) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    return null;
  }
}
