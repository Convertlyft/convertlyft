/**
 * The heatmap capture's SSRF guard, fetch-time half (CVL-25 H1), split out of
 * scripts/heatmap-capture.ts so a real Chromium can be pointed at it in a test
 * — the cron itself runs on import and cannot be.
 *
 * WHY THE BROWSER NEVER FETCHES A DOCUMENT ITSELF (security audit 2026-10-16).
 * The first version judged each navigation and then `route.continue()`d it.
 * Both halves of that leaked, MEASURED against Playwright 1.62.1's Chromium
 * (scripts/tests/heatmap-capture-guard.test.ts):
 *  1. Playwright does not call a route handler for a redirect the browser
 *     follows on its own, so a public site_url that 302s to 169.254.169.254
 *     was fetched, photographed and uploaded into the attacker's own heatmap.
 *  2. Chromium resolves the name again, by itself, after the check: a name
 *     whose first answer is public and second is 127.0.0.1 (DNS rebinding)
 *     walked past it.
 * So every navigation (top-level and frames) is fetched HERE, through
 * pinned-fetch — which judges the address the socket actually connects to and
 * never follows a redirect — and handed to the browser with `route.fulfill`.
 *
 * A 3xx is NEVER handed to the browser: measured, Chromium follows a FULFILLED
 * redirect natively too, and that hop skips the handler like any other. So a
 * redirect is judged, the navigation aborted, and the frame sent to the
 * Location afresh (`guardedGoto` for the page, `frame.goto` for a frame) — a
 * new navigation, routed like the first. The cookies a response sets are put
 * into the context first, as the browser would have stored them itself.
 *
 * Subresources (images, scripts, a page's own fetch, WebSockets) are not fetched
 * here. They leave Chromium through the guard proxy the cron launches it behind
 * (scripts/lib/guard-proxy.ts, CVL-990), which opens every connection through
 * the same pinned lookup.
 */
import type { BrowserContext, Page, Response as PageResponse } from 'playwright';
import { navigationVerdict, type NavigationVerdict } from '../../packages/operator/src/ssrf-guard';
import { pinnedFetch } from '../../packages/operator/src/pinned-fetch';

export type Verdict = (url: string) => Promise<NavigationVerdict>;

export type GuardSeams = {
  /** Judges a URL before anything is fetched from it. */
  verdict?: Verdict;
  /** Fetches a document, refusing a private address at connect time. */
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** Per-document fetch budget; the page's own goto timeout bounds the rest. */
  timeoutMs?: number;
};

export type Guard = {
  /** The first refusal, for the failure message. */
  blocked: () => string | null;
  /** A main-frame redirect the guard judged and stopped; read once. */
  takeRedirect: () => string | null;
};

/** Browsers stop at 20; a capture has no business following that many. */
export const MAX_REDIRECTS = 10;

/** Headers that described the wire, not the body pinned-fetch hands back decoded. */
const WIRE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'keep-alive']);

/** Node's socket errors, as the browser's own net:: names — the failure the customer is shown. */
const ABORT_CODES: Record<string, string> = {
  ECONNREFUSED: 'connectionrefused',
  ECONNRESET: 'connectionreset',
  ENOTFOUND: 'namenotresolved',
  EAI_AGAIN: 'namenotresolved',
  ETIMEDOUT: 'timedout',
  TimeoutError: 'timedout',
};

const isRedirect = (res: Response) => res.status >= 300 && res.status < 400 && res.headers.has('location');

type Cookie = Parameters<BrowserContext['addCookies']>[0][number];

/**
 * One Set-Cookie header as the browser would store it, or nothing when the
 * browser would refuse it (a Domain the URL's host does not match). Enough of
 * RFC 6265 for a capture, not a cookie jar: no public-suffix list, because the
 * context lives for one page and holds nothing of ours.
 */
export function parseSetCookie(header: string, url: string): Cookie[] {
  const [pair = '', ...attributes] = header.split(';');
  const eq = pair.indexOf('=');
  if (eq <= 0) return [];
  const { hostname, pathname, protocol } = new URL(url);
  const cookie: Cookie = {
    name: pair.slice(0, eq).trim(),
    value: pair.slice(eq + 1).trim(),
    domain: hostname,
    path: pathname.slice(0, Math.max(1, pathname.lastIndexOf('/'))),
  };
  for (const attribute of attributes) {
    const [rawKey = '', ...rest] = attribute.split('=');
    const key = rawKey.trim().toLowerCase();
    const value = rest.join('=').trim();
    if (key === 'domain' && value) {
      const domain = value.replace(/^\./, '').toLowerCase();
      if (hostname !== domain && !hostname.endsWith(`.${domain}`)) return [];
      cookie.domain = `.${domain}`;
    } else if (key === 'path' && value.startsWith('/')) cookie.path = value;
    else if (key === 'max-age' && /^-?\d+$/.test(value)) cookie.expires = Date.now() / 1000 + Number(value);
    else if (key === 'expires' && cookie.expires === undefined && !Number.isNaN(Date.parse(value))) cookie.expires = Date.parse(value) / 1000;
    else if (key === 'secure') cookie.secure = true;
    else if (key === 'httponly') cookie.httpOnly = true;
    else if (key === 'samesite') {
      const same = value.toLowerCase();
      cookie.sameSite = same === 'strict' ? 'Strict' : same === 'none' ? 'None' : 'Lax';
    }
  }
  // An expired cookie is a deletion; there is nothing in a fresh context to delete.
  if (cookie.expires !== undefined && cookie.expires <= Date.now() / 1000) return [];
  if (cookie.secure && protocol !== 'https:') return [];
  return [cookie];
}

/** Install the guard on a context, before any page is opened. */
export async function guardNavigations(context: BrowserContext, seams: GuardSeams = {}): Promise<Guard> {
  const verdict = seams.verdict ?? ((url: string) => navigationVerdict(url));
  const fetchDocument = seams.fetch ?? pinnedFetch;
  const timeoutMs = seams.timeoutMs ?? 30_000;
  let blocked: string | null = null;
  let redirect: string | null = null;

  await context.route('**/*', async (route, request) => {
    if (!request.isNavigationRequest()) {
      await route.continue();
      return;
    }
    const refuse = async (reason: string) => {
      blocked ??= reason;
      await route.abort('blockedbyclient');
    };
    const url = request.url();
    const decision = await verdict(url);
    if (!decision.allow) return refuse(decision.reason);
    let res: Response;
    try {
      res = await fetchDocument(url, {
        method: request.method(),
        headers: await request.allHeaders(),
        body: request.postData() ?? undefined,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      const e = error as { code?: string; name?: string; message?: string };
      // The connect-time half: the name answered differently than it did a
      // moment ago, and this time the answer was private.
      if (e.code === 'EPRIVATEADDR') return refuse(String(e.message));
      await route.abort(ABORT_CODES[e.code ?? e.name ?? ''] ?? 'failed');
      return;
    }
    // What the browser would have stored had it fetched this itself — a
    // redirect's cookies included, which is what a cookie-check bounce needs.
    // Stored BEFORE the redirect is followed, so the next hop sends them.
    const cookies = res.headers.getSetCookie();
    if (cookies.length > 0) {
      await context.addCookies(cookies.flatMap((header) => parseSetCookie(header, url)));
    }
    if (isRedirect(res)) {
      await res.body?.cancel();
      let next: string;
      try {
        next = new URL(res.headers.get('location')!, url).href;
      } catch {
        return refuse(`redirect to an unparseable Location from ${url.slice(0, 120)}`);
      }
      const nextVerdict = await verdict(next);
      if (!nextVerdict.allow) return refuse(nextVerdict.reason);
      await route.abort('aborted');
      if (request.frame().parentFrame() === null) {
        redirect = next;
      } else {
        // A frame moves afresh too — serving its final body at the address it
        // STARTED at was measured to stall a live Shopify page's load event
        // [removed when published: a note that named a real site or a private business detail]
        // handler must return before the frame can move; context.close() ends
        // a frame that redirects forever.
        request
          .frame()
          .goto(next)
          .catch(() => {
            /* a frame that will not load is still a page worth photographing */
          });
      }
      return;
    }
    const headers: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      if (!WIRE_HEADERS.has(key) && key !== 'set-cookie') headers[key] = value;
    });
    await route.fulfill({ status: res.status, headers, body: Buffer.from(await res.arrayBuffer()) });
  });
  return {
    blocked: () => blocked,
    takeRedirect: () => {
      const next = redirect;
      redirect = null;
      return next;
    },
  };
}

/**
 * `page.goto` that follows the main-frame redirects the guard stopped, each
 * one a fresh, routed navigation, all inside the one time budget.
 */
export async function guardedGoto(page: Page, url: string, guard: Guard, timeoutMs: number): Promise<PageResponse | null> {
  const started = Date.now();
  let target = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    try {
      return await page.goto(target, { waitUntil: 'load', timeout: Math.max(1, timeoutMs - (Date.now() - started)) });
    } catch (error) {
      const next = guard.takeRedirect();
      if (!next) throw error;
      target = next;
    }
  }
  throw new Error(`more than ${MAX_REDIRECTS} redirects from ${url.slice(0, 120)}`);
}

/**
 * Post-load backstop, asked before anything is photographed: the reason the
 * landed page must not be kept, or null. Judges `page.url()` and every hop of
 * the redirect chain the browser reports — so a hop that somehow got past the
 * route handler still never reaches the bucket.
 */
export async function landedRefusal(
  pageUrl: string,
  response: PageResponse | null,
  verdict: Verdict = (url) => navigationVerdict(url),
): Promise<string | null> {
  const urls = [pageUrl];
  for (let request = response?.request() ?? null; request; request = request.redirectedFrom()) {
    urls.push(request.url());
  }
  for (const url of urls) {
    const decision = await verdict(url);
    if (!decision.allow) return decision.reason;
  }
  return null;
}
