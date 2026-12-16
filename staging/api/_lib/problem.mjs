import { STATUS_CODES } from 'node:http';
import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * Agent Surface S12 (D25 / P9) — what every archived route's answer gets on its
 * way out of the production wrapper.
 *
 * 1. ERRORS ARE RFC 9457 `application/problem+json`. A JSON error body gains
 *    `type` (about:blank: the status says it all), `title` (the status's own
 *    phrase), `status` and `detail` (the body's own sentence), and KEEPS every
 *    key it had — `code` and `error` above all, because clients branch on them.
 *    Done once here rather than in 40-odd routes, so a route cannot forget.
 *    Left alone, on purpose:
 *      - the OAuth door and its metadata: RFC 6749 §5.2 fixes those error
 *        bodies AND their media type (application/json), and a client library
 *        that checks it would stop understanding `invalid_grant`;
 *      - the MCP door: its error bodies are JSON-RPC, which MCP clients read as
 *        application/json;
 *      - a body that already uses one of the four problem names for something
 *        else (a `status: "drafted"`), which would otherwise be overwritten.
 * 2. RATE-LIMIT HEADERS. `lib/quota.ts` notes the figures of the call it just
 *    charged on the slot opened around the handler; they are added here, to
 *    whatever the route answered. Same global symbol on both sides, because the
 *    bundled route and this file are separate module graphs in one process.
 */

export const PROBLEM_JSON = 'application/problem+json; charset=utf-8';
const NOT_PROBLEMS = /^\/api\/(oauth|well-known|mcp)(\/|$)/;
const OWN = ['type', 'title', 'status', 'detail', 'jsonrpc'];

/** The problem document for a JSON error body, or null to leave it as it is. */
export function problemBody(status, body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return null;
  if (OWN.some((key) => key in body)) return null;
  const said = [body.error, body.message, body.reason].find((v) => typeof v === 'string' && v !== '');
  return { type: 'about:blank', title: STATUS_CODES[status] ?? 'Error', status, ...(said ? { detail: said } : {}), ...body };
}

/** A route's answer, with a JSON error body reshaped as a problem. */
export async function asProblem(response, pattern) {
  if (response.status < 400 || NOT_PROBLEMS.test(pattern ?? '')) return response;
  if (!/^application\/json\b/i.test(response.headers.get('content-type') ?? '')) return response;
  const text = await response.text();
  let shaped = null;
  try {
    shaped = problemBody(response.status, JSON.parse(text));
  } catch {
    // Labelled JSON and is not: pass it through as it came.
  }
  const headers = new Headers(response.headers);
  headers.delete('content-length');
  if (shaped) headers.set('content-type', PROBLEM_JSON);
  return new Response(shaped ? JSON.stringify(shaped) : text, { status: response.status, statusText: response.statusText, headers });
}

const SLOT = Symbol.for('convertlyft.rate-limit-headers');

/** Run a handler with a rate-limit slot open; returns its response and the
 *  headers the quota noted (or none, when the call charged nothing). */
export async function withRateLimitSlot(run) {
  globalThis[SLOT] ??= new AsyncLocalStorage();
  const store = {};
  const response = await globalThis[SLOT].run(store, run);
  return { response, rateLimit: store.headers ?? {} };
}
