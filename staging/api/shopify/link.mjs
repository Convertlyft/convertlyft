import { gatePool } from '../_lib/gate.mjs';
import { clientIp, rateLimit, SIGN_IN_RATE_PER_MIN } from '../_lib/rate-limit.mjs';
import { assertSameOrigin, requireSession } from '../_lib/require-session.mjs';
import { json } from '../_lib/respond.mjs';

/**
 * POST /api/shopify/link — the convertlyft.example half of "Open full Convertlyft"
 * (Shopify epic T15, owner ruling D6). The embedded Shopify app, where a
 * Shopify session proves the person controls the shop, mints a one-time token
 * and opens convertlyft.example/shopify/link#token=… ; that page posts it here.
 *
 *   body  { token }        43-character base64url, as the app minted it
 *   200   { workspaceId }  the signed-in person now owns the shop's workspace
 *   400   { error }        not a token
 *   401   { error }        nobody signed in (the page sends them to sign in first)
 *   403   { error }        cross-site
 *   410   { error }        used already, expired, or never minted
 *   429   { error }        too many from this sender
 *   503   { error }        the database could not answer
 *
 * The claim itself (single use, ten minutes, ownership moves in one
 * transaction) is packages/db/src/shopify-link.ts, vendored into
 * staging/vendor/db by scripts/build-staging.mjs. THE TOKEN IS NEVER LOGGED:
 * nothing here prints the body, and a failed claim logs only its error.
 */

const MAX_BODY = 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

let runtimeOverride = null;
/** Test seam: { claimShopLink, driver } — null to restore. */
export function setShopLinkRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

let moduleCache = null;
async function loadRuntime() {
  if (runtimeOverride) return runtimeOverride;
  moduleCache ??= await import('../../vendor/db/shopify-link.mjs');
  const pool = gatePool();
  return { claimShopLink: moduleCache.claimShopLink, driver: pool ? pgDriver(pool) : null };
}

/** The `PgDriver` shape packages/db writes against, over a `pg` pool (the
 *  same one scan-email.mjs builds). `claimShopLink` needs `transaction`. */
function pgDriver(pool) {
  const over = (client) => ({
    query: async (sql, params = []) => (await client.query(sql, params)).rows,
    exec: async (sql, params = []) => { await client.query(sql, params); },
    transaction: () => { throw new Error('nested transactions are not supported'); },
  });
  return {
    ...over(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(over(client));
        await client.query('COMMIT');
        return out;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => {});
        throw error;
      } finally {
        client.release();
      }
    },
  };
}

async function readBody(req) {
  if (req.body !== undefined) return req.body;
  if (typeof req[Symbol.asyncIterator] !== 'function') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
    return json(res, 405, { error: 'this endpoint answers POST' }, { allow: 'POST' });
  }
  const denied = assertSameOrigin(req);
  if (denied) return json(res, denied.status, { error: denied.error });

  // Sign-in adjacent: a guess at a token costs a database round trip, so the
  // same per-sender ceiling as the sign-in doors, before any work.
  const rl = rateLimit(`shopify-link|${clientIp(req)}`, SIGN_IN_RATE_PER_MIN);
  if (!rl.ok) {
    return json(res, 429, { error: 'Too many tries. Wait a minute and try again.' }, { 'retry-after': String(rl.retryAfter) });
  }

  const identity = await requireSession(req, res);
  if (!identity) return json(res, 401, { error: 'unauthenticated' });

  const body = await readBody(req);
  const token = body && typeof body === 'object' && !Array.isArray(body) ? body.token : undefined;
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) return json(res, 400, { error: 'That is not a link from the Shopify app.' });

  const { claimShopLink, driver } = await loadRuntime();
  if (!driver) return json(res, 503, { error: 'We could not reach the database just now. Try again in a moment.' });
  let result;
  try {
    result = await claimShopLink(driver, token, identity.userId);
  } catch (error) {
    console.error('[cvl-shopify-link] claim failed:', error?.message ?? error);
    return json(res, 503, { error: 'We could not reach the database just now. Try again in a moment.' });
  }
  // CVL-462 DB-179: a real person owns the shop's workspace already; the link never takes it from them (it is spent).
  if (!result.ok && result.reason === 'owned') {
    return json(res, 409, { error: 'This shop\'s Convertlyft workspace already has an owner. Ask them to add you from Settings.' });
  }
  if (!result.ok) {
    return json(res, 410, { error: 'This link has expired or was already used. Press "Open full Convertlyft" in Shopify again.' });
  }
  return json(res, 200, { workspaceId: result.workspaceId });
}
