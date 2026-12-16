// C8 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.1, decision Q15) — the
// one in-memory cache every `useLiveJson` read goes through.
//
// One key per URL, so readers of the same URL share one request: /insights
// was read by five components (askShell, MenuContent, WhatToDo,
// ReplaysGrid, ReplayRoom), 2 to 4 requests per load. A revisit paints the
// kept answer on its first render and, once that answer is past its
// freshness, reads again behind it.
//
// IN MEMORY ONLY (Q15). No answer is written to IndexedDB or localStorage: a
// reload starts empty, and sign-out reloads (auth.js), so nothing crosses
// users. Every URL carries its workspace (`?ws=`), so nothing crosses sites.
// The one thing kept in localStorage is C7's boot hint (shell/boot-hint.js):
// a workspace id, no figures, an owner decision noted on its PR.
import { QueryClient } from '@tanstack/react-query';

// The dashboard's reads (the live server and the connect service) carry no
// API version of their own: `Convertlyft-API-Version` is set only on the
// public docs documents (.archive/web/lib/api-version.ts). This is the
// client's own contract number for the JSON these reads return, in every key,
// so a change to a payload's shape can retire every kept answer by bumping it.
export const LIVE_API_VERSION = 1;

// How long an answer is fresh: inside it, a revisit sends no request. Matches
// the live server's own cache for these routes (server.mjs `ttl`), so a fresh
// answer is one the server would have sent again anyway. Everything else is
// stale at once: shown at once from the cache, and read again behind it.
/** @type {Array<[RegExp, number]>} */
const FRESH = [
  [/^\/(live|events-recent)$/, 10_000],
  [/^\/insights$/, 30_000],
  [/^\/analytics$/, 60_000],
];

// Sign-in, billing and account reads are never kept or shared: a stale
// balance or a stale "signed in" must never be shown.
const NEVER_CACHED = /^\/(api\/auth|auth|api\/account-status|connect\/billing|connect\/usage)(\/|$)/;

// Not re-read when the window regains focus: /connect/install/detect makes
// the server fetch the customer's own homepage, and /session is a whole
// recording's events. Both are read again on a remount, as before.
const NO_FOCUS_READ = /^\/(connect\/install\/detect|session)$/;

const parse = (url) => new URL(url, 'http://local');
const pathOf = (url) => parse(url).pathname;

// C7: a read the shell started alongside the session check (dashboard/
// startup.js) counts as fresh for its first seconds, so the dashboard mounting
// a moment later takes that answer instead of asking again.
const STARTUP_FRESH_MS = 10_000;
const startedAtBoot = new Map();
export const markStartupRead = (url) => startedAtBoot.set(url, Date.now());

export function freshnessFor(url) {
  const path = pathOf(url);
  const hit = FRESH.find(([re]) => re.test(path));
  const at = startedAtBoot.get(url);
  const boot = at !== undefined && Date.now() - at < STARTUP_FRESH_MS ? STARTUP_FRESH_MS : 0;
  return Math.max(hit ? hit[1] : 0, boot);
}

export const neverCached = (url) => NEVER_CACHED.test(pathOf(url));

const KEEP_MS = 5 * 60_000;

export const refetchOnFocus = (url) => !NO_FOCUS_READ.test(pathOf(url));

// One-off keys are dropped as soon as nothing shows them: a recording's events
// are read once per recording, and a `?v=` url is a cache-buster that the next
// write replaces, so keeping either only holds memory.
export function keptFor(url) {
  const u = parse(url);
  return u.pathname === '/session' || u.searchParams.has('v') ? 0 : KEEP_MS;
}

export const liveKey = (url) => ['live', LIVE_API_VERSION, url];

export const liveQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // A failed read is reported at once, as before; "Try again" is the retry.
      retry: false,
      gcTime: KEEP_MS,
    },
  },
});
// Subscribes the client to the focus and online managers, so the tab coming
// back re-reads what is stale (and, for a poll, reads at once: C2).
liveQueryClient.mount();

/**
 * One read. A non-2xx status or an `{error}` body throws, carrying the status (0 when nothing answered).
 * `signal` (L14): TanStack's, fired when no reader on screen waits any more; the server then stops its query.
 */
export async function readJson(url, signal) {
  let status = 0;
  let archived = null;
  try {
    const res = await fetch(url, signal ? { signal } : undefined);
    status = res.status ?? 0;
    if (!res.ok) {
      // CVL-582 S17c (review of #2031): a range that reaches a month the site archived answers 400 with its own sentence
      // (code 'archived'); kept, so a room says it instead of "couldn't load".
      const refusal = await res.json().catch(() => null);
      if (refusal?.code === 'archived' && typeof refusal.error === 'string') archived = { line: refusal.error, months: refusal.months ?? [] };
      throw new Error(String(res.status));
    }
    const body = await res.json();
    if (body && body.error) throw new Error(String(body.error));
    return body;
  } catch {
    throw Object.assign(new Error('live read failed'), { status, ...(archived ? { archived } : {}) });
  }
}
