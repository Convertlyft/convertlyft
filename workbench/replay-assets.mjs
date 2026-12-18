// Copied from the product: packages/db/src/replay-assets.ts at master, types stripped by esbuild (transform, no other change).
// The rules for what the replay asset proxy may fetch and answer. Copy again when the product changes them.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import { Readable } from "node:stream";
const ASSET_MAX_BYTES = 5 * 1024 * 1024;
const ASSET_TOKEN_TTL_SECONDS = 3600;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8e3;
function assetType(upstream) {
  const t = (upstream ?? "").split(";")[0].trim().toLowerCase();
  if (/^image\/(png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp)$/.test(t)) return { kind: "image", type: t === "image/jpg" ? "image/jpeg" : t };
  if (t === "text/css") return { kind: "stylesheet", type: "text/css; charset=utf-8" };
  if (/^(font\/(woff2?|ttf|otf|sfnt)|application\/(font-woff2?|x-font-(woff|ttf|otf)|vnd\.ms-fontobject))$/.test(t)) return { kind: "font", type: t };
  return null;
}
function isPublicAddress(ip) {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split(".").map(Number);
    if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
    if (a === 192 && b === 0) return false;
    if (a === 198 && (b === 18 || b === 19)) return false;
    return true;
  }
  if (v === 6) {
    const h = hextets(ip);
    if (!h) return false;
    const v4 = (hi, lo) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zeros = (n) => h.slice(0, n).every((x) => x === 0);
    if (zeros(8) || zeros(7) && h[7] === 1) return false;
    if ((h[0] & 65024) === 64512 || (h[0] & 65472) === 65152 || (h[0] & 65280) === 65280) return false;
    if (zeros(5) && h[5] === 65535) return isPublicAddress(v4(h[6], h[7]));
    if (zeros(6)) return isPublicAddress(v4(h[6], h[7]));
    if (h[0] === 100 && h[1] === 65435 && h.slice(2, 6).every((x) => x === 0)) return isPublicAddress(v4(h[6], h[7]));
    if (h[0] === 8194) return isPublicAddress(v4(h[1], h[2]));
    return true;
  }
  return false;
}
function hextets(ip) {
  let x = ip.toLowerCase().split("%")[0];
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(x);
  if (dotted) {
    const o = dotted[1].split(".").map(Number);
    x = x.slice(0, -dotted[1].length) + (o[0] << 8 | o[1]).toString(16) + ":" + (o[2] << 8 | o[3]).toString(16);
  }
  const [head, tail] = x.split("::");
  const part = (p) => p ? p.split(":") : [];
  const hs = part(head);
  const ts = part(tail);
  const fill = x.includes("::") ? 8 - hs.length - ts.length : 0;
  const all = [...hs, ...Array(Math.max(fill, 0)).fill("0"), ...ts].map((g) => parseInt(g, 16));
  return all.length === 8 && all.every((n) => n >= 0 && n <= 65535) ? all : null;
}
async function checkTarget(raw, resolve = defaultResolve) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  if (url.port && url.port !== "80" && url.port !== "443") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal") || host.endsWith(".local")) return null;
  const addrs = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (addrs.length === 0 || !addrs.every(isPublicAddress)) return null;
  return url;
}
async function defaultResolve(host) {
  return (await lookup(host, { all: true })).map((a) => a.address);
}
function pinnedFetch(resolveAll = defaultResolve, allowed = isPublicAddress) {
  const guard = (host, opts, cb) => {
    resolveAll(host).then(
      (ips) => {
        if (ips.length === 0 || !ips.every(allowed)) return cb(new Error(`refused address for ${host}`), "", 0);
        const all = ips.map((address) => ({ address, family: isIP(address) }));
        if (opts.all) cb(null, all);
        else cb(null, all[0].address, all[0].family);
      },
      (error) => cb(error, "", 0)
    );
  };
  return ((input, init) => new Promise((resolve, reject) => {
    const url = new URL(String(input));
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      { method: "GET", lookup: guard, headers: init?.headers, signal: init?.signal ?? void 0 },
      (res) => {
        const headers = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(", ") : String(v));
        const status = res.statusCode ?? 502;
        const body = status === 204 || status === 304 ? null : Readable.toWeb(res);
        resolve(new Response(body, { status, headers }));
      }
    );
    req.on("error", reject);
    req.end();
  }));
}
async function fetchAsset(raw, deps = {}) {
  const doFetch = deps.fetchImpl ?? pinnedFetch();
  let target = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const url = await checkTarget(target, deps.resolve);
    if (!url) return null;
    let res;
    try {
      res = await doFetch(url.toString(), { redirect: "manual", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: "image/*,text/css,font/*,*/*;q=0.1" } });
    } catch {
      return null;
    }
    const drop = () => (void res.body?.cancel().catch(() => void 0), null);
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get("location");
      drop();
      if (!next) return null;
      target = new URL(next, url).toString();
      continue;
    }
    if (!res.ok) return drop();
    const typed = assetType(res.headers.get("content-type"));
    if (!typed) return drop();
    const declared = Number(res.headers.get("content-length") ?? "0");
    if (declared > ASSET_MAX_BYTES) return drop();
    const body = await readCapped(res, ASSET_MAX_BYTES);
    if (!body) return null;
    return { ...typed, body, finalUrl: url.toString() };
  }
  return null;
}
async function readCapped(res, cap) {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts = [];
  let total = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => void 0);
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}
function rewriteCss(css, sheetUrl, proxy) {
  const abs = (ref) => {
    const r = ref.trim();
    if (!r || r.startsWith("data:") || r.startsWith("#")) return null;
    try {
      return new URL(r, sheetUrl).toString();
    } catch {
      return null;
    }
  };
  return css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, q, ref) => {
    const a = abs(ref);
    return a ? `url(${q}${proxy(a)}${q})` : whole;
  }).replace(/@import\s+(['"])([^'"]+)\1/gi, (whole, q, ref) => {
    const a = abs(ref);
    return a ? `@import ${q}${proxy(a)}${q}` : whole;
  });
}
const sha256 = (b) => createHash("sha256").update(b).digest("hex");
const sheetObjectPath = (ws, contentHash) => `assets/${ws}/css/${contentHash}.css`;
const sheetPointerPath = (ws, url) => `assets/${ws}/url/${sha256(url)}.json`;
function signAssetToken(ws, secret, nowSeconds = Math.floor(Date.now() / 1e3)) {
  const exp = nowSeconds + ASSET_TOKEN_TTL_SECONDS;
  const mac = createHmac("sha256", secret).update(`replay-asset.${ws}.${exp}`).digest("base64url");
  return `${exp}.${mac}`;
}
function verifyAssetToken(ws, token, secret, nowSeconds = Math.floor(Date.now() / 1e3)) {
  const m = /^(\d{9,12})\.([\w-]{20,})$/.exec(token ?? "");
  if (!m || !secret) return false;
  const exp = Number(m[1]);
  if (exp < nowSeconds || exp > nowSeconds + ASSET_TOKEN_TTL_SECONDS + 60) return false;
  const want = createHmac("sha256", secret).update(`replay-asset.${ws}.${exp}`).digest();
  const got = Buffer.from(m[2], "base64url");
  return got.length === want.length && timingSafeEqual(got, want);
}
function assetHeaders(type, cacheable) {
  return {
    "content-type": type,
    "x-content-type-options": "nosniff",
    "content-security-policy": "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
    "cross-origin-resource-policy": "cross-origin",
    "access-control-allow-origin": "*",
    // As long as the token in the URL lives, no longer (security review): an expired token's URL is
    // not served from the CDN for days after.
    "cache-control": cacheable ? `public, max-age=${ASSET_TOKEN_TTL_SECONDS}, s-maxage=${ASSET_TOKEN_TTL_SECONDS}` : "no-store"
  };
}
export {
  ASSET_MAX_BYTES,
  ASSET_TOKEN_TTL_SECONDS,
  assetHeaders,
  assetType,
  checkTarget,
  fetchAsset,
  isPublicAddress,
  pinnedFetch,
  rewriteCss,
  sha256,
  sheetObjectPath,
  sheetPointerPath,
  signAssetToken,
  verifyAssetToken
};
