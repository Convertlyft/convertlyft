/**
 * SEC-03 — a fetch that judges the address it ACTUALLY connects to.
 *
 * `navigationVerdict` (ssrf-guard.ts) resolves a name and refuses any private
 * answer — but the request that followed resolved the name again on its own.
 * A name whose first answer is public and second is 127.0.0.1 or
 * 169.254.169.254 (DNS rebinding) walked straight past the check.
 *
 * node:http(s) takes a `lookup` for the socket it opens. Judging the address
 * there, in the same callback the connection uses, closes the gap with no new
 * dependency. Keep calling `navigationVerdict` first for its friendly refusal;
 * this is the line that cannot be raced.
 *
 * Fetch-shaped on purpose (url, init) => Promise<Response>, so callers that
 * take a `fetchImpl` swap it in unchanged. Redirects are never followed — a 3xx
 * comes back as itself, the `redirect: 'manual'` the callers already ask for.
 * The body STREAMS, uncapped here: every caller already enforces its own
 * size limit while reading (install-verify, source maps, the CSP check).
 */
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { isBlockedHostname, refusedSignal } from './ssrf-guard';

type Address = { address: string; family: number };
export type Resolve = (
  hostname: string,
  options: { all: true },
  cb: (err: NodeJS.ErrnoException | null, addresses: Address[]) => void,
) => void;

const NULL_BODY = new Set([101, 204, 205, 304]);
// No keep-alive: a pooled socket holds a CLI process (the operator worker's
// --once run, a cron script) open after its work is done. The crawler's
// corpus gate hung at "PASS" on exactly this. Reuse saved is small here.
const AGENTS = { http: new http.Agent({ keepAlive: false }), https: new https.Agent({ keepAlive: false }) };

const systemResolve: Resolve = (hostname, options, cb) =>
  dns.lookup(hostname, options, (err, addresses) => cb(err, (addresses ?? []) as Address[]));

export type PinOptions = { resolve?: Resolve; isBlocked?: (address: string) => boolean };

/**
 * The socket `lookup` that refuses a private answer, and the literal check that goes with it (a literal never
 * reaches a lookup). On its own for the heatmap capture's guard proxy (scripts/lib/guard-proxy.ts, CVL-990), which
 * opens the browser's connections with it: one list of refused ranges for both.
 */
export function pinnedLookupWith(opts: PinOptions = {}) {
  const resolve = opts.resolve ?? systemResolve;
  const isBlocked = opts.isBlocked ?? isBlockedHostname;

  // The socket's own lookup. Node calls it with `all: true` (autoSelectFamily)
  // or without; answer in whichever shape was asked.
  const lookup = (hostname: string, options: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
    resolve(hostname, { all: true }, (err, addresses) => {
      if (err) return cb(err);
      const bad = addresses.find((a) => isBlocked(a.address));
      if (bad) refusedSignal(); // the rebinding case: the verdict before it saw a public answer
      if (bad || addresses.length === 0) {
        const e = new Error(
          bad ? `${hostname} resolves to the private address ${bad.address}` : `${hostname} resolves to no address`,
        ) as NodeJS.ErrnoException;
        e.code = 'EPRIVATEADDR';
        return cb(e);
      }
      if (options?.all) return cb(null, addresses);
      return cb(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
  return { lookup, isBlocked };
}

export function pinnedFetchWith(opts: PinOptions = {}) {
  const { lookup, isBlocked } = pinnedLookupWith(opts);

  return function pinnedFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
    const url = new URL(String(input));
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      return Promise.reject(new Error(`scheme ${url.protocol} is not fetchable`));
    }
    // A literal never reaches `lookup`, so judge it here.
    if (isBlocked(url.hostname)) {
      return Promise.reject(new Error(`${url.hostname} is not a public address`));
    }
    const headers = Object.fromEntries(new Headers(init.headers ?? {}).entries());
    // As fetch does: ask for compression and hand back the DECODED body, so a
    // server that always gzips still reads as HTML to install-verify.
    headers['accept-encoding'] ??= 'gzip, deflate, br';
    const body = init.body == null ? null : String(init.body);
    if (body !== null) headers['content-length'] = String(Buffer.byteLength(body));

    return new Promise<Response>((resolveRes, rejectRes) => {
      const req = (url.protocol === 'https:' ? https : http).request(
        url,
        {
          method: init.method ?? 'GET',
          headers,
          lookup: lookup as never,
          signal: init.signal ?? undefined,
          agent: url.protocol === 'https:' ? AGENTS.https : AGENTS.http,
        },
        (res) => {
          const status = res.statusCode ?? 0;
          const out = new Headers();
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') out.set(k, v);
            // Node hands Set-Cookie over as an array, always; dropping it lost
            // every cookie (the heatmap capture stores them for the browser).
            else if (Array.isArray(v)) for (const item of v) out.append(k, item);
          }
          if (NULL_BODY.has(status) || init.method === 'HEAD') {
            res.resume();
            return resolveRes(new Response(null, { status, headers: out }));
          }
          const coding = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
          const decoder =
            coding === 'gzip' || coding === 'x-gzip' ? zlib.createGunzip()
            : coding === 'deflate' ? zlib.createInflate()
            : coding === 'br' ? zlib.createBrotliDecompress()
            : null;
          const stream: Readable = decoder ? res.pipe(decoder) : res;
          if (decoder) res.on('error', (e) => decoder.destroy(e));
          resolveRes(new Response(Readable.toWeb(stream) as ReadableStream, { status, headers: out }));
        },
      );
      // Like fetch: an aborted request rejects with the signal's own reason.
      req.on('error', (err) => rejectRes(init.signal?.aborted ? init.signal.reason : err));
      req.end(body ?? undefined);
    });
  };
}

/** The production fetch for any request to an address a customer typed. */
export const pinnedFetch = pinnedFetchWith();
