import { timingSafeEqual } from 'node:crypto';
import { audit as writeAudit } from '../../_lib/admin-store.mjs';
import { clientIp, rateLimit } from '../../_lib/rate-limit.mjs';
import { readRawBody } from '../../_lib/sinks.mjs';
import { workspacePool } from '../../_lib/workspace-key.mjs';

/**
 * POST /api/internal/shopify/shop-user — the Shopify app's only way to get the
 * Convertlyft user that owns a newly installed shop. It exists so the Shopify
 * Vercel project holds no service-role key (a leak there would reach every
 * customer); this app already holds one.
 *
 *   body  { shop_gid: "gid://shopify/Shop/<n>", email }
 *   200   { user_id }   — the id only, nothing else about the user
 *   400   not that shape
 *   401   not the bearer CVL_SHOPIFY_INTERNAL_SECRET (constant-time compare)
 *   405   not POST
 *   413   body over 4 KB
 *   429   over the per-shop or per-sender budget
 *   503   the database or GoTrue could not answer
 *
 * D6, decided here and not by the caller:
 *   - an email with no account gets a user of its own (unconfirmed: Shopify
 *     tells us the address, it does not prove it);
 *   - an email whose user this door made for the same shop returns that user
 *     (a repeated install is idempotent);
 *   - any other existing account is never handed over: the shop gets its own
 *     identity user, shop-<id>@shops.convertlyft.example, and the owner links the
 *     two later by signing in (the one-time link, T15).
 * Users made here carry app_metadata.shopify_shop_gid. One admin_audit row per
 * answer.
 */

const MAX_BODY = 4 * 1024;
const SHOP_GID = /^gid:\/\/shopify\/Shop\/(\d{1,20})$/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,63}$/;
const PER_SHOP_PER_MIN = 10;
const PER_SENDER_PER_MIN = 60;

/** The shop's own identity address — same form as packages/db shopIdentityEmail. */
export function shopIdentityEmail(shopGid) {
  return `shop-${SHOP_GID.exec(shopGid)[1]}@shops.convertlyft.example`;
}

let runtimeOverride = null;
/** Test seam: { findUser(email), createUser(email, shopGid), audit(entry) } — null to restore. */
export function setShopUserRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

function liveRuntime() {
  const pool = workspacePool();
  const url = (process.env.SUPABASE_URL ?? '').replace(/\/$/, '');
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY ?? '').trim();
  if (!pool || !url || !key) return null;
  return {
    async findUser(email) {
      const { rows } = await pool.query(
        `select id, raw_app_meta_data->>'shopify_shop_gid' as shop_gid from auth.users where lower(email) = $1 limit 1`,
        [email],
      );
      return rows[0] ? { id: rows[0].id, shopGid: rows[0].shop_gid } : null;
    },
    async createUser(email, shopGid) {
      const res = await fetch(`${url}/auth/v1/admin/users`, {
        method: 'POST',
        signal: AbortSignal.timeout(10_000), // CVL-400
        headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ email, email_confirm: false, app_metadata: { shopify_shop_gid: shopGid } }),
      });
      if (!res.ok) throw new Error(`GoTrue create user failed: ${res.status}`);
      return (await res.json()).id;
    },
    audit: (entry) => writeAudit(entry, pool),
  };
}

function authorised(req) {
  const secret = process.env.CVL_SHOPIFY_INTERNAL_SECRET ?? '';
  const given = String(req.headers?.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!secret || !given) return false;
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function answer(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

/** The D6 choice; returns { id, created }. */
async function resolve(rt, shopGid, email) {
  const own = await rt.findUser(email);
  if (!own) return { id: await rt.createUser(email, shopGid), created: true };
  if (own.shopGid === shopGid) return { id: own.id, created: false };
  const identity = shopIdentityEmail(shopGid);
  const shopUser = await rt.findUser(identity);
  if (shopUser) return { id: shopUser.id, created: false };
  return { id: await rt.createUser(identity, shopGid), created: true };
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if ((req.method ?? '').toUpperCase() !== 'POST') return answer(res, 405, { error: 'method_not_allowed' });
  if (!authorised(req)) return answer(res, 401, { error: 'unauthorized' });

  const raw = await readRawBody(req, MAX_BODY);
  if (raw === null) return answer(res, 413, { error: 'body too large' });
  let body;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    return answer(res, 400, { error: 'bad_request' });
  }
  const shopGid = typeof body?.shop_gid === 'string' ? body.shop_gid : '';
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  if (!SHOP_GID.test(shopGid) || !EMAIL.test(email)) return answer(res, 400, { error: 'bad_request' });

  const ip = clientIp(req);
  for (const [k, limit] of [[`shop-user|${shopGid}`, PER_SHOP_PER_MIN], [`shop-user-ip|${ip}`, PER_SENDER_PER_MIN]]) {
    const rl = rateLimit(k, limit);
    if (!rl.ok) {
      res.setHeader('retry-after', String(rl.retryAfter));
      return answer(res, 429, { error: 'rate_limited' });
    }
  }

  const rt = runtimeOverride ?? liveRuntime();
  if (!rt) return answer(res, 503, { error: 'unavailable' });
  let out;
  try {
    out = await resolve(rt, shopGid, email);
  } catch (e) {
    // Two installs racing on one address: the loser's create fails, the second look finds the winner.
    try {
      out = await resolve(rt, shopGid, email);
    } catch {
      console.error('[shop-user]', e instanceof Error ? e.message : e);
      return answer(res, 503, { error: 'unavailable' });
    }
  }
  await rt.audit({
    action: 'shopify.shop_user',
    targetType: 'user',
    targetId: out.id,
    after: { shop_gid: shopGid, created: out.created },
    ip,
    userAgent: req.headers?.['user-agent'],
  });
  return answer(res, 200, { user_id: out.id });
}
