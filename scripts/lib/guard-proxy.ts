/**
 * The heatmap capture's SSRF guard, connection half (CVL-990 F2b; pen-test round 2, 24 Nov 2026).
 *
 * capture-guard.ts fetches every DOCUMENT in Node. Everything else a page asks for (an image, a script, its own
 * fetch(), a WebSocket) leaves Chromium, which resolves names itself. MEASURED on Playwright 1.62.1's Chromium 151:
 * all that kept a public page from a private address there was Chromium's own Local Network Access check. With it
 * off, the page read an HTTP service on loopback; behind any proxy Chromium does not apply it at all.
 *
 * So the capture's Chromium is launched behind THIS proxy. Chromium hands it each host name, and the socket is opened
 * with pinned-fetch's lookup, which refuses a private answer in the callback the connection uses: the address judged
 * is the address used. A literal never reaches a lookup, so it is judged first. Chromium's check is not in play
 * behind a proxy; this is the guard, and scripts/tests/heatmap-capture-guard.test.ts is what holds it.
 *
 * Modelled on the crawler's (spider repo, src/crawler/guard-proxy.ts). Bound to 127.0.0.1, one per run, and closed
 * with the browser.
 */
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { Browser, BrowserType } from 'playwright';
import { pinnedLookupWith, type PinOptions } from '../../packages/operator/src/pinned-fetch';

export type GuardProxy = {
  server: string;
  /** Requests that arrive from now on belong to this site's capture. */
  forSite: (site: string) => void;
  /** How many requests the guard refused, per site. A count only: what a page asked for is the customer's. */
  refused: ReadonlyMap<string, number>;
  close: () => Promise<void>;
};

/** A tunnel that was not opened: 403 when the guard refused the address, 502 when the site could not be reached. */
const noTunnel = (status: string) => `HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`;
const REFUSED = noTunnel('403 Forbidden');
/** Said to the proxy, not to the site. */
const FOR_PROXY = new Set(['proxy-connection', 'proxy-authorization']);
/** WebRTC may use UDP only through a proxy, so never at all here: a page's ICE/STUN cannot reach a private address. */
export const WEBRTC_PROXIED_ONLY = '--force-webrtc-ip-handling-policy=disable_non_proxied_udp';

export async function guardProxyWith(opts: PinOptions = {}): Promise<GuardProxy> {
  const { lookup, isBlocked } = pinnedLookupWith(opts);
  const tunnels = new Set<net.Socket>();
  // Counted under the site that was being captured when the request ARRIVED: a slow lookup may answer after the next capture began.
  let site = '';
  const refused = new Map<string, number>();
  const count = (at: string) => void refused.set(at, (refused.get(at) ?? 0) + 1);

  // Plain http: the request line carries the whole address. Headers go both ways as they were sent.
  const proxy = http.createServer((req, res) => {
    const at = site;
    let url: URL;
    try {
      url = new URL(req.url ?? '');
    } catch {
      return void res.writeHead(400).end();
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (url.protocol !== 'http:') return void res.writeHead(403).end();
    if (isBlocked(host)) {
      count(at);
      return void res.writeHead(403).end();
    }
    const headers: string[] = [];
    for (let i = 0; i < req.rawHeaders.length; i += 2) {
      if (!FOR_PROXY.has(req.rawHeaders[i]!.toLowerCase())) headers.push(req.rawHeaders[i]!, req.rawHeaders[i + 1]!);
    }
    const upstream = http.request(
      { host, port: url.port || 80, path: url.pathname + url.search, method: req.method, headers, lookup: lookup as never, agent: false },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.statusMessage, up.rawHeaders);
        up.pipe(res);
      },
    );
    upstream.on('error', (error: NodeJS.ErrnoException) => {
      if (res.headersSent) return void res.destroy();
      const byGuard = error.code === 'EPRIVATEADDR';
      if (byGuard) count(at);
      res.writeHead(byGuard ? 403 : 502).end();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
  });

  // https and WebSockets: a tunnel to the judged address, or a 403.
  proxy.on('connect', (req: http.IncomingMessage, client: net.Socket, head: Buffer) => {
    client.on('error', () => {});
    const at = site;
    const target = /^\[?([^\]]+?)\]?:(\d+)$/.exec(req.url ?? '');
    // A port outside 1–65535 would throw out of net.connect (and out of this handler): refused like any other bad target.
    if (!target || !(Number(target[2]) >= 1 && Number(target[2]) <= 65535)) return void client.end(REFUSED);
    if (isBlocked(target[1]!)) {
      count(at);
      return void client.end(REFUSED);
    }
    let established = false;
    const upstream = net.connect({ host: target[1]!, port: Number(target[2]), lookup: lookup as never }, () => {
      established = true;
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', (error: NodeJS.ErrnoException) => {
      if (established) return void client.destroy();
      const byGuard = error.code === 'EPRIVATEADDR';
      if (byGuard) count(at);
      client.end(byGuard ? REFUSED : noTunnel('502 Bad Gateway'));
    });
    tunnels.add(client);
    client.on('close', () => {
      tunnels.delete(client);
      upstream.destroy();
    });
  });
  proxy.on('clientError', (_error, socket) => socket.destroy());

  await new Promise<void>((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(0, '127.0.0.1', () => resolve());
  });
  // A listening guard must not hold the cron's process open after its run.
  proxy.unref();
  return {
    server: `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`,
    forSite: (next) => void (site = next),
    refused,
    close: () =>
      new Promise<void>((resolve) => {
        for (const tunnel of tunnels) tunnel.destroy();
        proxy.closeAllConnections();
        proxy.close(() => resolve());
      }),
  };
}

/** The capture's Chromium, every connection it opens going through the guard (`proxy`). `close` ends the browser, then the proxy. */
export async function launchGuarded(
  chromium: BrowserType,
  opts: PinOptions & { args?: string[] } = {},
): Promise<{ browser: Browser; proxy: GuardProxy; close: () => Promise<void> }> {
  const proxy = await guardProxyWith(opts);
  try {
    // `<-loopback>`: Chromium sends loopback straight out, past any proxy, unless it is given this rule. Playwright
    // adds it by default and drops it under an environment switch, so it is said here.
    // WebRTC's UDP does not go through an HTTP proxy: without this a page's STUN reaches any address directly.
    const browser = await chromium.launch({ args: [...(opts.args ?? []), WEBRTC_PROXIED_ONLY], proxy: { server: proxy.server, bypass: '<-loopback>' } });
    return { browser, proxy, close: () => browser.close().finally(() => proxy.close()) };
  } catch (error) {
    await proxy.close();
    throw error;
  }
}
