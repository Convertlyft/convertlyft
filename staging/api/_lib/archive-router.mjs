import { AsyncLocalStorage } from 'node:async_hooks';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { PROBLEM_JSON, asProblem, problemBody, withRateLimitSlot } from './problem.mjs';
import { privateReply } from './respond.mjs';
import { renewSession } from './session-renew.mjs';
import { viewAsCookie } from './view-as-token.mjs';

/**
 * The compatibility runtime behind the archived Next API surface, so
 * convertlyft.example can cut over to the vite build in `staging/` without breaking
 * a live contract.
 *
 * WHY A SHARED RUNTIME AND NOT 83 WRAPPERS. The `staging/api/*` wrappers that
 * already exist are gates — they add a session door, a workspace check, an
 * owner token — and each is worth hand-writing because each says something. A
 * wrapper that exists only to re-export a handler says nothing, and 83 of them
 * is 83 places for a signature to drift from the thing it wraps. The archived
 * handlers are already Web-standard (`(req: Request, ctx?: { params:
 * Promise<...> }) => Promise<Response>`); what they were missing was never a
 * wrapper, it was the node<->Web adapter Next used to do. That is this file.
 * The per-route files are GENERATED (`scripts/build-staging.mjs`), four lines
 * each, and every one of them calls straight into `serveArchivedRoute` below —
 * so there is still exactly one adapter, and nothing to drift.
 *
 * WHY THERE IS A FILE PER ROUTE AT ALL, MEASURED. `[[...path]].mjs` in
 * Vercel's zero-config `/api` directory MATCHES EXACTLY ONE SEGMENT. It is not
 * a spread — the whole bracket group is treated as a single dynamic segment.
 * Measured on the live staging deployment, 2026-08-23: `/api/ingest`,
 * `/api/mcp`, `/api/board` and `/api/workspaces` all answered through a root
 * `[[...path]].mjs`, while `/api/reports/kpi`, `/api/public/llms` and
 * `/api/tokens/device/code` all 404'd. It is not specific to that file and not
 * new: this repo's own `connect/[[...path]].mjs` serves `/api/connect/channels`
 * and 404s `/api/connect/github/install`, and `seo/`/`stats/` behave the same.
 * Real nested FILES route at depth perfectly well (`auth/[provider]/start.mjs`
 * answers `/api/auth/google/start`), so the fix is to let the platform's own
 * filesystem routing do the matching — the same shape the Next app had.
 *
 * WHAT IT DOES NOT DO: it adds no gate. Every archived handler authorises
 * itself (`authorizeSessionWorkspace`, the HMAC on the GitHub webhook, the
 * public-key lookup on `/api/ingest`), and putting a second, different door in
 * front of them here would be a second answer to "who may read this" that
 * nobody reconciles. The wrappers keep their doors; this keeps none.
 *
 * PRECEDENCE. A native wrapper always wins: the build asks whether any
 * hand-written file already claims an archived route's URL and, if one does,
 * generates nothing for it rather than shadowing it. `/api/auth/google/start`
 * stays with `auth/[provider]/start.mjs`; `/api/connect/channels` stays with
 * `connect/[provider].mjs`.
 *
 * A REWRITE DESTINATION MUST BE A COMMITTED FILE, MEASURED. A `vercel.json`
 * rewrite whose destination is a GENERATED (gitignored) file is SILENTLY
 * DROPPED — the rule never fires and the request falls through to the static
 * `404.html`, not to this router's `{"error":"not_found"}`, which is how we
 * know the function is never reached. Probed on the live deployment 2026-08-24,
 * one config, one source shape, only the destination differing:
 *
 *   /probe-stat2  -> /api/auth/logout      committed, static   => 405 WORKS
 *   /probe-native -> /api/stats/summary    committed, dynamic  => 401 WORKS
 *   /probe-static -> /llms.txt             committed, static   => 200 WORKS
 *   /probe-has2   -> /llms.txt   (has:host) committed          => 200 WORKS
 *   /probe-generated -> /api/public/llms   GENERATED           => 404 FAILS
 *   /probe-p/:x   -> /api/public/:x        GENERATED           => 404 FAILS
 *   /probe-dyn    -> /api/mcp/w/xyz        GENERATED, dynamic  => 404 FAILS
 *
 * Not the build cache (reproduced with `--force`, "Skipping build cache" in the
 * log) and not `staging/api/.gitignore` (reproduced with that file deleted from
 * disk). The functions deploy either way — `vercel inspect` lists them as λ and
 * every one answers a direct request. It is the REWRITE that is discarded.
 *
 * That is why six route files under `staging/api` are hand-written and
 * committed rather than generated: `mcp.mjs`, `mcp/w/[workspaceId].mjs`, the
 * two `well-known/oauth-protected-resource*` files, `public/llms-full.mjs` and
 * `public/capabilities.mjs`. They are the same three lines a generated one is;
 * the only thing that matters is that git tracks them. The generator skips them
 * as native overrides, and `scripts/tests/420-vercel-rewrite-destinations.test.ts`
 * derives the list from `staging/vercel.json` so a rewrite added without a
 * committed wrapper fails in CI instead of going dark in production.
 */

// --- matching ----------------------------------------------------------------

/** `/api/a/b/` and `/api/a/b` are the same route; `/` stays `/`. */
function segments(pathname) {
  const trimmed = pathname.length > 1 && pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  return trimmed.split('/').filter((s) => s !== '');
}

const isDynamic = (segment) => segment.startsWith('[') && segment.endsWith(']');

/**
 * STATIC WINS. `/api/workspaces/list` and `/api/workspaces/[id]` are both three
 * segments and both match `/api/workspaces/list`; the literal one is the one
 * that was written on purpose, and the dynamic one would hand `id="list"` to a
 * UUID check and answer 400 for a route that works. Candidates are compared
 * segment by segment from the LEFT — the first position where one is literal
 * and the other is a capture decides it, which is the same order a human reads
 * the URL in and the same order Next resolved.
 *
 * At REQUEST time this rule is now Vercel's, because there is a file per route
 * and the platform picks it. The rule still lives here because the BUILD asks
 * this same question, of the same table shape: "does any hand-written wrapper
 * already claim this archived URL?" `/api/auth/google/start` is claimed by
 * `auth/[provider]/start.mjs` and `/api/auth/login` is claimed by nothing, and
 * getting that backwards either shadows a live gate or drops a live route.
 */
function moreSpecific(a, b) {
  for (let i = 0; i < a.length; i += 1) {
    const aDyn = isDynamic(a[i]);
    const bDyn = isDynamic(b[i]);
    if (aDyn !== bDyn) return aDyn ? b : a;
  }
  return a;
}

/**
 * Match a pathname against the generated table.
 *
 * A `[x]` captures EXACTLY ONE segment — there is no catch-all in the archived
 * surface, so a pattern and a path that disagree on length never match, and
 * `/api/tokens/device/token` can never be swallowed by `/api/tokens/[id]`.
 *
 * Returns `{ pattern, params, load }` or null. `params` is a plain object; the
 * handlers await `ctx.params`, so the caller is the one that wraps it.
 */
export function matchRoute(table, pathname) {
  const parts = segments(pathname);
  let best = null;
  for (const pattern of Object.keys(table)) {
    const shape = segments(pattern);
    if (shape.length !== parts.length) continue;
    let ok = true;
    for (let i = 0; i < shape.length; i += 1) {
      if (isDynamic(shape[i])) continue;
      if (shape[i] !== parts[i]) {
        ok = false;
        break;
      }
    }
    if (!ok) continue;
    best = best === null ? shape : moreSpecific(best, shape);
  }
  if (best === null) return null;

  const params = {};
  for (let i = 0; i < best.length; i += 1) {
    if (isDynamic(best[i])) params[best[i].slice(1, -1)] = decodeURIComponent(parts[i]);
  }
  const pattern = `/${best.join('/')}`;
  return { pattern, params, load: table[pattern] };
}

// --- node request -> Web Request ---------------------------------------------

/**
 * The absolute URL the handler sees. A Web `Request` requires one and node
 * gives us only the path, so it is rebuilt from the proxy's own headers —
 * `x-forwarded-proto` for the scheme, `host` for the authority. Both are
 * written by Vercel's edge in front of this function.
 *
 * This matters beyond cosmetics: `/api/mcp` is reached in production as
 * `mcp.convertlyft.example/mcp`, and the OAuth metadata routes echo their own
 * origin back to the client. A URL rebuilt as `localhost` would advertise
 * localhost as the resource server.
 */
export function requestUrl(req) {
  const headers = req.headers ?? {};
  const first = (value) => String(value ?? '').split(',')[0].trim();
  const proto = first(headers['x-forwarded-proto']) || 'https';
  const host = first(headers.host) || first(headers['x-forwarded-host']) || 'localhost';
  return new URL(req.url ?? '/', `${proto}://${host}`);
}

/** How much of a body this router will hold in memory before refusing it. The
 *  event lane's own ceiling is smaller and enforced by the handler; this is the
 *  wall in front of `Buffer.concat`, not a business rule. */
export const MAX_BODY = 8 * 1024 * 1024;

/**
 * Per-route overrides of `MAX_BODY`, keyed by the exact pattern
 * `serveArchivedRoute` is called with. `/api/sourcemaps` uploads a whole
 * source map (original source included), which the route's own ceiling
 * already caps at 20 MB (`.archive/web/app/api/sourcemaps/route.ts:32`) — a
 * check this router's flat 8 MB wall answered 413 before that code ever ran.
 * Every other route keeps `MAX_BODY`.
 */
const ROUTE_BODY_LIMITS = {
  '/api/sourcemaps': 20 * 1024 * 1024,
};

/** The request body as raw BYTES. Never parsed, never decompressed, never
 *  assumed to be JSON: `/api/ingest` accepts `text/plain` from a beacon and a
 *  gzipped body it gunzips itself, and a router that JSON.parsed on the way
 *  through would break both. Resolves null past the ceiling. */
function readRawBody(req, max = MAX_BODY) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      size += buf.length;
      if (size > max) return finish(null);
      chunks.push(buf);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}

/** Build the Web `Request` the archived handler expects. Returns null when the
 *  body exceeded `max` (`MAX_BODY`, or a route's own override) — the caller
 *  answers 413. */
export async function toWebRequest(req, url = requestUrl(req), max = MAX_BODY, signal = undefined) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers ?? {})) {
    if (value === undefined) continue;
    // node hands repeated headers back as an array; `set-cookie` is the one
    // that reaches a request that way, and joining it would corrupt it.
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else headers.set(name, String(value));
  }
  const method = (req.method ?? 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers, signal });

  const body = await readRawBody(req, max);
  if (body === null) return null;
  return new Request(url, { method, headers, body, signal });
}

// --- Web Response -> node response -------------------------------------------

/**
 * Write a Web `Response` back out. Two things here are load-bearing.
 *
 * SET-COOKIE. `headers.get('set-cookie')` returns every cookie JOINED WITH A
 * COMMA, which is a single malformed cookie — the login routes set an account
 * cookie AND a session cookie in one response, so joining them logs nobody in.
 * `getSetCookie()` is the accessor that keeps them separate, and node's
 * `setHeader` takes the array verbatim.
 *
 * STREAMS ARE PIPED, NOT BUFFERED. `/api/mcp` answers over SSE and
 * `/api/events/stream` is an event stream; buffering the body would hold every
 * chunk until the stream closed, which for a transport that stays open is
 * forever. `pipeline` also propagates a client disconnect back to the handler's
 * stream instead of leaking it.
 */
export async function sendWebResponse(res, response) {
  res.statusCode = response.status;
  for (const [name, value] of response.headers) {
    if (name.toLowerCase() === 'set-cookie') continue;
    res.setHeader(name, value);
  }
  const cookies = typeof response.headers.getSetCookie === 'function' ? response.headers.getSetCookie() : [];
  if (cookies.length > 0) res.setHeader('set-cookie', cookies);

  if (!response.body) {
    res.end();
    return;
  }
  await pipeline(Readable.fromWeb(response.body), res);
}

// --- the dispatch ------------------------------------------------------------

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8' };

function fail(res, status, body, headers = {}) {
  res.statusCode = status;
  for (const [name, value] of Object.entries({ ...JSON_HEADERS, ...headers })) res.setHeader(name, value);
  res.end(JSON.stringify(body));
}

/** S12: the wrapper's own refusals are RFC 9457 problems, like the routes'. */
function failProblem(res, status, body, headers = {}) {
  fail(res, status, problemBody(status, body) ?? body, { ...headers, 'content-type': PROBLEM_JSON });
}

/** The methods a route module actually exports — some are `export const GET =
 *  handler(...)`, not `export function`, so this asks the module, not the source. */
const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
function allowed(mod) {
  return METHODS.filter((m) => typeof mod[m] === 'function');
}

/**
 * The dynamic captures for a BOUND pattern — the params the handler awaits.
 *
 * `req.query` FIRST, and this is the load-bearing part. A rewrite reaches a
 * function without the function's own path: `/mcp/w/:workspaceId` on the MCP
 * host rewrites to `/api/mcp/w/:workspaceId`, and what `req.url` shows there is
 * not something this file can rely on. Vercel resolves the destination's
 * `:workspaceId` and puts it in `req.query`, which is the platform telling us
 * the answer directly instead of us re-deriving it from a URL that may be the
 * SOURCE path. Re-parsing `req.url` is what made the advertised MCP paths 404.
 *
 * The URL is the FALLBACK, for the direct-request case (`/api/mcp/w/ws-1` with
 * no rewrite in front of it) and for any runtime that does not populate
 * `req.query` at all. Query values can be arrays when a name repeats; a route
 * segment is one value, so the first is taken.
 *
 * A name that neither source supplies is simply absent — the handler sees
 * `undefined`, which is what it would have seen from Next for a segment that
 * was not there.
 */
export function boundParams(req, pattern, url = requestUrl(req)) {
  const names = segments(pattern).filter(isDynamic).map((s) => s.slice(1, -1));
  if (names.length === 0) return {};

  const params = {};
  const query = req.query ?? {};
  for (const name of names) {
    const value = query[name];
    if (value !== undefined && value !== null) params[name] = String(Array.isArray(value) ? value[0] : value);
  }
  if (names.every((name) => name in params)) return params;

  const hit = matchRoute({ [pattern]: null }, url.pathname);
  if (hit) for (const name of names) if (!(name in params)) params[name] = hit.params[name];
  return params;
}

/**
 * What every route file calls — generated or hand-written, they are the same
 * three lines. The platform already decided this file serves this request, so
 * there is no matching left to do: bind the pattern, read the captures, run it.
 *
 * IT NEVER RE-MATCHES THE PATH TO DECIDE WHETHER TO ANSWER. An earlier version
 * 404'd when `req.url` did not look like the bound pattern, which is wrong the
 * moment a rewrite is involved — the whole point of `/mcp` on the MCP host is
 * that the URL is NOT `/api/mcp`. This file was routed here; it answers.
 *
 * The Web `Request` still carries whatever URL actually arrived, because that
 * is what the client asked for and two archived handlers echo it back: the
 * OAuth metadata routes advertise their own origin, and on the MCP host the
 * advertised path is the right one to echo.
 *
 * `load` is a thunk, not a static import, for one reason: a module that throws
 * while initialising (a missing env var, a bad migration constant) does it
 * INSIDE this try, so the client gets a 500 with a shape and the platform log
 * gets the cause. A static import would throw before the handler existed and
 * take the function down with nothing written anywhere useful.
 */
export async function serveArchivedRoute(req, res, pattern, load) {
  // CVL-968 (a): the request type its database waits count under (pool-wait.mjs reads this store): the ROUTE FILE's
  // pattern, never the URL, so no site path or id reaches db_pool_wait_daily. Per request, not per instance: one
  // instance serves concurrent requests.
  const kinds = (globalThis.__cvlPoolKindAls ??= new AsyncLocalStorage());
  return kinds.run(pattern, () => serveRoute(req, res, pattern, load));
}

async function serveRoute(req, res, pattern, load) {
  // C23: never a shared cache, refusals included. A route that sets its own policy overwrites this
  // (sendWebResponse copies its headers after).
  privateReply(res);
  try {
    const mod = await load();
    const method = (req.method ?? 'GET').toUpperCase();
    const handler = mod[method];
    if (typeof handler !== 'function') {
      // Say WHICH methods this route answers rather than only that this one is
      // wrong — an agent reading `/api/mcp` gets `allow: POST` instead of a
      // guess. `HEAD` is not synthesised from `GET`: the archived handlers never
      // did, and inventing one here would send a body node then discards.
      return failProblem(res, 405, { error: 'method_not_allowed' }, { allow: allowed(mod).join(', ') });
    }

    // A client that goes away before the answer is written aborts `request.signal`,
    // so a handler that waits (the MCP door's public scan, Agent Surface S5) can
    // stop waiting. A response that finished first aborts nothing.
    const gone = new AbortController();
    res.on?.('close', () => { if (!res.writableFinished) gone.abort(); });
    // CVL-388 S0b-0: the platform puts this file's own `[segment]` into the
    // query (`?name=cvl_kpi`, like `?path=` in seo/[path].mjs). It is the
    // route's, not the caller's: GET /api/tools/<name> refused every read
    // with '"name" is not an argument' until it was taken off here.
    // CVL-618: a session about to expire is renewed before the handler reads the cookie (session-renew.mjs); the
    // request it is handed already carries the new token. A view-as read is the admin's own grant: never renewed.
    if (!viewAsCookie(req)) await renewSession(req, res);
    const params = boundParams(req, pattern);
    const url = requestUrl(req);
    for (const [name, value] of Object.entries(params)) {
      if (url.searchParams.get(name) === value) url.searchParams.delete(name);
    }
    const request = await toWebRequest(req, url, ROUTE_BODY_LIMITS[pattern] ?? MAX_BODY, gone.signal);
    if (request === null) return failProblem(res, 413, { error: 'body_too_large' });

    // `params` is a PROMISE. Next made it one when it became async, the archived
    // handlers all `await ctx.params`, and handing them a plain object would work
    // by accident today and break the day one of them destructures it.
    // S12: the rate-limit slot around the handler, then errors as problem+json.
    const { response, rateLimit } = await withRateLimitSlot(() => handler(request, { params: Promise.resolve(params) }));
    for (const [name, value] of Object.entries(rateLimit)) res.setHeader(name, value);
    await sendWebResponse(res, await asProblem(response, pattern));
  } catch (cause) {
    // The cause goes to the platform log with the path that produced it; the
    // client gets a shape and nothing else. An archived handler that throws a
    // pg error would otherwise put the connection string in a 500 body.
    console.error('[cvl-archive-route]', pattern, req.method, req.url, cause);
    // MVP launch S9: the same failure goes to Sentry, awaited because a post
    // still in flight when a function answers may be dropped. The pattern is
    // sent, never the url — a query string can carry a token. Loaded lazily:
    // the bundle is a build output and a clean checkout has none.
    try {
      const { captureAndSend } = await import('../../vendor/db/server-errors.mjs');
      await captureAndSend('web', cause, { route: pattern, method: req.method ?? null });
    } catch { /* the reporter must never be the second outage */ }
    if (res.headersSent || res.writableEnded) return res.end();
    failProblem(res, 500, { error: 'internal_error' });
  }
}

export { fail as failJson };
