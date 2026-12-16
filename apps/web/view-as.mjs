// VIEW-AS TOKENS (admin module A7; decisions §4, Q9).
//
// An admin reading a customer's workspace acts AS ITSELF with a grant: never
// a Supabase token for the customer. The token is HS256 over its OWN key
// (VIEW_AS_SIGNING_KEY, never the Supabase secret), aud 'cvl-view-as', sub =
// the admin, ws = the one workspace, jti = the view_as_grants row (the grant
// row is the audit), at most 30 minutes. It rides its own host-only cookie.
//
// This file only signs and checks the token. Whether the grant row is still
// open, and that a request carrying one is a read, is each door's job
// (staging/api/_lib/view-as.mjs, apps/connect-server/lib/authz.ts).
//
// ONE FILE, TWO PLACES: staging cannot import apps/web at run time, so
// staging/api/_lib/view-as-token.mjs is a byte-for-byte copy, pinned by
// staging/tests/view-as.test.mjs. Edit both or neither.

import { createHmac, timingSafeEqual } from 'node:crypto';

export const VIEW_AS_COOKIE = '__Host-cvl_view_as';
export const VIEW_AS_AUD = 'cvl-view-as';
/** Decisions §4: a view-as grant lasts 30 minutes. */
export const VIEW_AS_MINUTES = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** The signing key, or null (unset or too short = no view-as at all, fail closed). */
export function viewAsKey(env = process.env) {
  const key = env.VIEW_AS_SIGNING_KEY;
  return typeof key === 'string' && key.length >= 32 ? key : null;
}

/** Sign a grant. `exp` is unix seconds. */
export function signViewAs({ jti, actorId, workspaceId, exp }, key) {
  const head = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ aud: VIEW_AS_AUD, sub: actorId, ws: workspaceId, jti, exp })}`;
  return `${head}.${createHmac('sha256', key).update(head).digest('base64url')}`;
}

/**
 * The grant a token names, or null: HS256 under `key` only, aud exactly
 * 'cvl-view-as', unexpired, and sub/ws/jti all uuids. Any other token —
 * a Supabase-signed one included — is null.
 */
export function verifyViewAs(token, key, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!key || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts;
  let head;
  let claims;
  try {
    head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (head?.alg !== 'HS256') return null;
  const given = Buffer.from(signature, 'base64url');
  const expected = createHmac('sha256', key).update(`${header}.${payload}`).digest();
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (claims?.aud !== VIEW_AS_AUD) return null;
  if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) return null;
  if (![claims.sub, claims.ws, claims.jti].every((v) => typeof v === 'string' && UUID.test(v))) return null;
  return { actorId: claims.sub, workspaceId: claims.ws, jti: claims.jti, exp: claims.exp };
}

/** Read one cookie by name off a Node request, or null. */
export function viewAsCookie(req) {
  const header = req.headers?.cookie;
  if (!header) return null;
  for (const pair of header.split(';')) {
    const [name, ...rest] = pair.trim().split('=');
    if (name === VIEW_AS_COOKIE) return rest.join('=') || null;
  }
  return null;
}

/** Reads only, while a grant is present: the one rule every door applies. */
export function isReadMethod(method) {
  return method === undefined || method === 'GET' || method === 'HEAD';
}
