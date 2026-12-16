/**
 * THE PRODUCTION WIRING for the OAuth door and the crawl API (2026-10-06) —
 * what the archived API, which IS production, serves:
 *
 *   - the protected-resource document on the MCP host now NAMES its
 *     authorization server: the app origin, where the account cookie lives;
 *   - the RFC 8414 document and /oauth/* are served there, through committed
 *     wrappers (a rewrite to a generated file is silently dropped);
 *   - the crawl routes are on the PAT allowlist the llms docs are built from;
 *   - a screenshot leaves a tool as an MCP IMAGE block, outside the budget;
 *   - the crawl tools reach the archived door through the catalogue bridge.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

describe('the protected-resource document names the authorization server', () => {
  // Agent Surface S2 / P4: the document asks for the read scopes only; crawl:run
  // is granted by the consent screen's box, never asked for up front.
  it('is the app origin, and the scopes are the reads only', async () => {
    const { protectedResourceMetadata } = await import('../../../.archive/web/lib/mcp/resource');
    const doc = protectedResourceMetadata();
    expect(doc.authorization_servers).toEqual(['https://convertlyft.example']);
    expect(doc.resource).toBe('https://mcp.convertlyft.example/mcp');
    expect(doc.scopes_supported).not.toContain('crawl:run');
  });
});

describe('vercel.json routes the OAuth door and the webhook sweep', () => {
  const vercel = JSON.parse(readFileSync(path.join(root, 'staging/vercel.json'), 'utf8')) as {
    rewrites: { source: string; destination: string }[];
    crons: { path: string; schedule: string }[];
  };
  const dest = (source: string) => vercel.rewrites.find((r) => r.source === source)?.destination;

  it('rewrites the three OAuth paths and the RFC 8414 document', () => {
    expect(dest('/oauth/:step(register|authorize|token)')).toBe('/api/oauth/:step');
    expect(dest('/.well-known/oauth-authorization-server')).toBe('/api/well-known/oauth-authorization-server');
  });

  it('every rewrite destination it adds has a COMMITTED wrapper', () => {
    expect(existsSync(path.join(root, 'staging/api/oauth/[step].mjs'))).toBe(true);
    expect(existsSync(path.join(root, 'staging/api/well-known/oauth-authorization-server.mjs'))).toBe(true);
  });

  it('sweeps crawl webhooks on a schedule', () => {
    expect(vercel.crons.some((c) => c.path === '/api/crawl-webhooks')).toBe(true);
  });
});

describe('the crawl routes are on the PAT allowlist', () => {
  it('POST /api/crawl needs crawl:run; the two reads need reports:read', async () => {
    const { PAT_ROUTES, PAT_WRITE_ROUTES } = await import('../../../.archive/web/lib/pat-routes');
    expect(PAT_WRITE_ROUTES.find((r) => r.path === '/api/crawl')?.scopes).toEqual(['crawl:run']);
    expect(PAT_ROUTES.find((r) => r.path === '/api/crawl/[id]')?.scopes).toEqual(['reports:read']);
    expect(PAT_ROUTES.find((r) => r.path === '/api/crawl/[id]/page')?.scopes).toEqual(['reports:read']);
  });
});

describe('a screenshot leaves the door as an image block', () => {
  it('is lifted out of the payload, which keeps a marker instead of the bytes', async () => {
    const { liftImage } = await import('../../../.archive/web/lib/mcp/transport');
    const out = liftImage({ url: 'https://e.com/', screenshot: { mime_type: 'image/jpeg', data_base64: 'QUJD' } });
    expect(out.image).toEqual({ data: 'QUJD', mimeType: 'image/jpeg' });
    expect(JSON.stringify(out.rest)).not.toContain('QUJD');
    expect(liftImage({ url: 'x' }).image).toBeNull();
  });
});
