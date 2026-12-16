/**
 * THE OAUTH DOOR ON PRODUCTION (2026-10-06) — `apps/mcp-server/lib/oauth`,
 * served from the archived API on the APP origin.
 *
 * Why the app origin and not mcp.convertlyft.example: the consent screen has to
 * know who is signed in, and the account cookie is host-only on
 * convertlyft.example (session.ts says so). So the protected-resource document on
 * the MCP host names https://convertlyft.example as its authorization server, the
 * endpoints live at convertlyft.example/oauth/*, and a `resource` naming the MCP
 * door is judged against the MCP host (`resourceOrigin`).
 *
 * The signing key is CONVERTLYFT_OAUTH_SIGNING_KEY and it is REQUIRED here:
 * serverless instances are many, and a per-process key would make one
 * instance refuse the consent form another rendered. Absent, the door is a 503.
 */
import { getDb } from '@convertlyft/db';
import type { PgDriver } from '../../../packages/db/src/driver';
import { handleOauth, type OauthDeps } from '../../../apps/mcp-server/lib/oauth/routes';
import { accountReader } from '../../../apps/mcp-server/lib/oauth/session';
import { authorizationServerOrigin, mcpHost } from './mcp/resource';

export async function oauthDeps(): Promise<OauthDeps | null> {
  const key = (process.env.CONVERTLYFT_OAUTH_SIGNING_KEY ?? '').trim();
  if (key.length < 32) return null;
  const db = (await getDb()).rawDriver() as unknown as PgDriver;
  return {
    db,
    readAccount: accountReader({ SUPABASE_URL: process.env.SUPABASE_URL, SUPABASE_JWT_SECRET: process.env.SUPABASE_JWT_SECRET }, db),
    appOrigin: authorizationServerOrigin(),
    ...(process.env.OWNER_EMAIL ? { ownerEmail: process.env.OWNER_EMAIL } : {}),
    signingKey: Buffer.from(key, 'utf8'),
    resourceOrigin: `https://${mcpHost()}`,
  };
}

/** One `/oauth/{step}` request, re-addressed to the app origin the metadata publishes. */
export async function serveOauth(req: Request, step: string): Promise<Response> {
  const deps = await oauthDeps();
  if (!deps) {
    return Response.json(
      { error: 'temporarily_unavailable', error_description: 'connecting apps is not configured on this deployment' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
  const incoming = new URL(req.url);
  const target = new URL(`/oauth/${encodeURIComponent(step)}${incoming.search}`, deps.appOrigin);
  const method = req.method.toUpperCase();
  const forwarded = new Request(target, {
    method,
    headers: req.headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : await req.arrayBuffer(),
  });
  const res = await handleOauth(forwarded, deps);
  return res ?? Response.json({ error: 'not_found' }, { status: 404, headers: { 'cache-control': 'no-store' } });
}
