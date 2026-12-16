import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';

/**
 * E12 (SPEED-SCALE-BUILD) — a recording's images, stylesheets and fonts, fetched through our
 * [removed when published: a note that named a real site or a private business detail]
 * `Cross-Origin-Resource-Policy: same-origin`, so the sandboxed player cannot load them itself, and
 * a replay without its stylesheet is an unstyled page.
 *
 * Stylesheets are stored once per site by content hash (the Contentsquare pattern): the first
 * playback that needs one keeps a copy, so a later redesign does not unstyle that replay, and the
 * same file seen again is not stored twice. Images and fonts are passed through and left to the CDN
 * cache.
 *
 * THE PROXY IS ON OUR ORIGIN, so what it may fetch and what it may answer is the whole of its
 * safety:
 *  - only http(s) on the default ports, never a private, loopback, link-local or reserved address
 *    (checked after DNS, and again on every redirect, which is followed by hand; and checked once
 *    more inside the connection's own DNS lookup, so a name that answers differently the second
 *    time — DNS rebinding — cannot reach an inside address);
 *  - only images, stylesheets and fonts, up to ASSET_MAX_BYTES, with OUR content type;
 *  - every answer carries `Content-Security-Policy: sandbox` and `nosniff`, so even an SVG opened
 *    on its own cannot run as convertlyft.example;
 *  - a request needs a token the stats server signed for one workspace, valid for an hour.
 */

export const ASSET_MAX_BYTES = 5 * 1024 * 1024;
export const ASSET_TOKEN_TTL_SECONDS = 3600;
const MAX_REDIRECTS = 3;
const FETCH_TIMEOUT_MS = 8000;

export type AssetKind = 'image' | 'stylesheet' | 'font';

/** Our content type for an upstream one, or null when it is not an image, a stylesheet or a font. */
export function assetType(upstream: string | null): { kind: AssetKind; type: string } | null {
  const t = (upstream ?? '').split(';')[0]!.trim().toLowerCase();
  if (/^image\/(png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp)$/.test(t)) return { kind: 'image', type: t === 'image/jpg' ? 'image/jpeg' : t };
  if (t === 'text/css') return { kind: 'stylesheet', type: 'text/css; charset=utf-8' };
  if (/^(font\/(woff2?|ttf|otf|sfnt)|application\/(font-woff2?|x-font-(woff|ttf|otf)|vnd\.ms-fontobject))$/.test(t)) return { kind: 'font', type: t };
  return null;
}

/** Whether an IP address is a public one (not private, loopback, link-local, CGNAT, multicast or reserved). */
export function isPublicAddress(ip: string): boolean {
  const v = isIP(ip);
  if (v === 4) {
    const [a, b] = ip.split('.').map(Number) as [number, number];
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
    const v4 = (hi: number, lo: number): string => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
    const zeros = (n: number): boolean => h.slice(0, n).every((x) => x === 0);
    if (zeros(8) || (zeros(7) && h[7] === 1)) return false; // :: and ::1
    if ((h[0]! & 0xfe00) === 0xfc00 || (h[0]! & 0xffc0) === 0xfe80 || (h[0]! & 0xff00) === 0xff00) return false; // unique local, link-local, multicast
    // Forms that carry an IPv4 address inside: judged by that address.
    if (zeros(5) && h[5] === 0xffff) return isPublicAddress(v4(h[6]!, h[7]!)); // ::ffff:a.b.c.d (any spelling)
    if (zeros(6)) return isPublicAddress(v4(h[6]!, h[7]!)); // ::a.b.c.d (deprecated compatible form)
    if (h[0] === 0x64 && h[1] === 0xff9b && h.slice(2, 6).every((x) => x === 0)) return isPublicAddress(v4(h[6]!, h[7]!)); // NAT64
    if (h[0] === 0x2002) return isPublicAddress(v4(h[1]!, h[2]!)); // 6to4
    return true;
  }
  return false;
}

/** An IPv6 address as its eight 16-bit groups (a trailing dotted IPv4 included), or null. */
function hextets(ip: string): number[] | null {
  let x = ip.toLowerCase().split('%')[0]!;
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(x);
  if (dotted) {
    const o = dotted[1]!.split('.').map(Number);
    x = x.slice(0, -dotted[1]!.length) + ((o[0]! << 8) | o[1]!).toString(16) + ':' + ((o[2]! << 8) | o[3]!).toString(16);
  }
  const [head, tail] = x.split('::');
  const part = (p: string | undefined): string[] => (p ? p.split(':') : []);
  const hs = part(head);
  const ts = part(tail);
  const fill = x.includes('::') ? 8 - hs.length - ts.length : 0;
  const all = [...hs, ...Array(Math.max(fill, 0)).fill('0'), ...ts].map((g) => parseInt(g, 16));
  return all.length === 8 && all.every((n) => n >= 0 && n <= 0xffff) ? all : null;
}

/** A URL the proxy may fetch: http(s), default port, a host whose every address is public. */
export async function checkTarget(raw: string, resolve: (host: string) => Promise<string[]> = defaultResolve): Promise<URL | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.port && url.port !== '80' && url.port !== '443') return null;
  if (url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal') || host.endsWith('.local')) return null;
  const addrs = isIP(host) ? [host] : await resolve(host).catch(() => []);
  if (addrs.length === 0 || !addrs.every(isPublicAddress)) return null;
  return url;
}

async function defaultResolve(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

/**
 * A fetch whose connection checks the addresses it is about to use: the DNS lookup the socket
 * itself makes is the one that is checked, so nothing can change between the check and the
 * connect. Only what fetchAsset needs: GET, no redirect following, a timeout signal.
 */
export function pinnedFetch(
  resolveAll: (host: string) => Promise<string[]> = defaultResolve,
  allowed: (ip: string) => boolean = isPublicAddress,
): typeof fetch {
  const guard: LookupFunction = (host, opts, cb) => {
    resolveAll(host).then(
      (ips) => {
        if (ips.length === 0 || !ips.every(allowed)) return cb(new Error(`refused address for ${host}`), '', 0);
        const all = ips.map((address) => ({ address, family: isIP(address) }));
        if ((opts as { all?: boolean }).all) (cb as unknown as (e: null, a: typeof all) => void)(null, all);
        else cb(null, all[0]!.address, all[0]!.family);
      },
      (error) => cb(error, '', 0),
    );
  };
  return ((input: string | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const url = new URL(String(input));
      const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
        url,
        { method: 'GET', lookup: guard, headers: init?.headers as Record<string, string>, signal: init?.signal ?? undefined },
        (res) => {
          const headers = new Headers();
          for (const [k, v] of Object.entries(res.headers)) if (v != null) headers.set(k, Array.isArray(v) ? v.join(', ') : String(v));
          const status = res.statusCode ?? 502;
          const body = status === 204 || status === 304 ? null : (Readable.toWeb(res) as ReadableStream<Uint8Array>);
          resolve(new Response(body, { status, headers }));
        },
      );
      req.on('error', reject);
      req.end();
    })) as typeof fetch;
}

export interface FetchedAsset {
  kind: AssetKind;
  type: string;
  body: Uint8Array;
  /** The address the bytes came from (after redirects), for resolving a stylesheet's own url()s. */
  finalUrl: string;
}

/** Fetch an asset under every rule above; null for anything refused or failed. */
export async function fetchAsset(
  raw: string,
  deps: { fetchImpl?: typeof fetch; resolve?: (host: string) => Promise<string[]> } = {},
): Promise<FetchedAsset | null> {
  const doFetch = deps.fetchImpl ?? pinnedFetch();
  let target = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const url = await checkTarget(target, deps.resolve);
    if (!url) return null;
    let res: Response;
    try {
      res = await doFetch(url.toString(), { redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'image/*,text/css,font/*,*/*;q=0.1' } });
    } catch {
      return null;
    }
    // Refused or redirected: the body is never read, and the connection is let go now.
    const drop = (): null => (void res.body?.cancel().catch(() => undefined), null);
    if (res.status >= 300 && res.status < 400) {
      const next = res.headers.get('location');
      drop();
      if (!next) return null;
      target = new URL(next, url).toString();
      continue;
    }
    if (!res.ok) return drop();
    const typed = assetType(res.headers.get('content-type'));
    if (!typed) return drop();
    const declared = Number(res.headers.get('content-length') ?? '0');
    if (declared > ASSET_MAX_BYTES) return drop();
    const body = await readCapped(res, ASSET_MAX_BYTES);
    if (!body) return null;
    return { ...typed, body, finalUrl: url.toString() };
  }
  return null;
}

async function readCapped(res: Response, cap: number): Promise<Uint8Array | null> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => undefined);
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

/**
 * A stylesheet's own url(...) and @import, made absolute against where the sheet came from and
 * sent through the proxy, so its images and fonts load in the sandboxed player too. data: URLs
 * are left alone.
 */
export function rewriteCss(css: string, sheetUrl: string, proxy: (absolute: string) => string): string {
  const abs = (ref: string): string | null => {
    const r = ref.trim();
    if (!r || r.startsWith('data:') || r.startsWith('#')) return null;
    try {
      return new URL(r, sheetUrl).toString();
    } catch {
      return null;
    }
  };
  return css
    .replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (whole, q: string, ref: string) => {
      const a = abs(ref);
      return a ? `url(${q}${proxy(a)}${q})` : whole;
    })
    .replace(/@import\s+(['"])([^'"]+)\1/gi, (whole, q: string, ref: string) => {
      const a = abs(ref);
      return a ? `@import ${q}${proxy(a)}${q}` : whole;
    });
}

/** sha256 hex of bytes or text. */
export const sha256 = (b: Uint8Array | string): string => createHash('sha256').update(b).digest('hex');

/** Where a site's stylesheet copy lives in the replays bucket, by its content. */
export const sheetObjectPath = (ws: string, contentHash: string): string => `assets/${ws}/css/${contentHash}.css`;
/** The tiny pointer from a stylesheet's address to its stored content. */
export const sheetPointerPath = (ws: string, url: string): string => `assets/${ws}/url/${sha256(url)}.json`;

/** A token the stats server signs so the sandboxed player (no cookies) may use the proxy for one workspace. */
export function signAssetToken(ws: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const exp = nowSeconds + ASSET_TOKEN_TTL_SECONDS;
  const mac = createHmac('sha256', secret).update(`replay-asset.${ws}.${exp}`).digest('base64url');
  return `${exp}.${mac}`;
}

export function verifyAssetToken(ws: string, token: string, secret: string, nowSeconds = Math.floor(Date.now() / 1000)): boolean {
  const m = /^(\d{9,12})\.([\w-]{20,})$/.exec(token ?? '');
  if (!m || !secret) return false;
  const exp = Number(m[1]);
  if (exp < nowSeconds || exp > nowSeconds + ASSET_TOKEN_TTL_SECONDS + 60) return false;
  const want = createHmac('sha256', secret).update(`replay-asset.${ws}.${exp}`).digest();
  const got = Buffer.from(m[2]!, 'base64url');
  return got.length === want.length && timingSafeEqual(got, want);
}

/** The headers every proxy answer carries. */
export function assetHeaders(type: string, cacheable: boolean): Record<string, string> {
  return {
    'content-type': type,
    'x-content-type-options': 'nosniff',
    'content-security-policy': "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'",
    'cross-origin-resource-policy': 'cross-origin',
    'access-control-allow-origin': '*',
    // As long as the token in the URL lives, no longer (security review): an expired token's URL is
    // not served from the CDN for days after.
    'cache-control': cacheable ? `public, max-age=${ASSET_TOKEN_TTL_SECONDS}, s-maxage=${ASSET_TOKEN_TTL_SECONDS}` : 'no-store',
  };
}
