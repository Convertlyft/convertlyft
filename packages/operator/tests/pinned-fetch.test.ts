import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pinnedFetchWith, type Resolve } from '../src/pinned-fetch';

/**
 * SEC-03 — DNS rebinding. `navigationVerdict` resolves a name and judges every
 * address, then the request resolved the name AGAIN on its own; a name that
 * answers public to the first lookup and 127.0.0.1 to the second reached
 * loopback. `pinnedFetch` judges the address the socket actually connects to.
 */
let server: http.Server;
let port: number;
let hits = 0;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits++;
    req.resume();
    req.on('end', () => res.writeHead(202, { 'content-type': 'text/plain' }).end('took it'));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const to = (address: string): Resolve => (_host, _opts, cb) => cb(null, [{ address, family: 4 }]);

describe('pinnedFetch', () => {
  it('refuses when the name resolves to loopback at CONNECT time — nothing reaches the server', async () => {
    const before = hits;
    const f = pinnedFetchWith({ resolve: to('127.0.0.1') });
    await expect(
      f(`http://rebind.example:${port}/hook`, { method: 'POST', body: '{"secret":1}', headers: { 'content-type': 'application/json' } }),
    ).rejects.toThrow(/private address 127\.0\.0\.1/);
    expect(hits).toBe(before);
  });

  it('refuses a private literal without any lookup', async () => {
    const f = pinnedFetchWith({ resolve: () => { throw new Error('must not resolve'); } });
    await expect(f(`http://169.254.169.254/latest/meta-data/`, { method: 'GET' })).rejects.toThrow(/not a public address/);
  });

  it('delivers to an address the guard allows, and hands back a Response', async () => {
    const f = pinnedFetchWith({ resolve: to('127.0.0.1'), isBlocked: () => false });
    const res = await f(`http://allowed.example:${port}/hook`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe('took it');
  });

  it('never follows a redirect: a 3xx comes back as itself', async () => {
    const redirector = http.createServer((_q, s) => s.writeHead(302, { location: 'http://127.0.0.1/' }).end());
    await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', r));
    const p = (redirector.address() as AddressInfo).port;
    const f = pinnedFetchWith({ resolve: to('127.0.0.1'), isBlocked: () => false });
    const res = await f(`http://allowed.example:${p}/`, { method: 'POST', body: '{}' });
    expect(res.status).toBe(302);
    await new Promise<void>((r) => redirector.close(() => r()));
  });

  it('asks for compression and returns the DECODED body, as fetch does', async () => {
    const { gzipSync, brotliCompressSync } = await import('node:zlib');
    const big = 'x'.repeat(50_000);
    const z = http.createServer((req, res) => {
      const br = req.url === '/br' && String(req.headers['accept-encoding'] ?? '').includes('br');
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': br ? 'br' : 'gzip' });
      res.end(br ? brotliCompressSync(big) : gzipSync(big));
    });
    await new Promise<void>((r) => z.listen(0, '127.0.0.1', r));
    const p = (z.address() as AddressInfo).port;
    const f = pinnedFetchWith({ resolve: to('127.0.0.1'), isBlocked: () => false });
    expect((await (await f(`http://z.example:${p}/gz`)).text()).length).toBe(50_000);
    expect((await (await f(`http://z.example:${p}/br`)).text()).length).toBe(50_000);
    await new Promise<void>((r) => z.close(() => r()));
  });

  it('a timeout rejects with the signal reason (TimeoutError), as fetch does', async () => {
    const hang = http.createServer(() => {});
    await new Promise<void>((r) => hang.listen(0, '127.0.0.1', r));
    const p = (hang.address() as AddressInfo).port;
    const f = pinnedFetchWith({ resolve: to('127.0.0.1'), isBlocked: () => false });
    await expect(f(`http://slow.example:${p}/`, { signal: AbortSignal.timeout(150) })).rejects.toMatchObject({ name: 'TimeoutError' });
    hang.closeAllConnections();
    await new Promise<void>((r) => hang.close(() => r()));
  });

  it('closes its socket once the response is read, so a CLI run can exit', async () => {
    let closed = false;
    const srv = http.createServer((_q, r) => r.writeHead(200).end('ok'));
    srv.on('connection', (sock) => sock.on('close', () => { closed = true; }));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const p = (srv.address() as AddressInfo).port;
    const f = pinnedFetchWith({ resolve: to('127.0.0.1'), isBlocked: () => false });
    expect(await (await f(`http://ka.example:${p}/`)).text()).toBe('ok');
    await new Promise((r) => setTimeout(r, 200));
    expect(closed).toBe(true);
    await new Promise<void>((r) => srv.close(() => r()));
  });

  it('honours an abort signal', async () => {
    const f = pinnedFetchWith({ resolve: to('127.0.0.1'), isBlocked: () => false });
    const c = new AbortController();
    c.abort();
    await expect(f(`http://allowed.example:${port}/`, { method: 'POST', body: '{}', signal: c.signal })).rejects.toThrow();
  });
});
