import { captureAndSend, type CaptureSendOptions, type CapturedError } from "@convertlyft/db/server-errors";

/**
 * The Shopify app's server errors, into the platform error capture (alerting spine PR5): the same
 * captureAndSend connect and mcp use — stderr always, Sentry when SENTRY_DSN is set, the platform
 * errors table when CVL_SINK_SECRET is set — under the service name 'shopify'.
 *
 * Called from entry.server.tsx: React Router's handleError (loaders, actions, webhooks) and the
 * stream's onError (rendering). A thrown Response is control flow — Shopify's auth redirects and
 * bounces are thrown Responses — and an aborted request is the visitor leaving; neither is captured.
 *
 * NO PII. Context is the method and the path only: the shop and host ride in the query string,
 * which is dropped. An error's own message can carry what the code had in hand (a shop owner's
 * email from the shop query, say), so email addresses are masked in the message and stack.
 */
export const SERVICE = "shopify";

const EMAIL = /[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}/gi;
const scrub = (text: string) => text.replace(EMAIL, "[email]");

/** The error with any email address masked; a non-Error is turned into one. */
export function scrubbed(error: unknown): Error {
  const source = error instanceof Error ? error : new Error(String(error));
  const out = new Error(scrub(source.message));
  out.name = source.name;
  if (source.stack) out.stack = scrub(source.stack);
  return out;
}

/** Vercel's per-request waitUntil (what @vercel/functions reads), so the post outlives the response. */
function keepAlive(work: Promise<unknown>): void {
  const store = (globalThis as Record<symbol, { get?: () => { waitUntil?: (p: Promise<unknown>) => void } } | undefined>)[
    Symbol.for("@vercel/request-context")
  ];
  store?.get?.()?.waitUntil?.(work);
}

/** Capture one server error of the app. Never throws; resolves null when it is not an error to report. */
export function reportShopifyError(
  error: unknown,
  request: Request,
  opts?: CaptureSendOptions,
): Promise<CapturedError | null> {
  if (error instanceof Response || request.signal.aborted) return Promise.resolve(null);
  let path = "unknown";
  try {
    path = new URL(request.url).pathname;
  } catch {
    /* keep "unknown" */
  }
  const work = captureAndSend(SERVICE, scrubbed(error), { method: request.method, path }, opts);
  keepAlive(work);
  return work;
}
