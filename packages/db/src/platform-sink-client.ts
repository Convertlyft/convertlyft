/**
 * THE PLATFORM SINKS — the caller's half (admin slice A6, migration 0258).
 *
 * One bounded POST to the prod-only internal endpoint
 * (`staging/api/internal/sink.mjs`), which writes the platform errors table and
 * the email log. ZERO DEPENDENCIES, for the reason `server-errors.ts` gives: it is
 * imported by relative path and vendored by esbuild into functions with no
 * install step, so nothing here may pull in `pg`. The rules about what a row
 * holds live on the other side, in `platform-sinks.ts`.
 *
 * Off unless `CVL_SINK_SECRET` is set (dev, tests and staging leave it unset).
 * `CVL_SINK_URL` overrides the production address. NEVER THROWS: a reporter
 * that can fail is a second outage stacked on the first.
 */

export const SINK_URL_DEFAULT = 'https://convertlyft.example/api/internal/sink';
const SINK_TIMEOUT_MS = 2000;

export interface SinkPostOptions {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
}

/**
 * Posts the sink refused or never reached, this process. A failure here is
 * said on stderr and counted, NEVER captured: capture posts to this sink, so
 * capturing its own failure would recurse exactly when the sink is down.
 */
let sinkFailures = 0;
export function sinkFailureCount(): number {
  return sinkFailures;
}

/**
 * CVL-934: Vercel's waitUntil for the request in flight, read the way @vercel/functions' getContext() reads it (the
 * runtime's own symbol), so this file still imports nothing. Null off Vercel, or when there is no request.
 */
const REQUEST_CONTEXT = Symbol.for('@vercel/request-context');
type WaitUntil = (promise: Promise<unknown>) => void;
export function requestWaitUntil(): WaitUntil | null {
  try {
    const holder = (globalThis as unknown as Record<symbol, { get?: () => { waitUntil?: WaitUntil } | undefined } | undefined>)[REQUEST_CONTEXT];
    const ctx = holder?.get?.();
    return typeof ctx?.waitUntil === 'function' ? (promise) => ctx.waitUntil!(promise) : null;
  } catch {
    return null;
  }
}

function noteSinkFailure(why: string): void {
  sinkFailures += 1;
  try {
    console.error(`[cvl-sink] post failed (${why.slice(0, 200)}); ${sinkFailures} this process`);
  } catch { /* never the second outage */ }
}

/**
 * True when the endpoint accepted the post. CVL-934: the post is handed to the request's waitUntil, so a post nobody
 * awaits (a throttled signal) is not frozen with the instance when the response goes out.
 */
let saidContext = false;
export function postToSink(body: unknown, opts: SinkPostOptions = {}): Promise<boolean> {
  const post = send(body, opts);
  try {
    const waitUntil = requestWaitUntil();
    // CVL-934: once per instance, so the logs prove the runtime sets the context (or show the fix is a no-op).
    if (!saidContext) {
      saidContext = true;
      console.log(`[cvl-sink] request context: ${waitUntil ? 'found' : 'not found'}`);
    }
    waitUntil?.(post);
  } catch { /* never the second outage */ }
  return post;
}

async function send(body: unknown, opts: SinkPostOptions): Promise<boolean> {
  const started = Date.now();
  try {
    const env = opts.env ?? process.env;
    const secret = env.CVL_SINK_SECRET;
    if (!secret) return false;
    const res = await (opts.fetchImpl ?? fetch)(env.CVL_SINK_URL || SINK_URL_DEFAULT, {
      method: 'POST',
      headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(SINK_TIMEOUT_MS),
    });
    if (!res.ok) noteSinkFailure(`status ${res.status}`);
    return res.ok;
  } catch (error) {
    // CVL-934: an abort far past the limit means the instance was frozen with the post in flight, not a slow sink.
    const ms = Date.now() - started;
    if (error instanceof Error && error.name === 'TimeoutError' && ms > 2 * SINK_TIMEOUT_MS) {
      try {
        console.error(`[cvl-sink] post outlived its request: aborted after ${Math.round(ms / 1000)} s, the instance was frozen; not counted`);
      } catch { /* never the second outage */ }
    } else {
      noteSinkFailure(error instanceof Error ? error.message : String(error));
    }
    return false;
  }
}

/** `owner@example.com` → `o***@example.com`. Idempotent; anything else → `***`. */
export function maskRecipient(email: string): string {
  const m = /^([^@\s]+)@([^@\s]+\.[^@\s]+)$/.exec(email.trim().toLowerCase());
  if (!m) return '***';
  return `${m[1]!.slice(0, 1)}***@${m[2]!.slice(0, 190)}`;
}

/** What a send may say about itself for the log. Never sent to Resend. */
export interface EmailLogTag {
  /** welcome, digest, lifecycle, scan_report, token_expiry, team … */
  lane?: string;
  workspaceId?: string | null;
  userId?: string | null;
  /** CVL-388 S23: which kind of email (email_prefs categories, or account), for per-kind email health. */
  category?: string | null;
}

/**
 * One the email log row for one send, from either Resend lane. The address is
 * masked HERE, so the full address never leaves the sending process.
 */
export async function reportEmailSend(
  defaultLane: string,
  message: { to: string; idempotencyKey?: string; log?: EmailLogTag },
  result: { ok: true; id?: string } | { ok: false; error: string },
  opts: SinkPostOptions = {},
): Promise<void> {
  await postToSink(
    {
      type: 'email',
      entry: {
        lane: message.log?.lane ?? defaultLane,
        to: maskRecipient(message.to),
        workspaceId: message.log?.workspaceId ?? null,
        userId: message.log?.userId ?? null,
        category: message.log?.category ?? null,
        resendId: result.ok ? result.id ?? null : null,
        idempotencyKey: message.idempotencyKey ?? null,
        ok: result.ok,
        error: result.ok ? null : result.error,
      },
    },
    opts,
  );
}
