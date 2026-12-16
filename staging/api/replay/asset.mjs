/**
 * GET /api/replay/asset?ws=<workspace>&t=<token>&u=<absolute url> — E12 (SPEED-SCALE-BUILD):
 * one image, stylesheet or font of a recorded page, for the sandboxed replay player.
 *
 * The player runs in an opaque origin and sends no cookies, so the request carries a token the
 * stats server signed for this workspace (packages/db/src/replay-assets.ts, an hour's life).
 * Every rule about what may be fetched and answered lives in replay-assets.ts; this file only
 * wires it: a stylesheet is served from the site's stored copy when there is one (stored once per
 * site by content hash, its own url()s sent back through here), anything else is fetched and
 * passed on with our headers and left to the CDN cache.
 */

import { clientIp, rateLimit } from '../_lib/rate-limit.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Per sender and per workspace, per minute, per instance (rate-limit.mjs says why that is a cost
 * and not a cap). A replay needs tens of assets and the CDN answers repeats, so these sit far
 * above a person watching and far below someone using the proxy as a free fetcher.
 */
export const ASSET_RATE_PER_IP = 300;
export const ASSET_RATE_PER_WORKSPACE = 2000;

let runtimeOverride = null;
let modules = null;

/** Test seam: inject { assets: <replay-assets module>, store, secret, fetchImpl, resolve }. */
export function setAssetRuntimeForTesting(injected) {
  runtimeOverride = injected;
}

async function loadRuntime() {
  if (runtimeOverride) return runtimeOverride;
  if (!modules) {
    const [assets, storeMod] = await Promise.all([
      import('../../vendor/db/replay-assets.mjs'),
      import('../../vendor/db/replay-store.mjs'),
    ]);
    modules = { assets, store: storeMod.replayStoreFromEnv() };
  }
  return { ...modules, secret: process.env.CONVERTLYFT_SESSION_SECRET ?? '' };
}

function send(res, status, headers, body) {
  res.statusCode = status;
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(body);
}

const refuse = (res, status) =>
  send(res, status, { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }, '');

export default async function handler(req, res) {
  if (req.method !== 'GET') return refuse(res, 405);
  const url = new URL(req.url, 'http://localhost');
  const ws = url.searchParams.get('ws') ?? '';
  const token = url.searchParams.get('t') ?? '';
  const target = url.searchParams.get('u') ?? '';
  if (!UUID_RE.test(ws) || !target || target.length > 2048) return refuse(res, 400);

  const rt = await loadRuntime();
  const { assets } = rt;
  if (!assets.verifyAssetToken(ws, token, rt.secret)) return refuse(res, 403);
  // After the token, so a stranger's requests cannot spend a workspace's budget.
  for (const [key, limit] of [[`asset-ip:${clientIp(req)}`, ASSET_RATE_PER_IP], [`asset-ws:${ws}`, ASSET_RATE_PER_WORKSPACE]]) {
    const r = rateLimit(key, limit);
    if (!r.ok) {
      res.setHeader('retry-after', String(r.retryAfter));
      return refuse(res, 429);
    }
  }

  const proxyOf = (absolute) =>
    `/api/replay/asset?${new URLSearchParams({ ws, t: token, u: absolute }).toString()}`;

  // A stylesheet this site has stored before: served from the copy, whatever the site serves now.
  if (rt.store) {
    try {
      const pointer = await rt.store.get(assets.sheetPointerPath(ws, target));
      if (pointer) {
        const { hash } = JSON.parse(new TextDecoder().decode(pointer));
        const sheet = typeof hash === 'string' ? await rt.store.get(assets.sheetObjectPath(ws, hash)) : null;
        if (sheet) {
          const css = assets.rewriteCss(new TextDecoder().decode(sheet), target, proxyOf);
          return send(res, 200, assets.assetHeaders('text/css; charset=utf-8', true), css);
        }
      }
    } catch (error) {
      console.error('[cvl-replay-asset] stored stylesheet unreadable (fetching fresh):', error?.message ?? error);
    }
  }

  const got = await assets.fetchAsset(target, { fetchImpl: rt.fetchImpl, resolve: rt.resolve });
  if (!got) return refuse(res, 404);

  if (got.kind === 'stylesheet') {
    const text = new TextDecoder().decode(got.body);
    // Stored once per site by content: the same sheet under any address costs one object.
    if (rt.store) {
      try {
        const hash = assets.sha256(got.body);
        const objectPath = assets.sheetObjectPath(ws, hash);
        if ((await rt.store.size(objectPath)) == null) await rt.store.put(objectPath, got.body, 'text/css');
        await rt.store.put(assets.sheetPointerPath(ws, target), new TextEncoder().encode(JSON.stringify({ hash, url: target })), 'application/json');
      } catch (error) {
        console.error('[cvl-replay-asset] stylesheet not stored (served anyway):', error?.message ?? error);
      }
    }
    return send(res, 200, assets.assetHeaders(got.type, true), assets.rewriteCss(text, got.finalUrl, proxyOf));
  }
  return send(res, 200, assets.assetHeaders(got.type, true), Buffer.from(got.body));
}
