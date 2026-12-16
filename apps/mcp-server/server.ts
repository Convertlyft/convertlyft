/**
 * convertlyft mcp-server — the CREDENTIAL door.
 *
 * WHY THIS IS ITS OWN PROCESS, and not routes bolted onto connect-server.
 *
 * connect-server holds the GitHub App private key, the Google OAuth broker
 * credentials, the vault and the owner token. It is the most privileged process
 * in this repo and it must stay on loopback forever. This server is the one
 * surface in the product DESIGNED to be reached by a third party's agent. Those
 * are two different trust boundaries, and putting them in one process means the
 * day anybody exposes the agent endpoint they have exposed the vault with it.
 * Separate processes make that mistake require a second, deliberate act.
 *
 * The split also falls on a real seam rather than a convenient one:
 *
 *   connect-server (:8788)  the OWNER's door. Authenticated by the owner token
 *                           or a browser sign-in. Mints and revokes the tokens
 *                           this server accepts, which is why token management
 *                           lives there and not here — minting a credential is
 *                           an owner action, and a credential must never be
 *                           able to mint another one.
 *   mcp-server     (:8790)  the CREDENTIAL's door. Authenticated by a PAT and
 *                           nothing else. Reads. Writes exactly one thing.
 *
 * BINDS 127.0.0.1. Nothing here is exposed and this file must not be the commit
 * that changes that. A local headless CLI — `claude -p`, `codex exec`, kimi —
 * runs on the owner's own machine and reaches loopback fine, which is the case
 * the owner actually asked for. A HOSTED agent would need a public hostname in
 * front of this, and that is a deployment decision with a threat model attached,
 * not a constant to edit here.
 *
 * RUNS UNDER `vite-node`, like every other script in this repo that imports
 * `@convertlyft/db`. Plain `node` cannot: the db package uses extensionless
 * relative imports, which Node's type stripping does not resolve. The
 * alternative was re-declaring `verifyApiToken`'s timing-safe compare and the
 * quota upsert locally, the way connect-server re-declares its own driver — and
 * a second implementation of a credential check is the one duplication that is
 * never worth it.
 */
import http from 'node:http';
import { CRED_FILE, credFileText } from '../web/cred-file.mjs';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { attachPoolErrorHandler } from '../../packages/db/src/driver';
import type { PgDriver } from '../../packages/db/src/driver';
import { handleMcp, methodNotAllowed } from './lib/transport';
// Agent Surface S11 (D26): this door runs the room's paid steps through the room's chain.
import { provideRoomChain } from './lib/tools/seo-room';
import { doorRoomActions } from '../web/seo-room-door.mjs';
provideRoomChain(doorRoomActions);
import { capabilities, llmsText } from './lib/capabilities';
import { protectedResourceMetadata, MCP_PATH } from './lib/resource';
import { AS_METADATA_PATH, authorizationServerMetadata } from './lib/oauth/metadata';
import { handleOauth, type OauthDeps } from './lib/oauth/routes';
import { accountReader } from './lib/oauth/session';
// D23 / §13a. A zero-dependency leaf, reached by relative path the same way
// `packages/db/src/driver` is above.
import { captureAndSend, installProcessCapture } from '../../packages/db/src/server-errors';
import { SUPABASE_SSL } from '../../packages/db/src/supabase-tls'; // pinned Supabase CA (CVL-SEC-01)

/** The name this service answers to in a captured error record. */
const SERVICE = 'mcp';
const PORT = 8790;
const HOST = '127.0.0.1';
/**
 * WHERE A SIGNED-OUT BROWSER IS SENT TO SIGN IN, when nothing configures it.
 *
 * The production site, because that is where `/signin` is served from
 * (`.archive/web/app/(auth)/signin`) and the account cookie is set. Overridden
 * by `CONVERTLYFT_APP_ORIGIN`, which is what a local run sets so the round trip
 * lands back on the machine it started on rather than on production.
 */
const DEFAULT_APP_ORIGIN = 'https://convertlyft.example';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A JSON-RPC body is small. A megabyte of it is not a call, it is an attempt. */
const MAX_BODY = 256 * 1024;

export interface McpServerDeps {
  db: PgDriver;
  /**
   * THE OAUTH DOOR'S OWN DEPENDENCIES, injected rather than read from the
   * environment inside `lib/oauth/`, for the reason `connect-server`'s config
   * header already gives about its own: a test has to be able to boot this
   * server with no Supabase project, no credentials file and no browser, and
   * a door that reaches for `process.env` from three levels down cannot be.
   *
   * OPTIONAL, with a default that is honest about what it can do: with nothing
   * injected the OAuth endpoints still serve discovery and registration, and
   * `/oauth/authorize` answers "nobody is signed in" — which is exactly true,
   * because with no verifier nothing here can establish that anybody is.
   */
  oauth?: Partial<OauthDeps>;
}

function readBody(req: http.IncomingMessage): Promise<Buffer | null> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}

/** node:http request → Web Request. The whole Node-specific surface of this
 *  server is this function and the one below it; everything in `lib/` speaks
 *  Web Request/Response and would mount anywhere. */
function toWebRequest(req: http.IncomingMessage, body: Buffer | null): Request {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? HOST}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (typeof value === 'string') headers.set(key, value);
    else if (Array.isArray(value)) headers.set(key, value.join(', '));
  }
  const method = req.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD' && body !== null && body.length > 0;
  return new Request(url, {
    method,
    headers,
    ...(hasBody ? { body: new Uint8Array(body) } : {}),
  });
}

async function send(res: http.ServerResponse, web: Response): Promise<void> {
  const headers: Record<string, string | string[]> = {};
  web.headers.forEach((value, key) => {
    if (key !== 'set-cookie') headers[key] = value;
  });
  // Each cookie its own header: a second one (signInAgain) must not overwrite the first.
  const cookies = web.headers.getSetCookie();
  if (cookies.length > 0) headers['set-cookie'] = cookies;
  const buf = Buffer.from(await web.arrayBuffer());
  res.writeHead(web.status, headers);
  res.end(buf);
}

export function createMcpServer(deps: McpServerDeps): http.Server {
  const { db } = deps;
  const oauth: OauthDeps = {
    db,
    readAccount: deps.oauth?.readAccount ?? (async () => null),
    appOrigin: deps.oauth?.appOrigin ?? DEFAULT_APP_ORIGIN,
    // PER PROCESS when nothing supplies one. It signs the consent form, which
    // lives for the seconds between the screen rendering and the press, so a
    // restart costs a re-click and nothing else. A deployment that runs more
    // than one instance must inject a shared key — `main()` reads
    // CONVERTLYFT_OAUTH_SIGNING_KEY for exactly that — because two instances
    // with different keys would reject each other's forms.
    signingKey: deps.oauth?.signingKey ?? randomBytes(32),
    ...(deps.oauth?.fetchClientMetadata ? { fetchClientMetadata: deps.oauth.fetchClientMetadata } : {}),
  };

  return http.createServer(async (req, res) => {
    const rawUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? HOST}`);
    const path = rawUrl.pathname;
    const origin = rawUrl.origin;
    const method = (req.method ?? 'GET').toUpperCase();

    try {
      // Liveness. Says nothing about the database on purpose: a health check
      // that reports what is configured is a health check that tells an
      // unauthenticated caller what to attack.
      if (path === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }

      // RFC 9728, both spellings. The path-inserted form is what §3.1 defines
      // for a resource that is not at the root; clients differ on which they
      // try, and serving one is how a client that tries the other concludes
      // there is no discovery at all.
      if (
        path === '/.well-known/oauth-protected-resource' ||
        path === `/.well-known/oauth-protected-resource${MCP_PATH}`
      ) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(protectedResourceMetadata(origin), null, 2));
        return;
      }

      // RFC 8414, both spellings, for the same measured reason the two above
      // exist: §3.1 defines the path-inserted form for an issuer with a path
      // component, clients differ on which they try first, and a client that
      // tries the one we do not serve concludes there is no authorization
      // server at all — which is exactly the state this work exists to end.
      // Our issuer has NO path, so the bare form is the correct one; the
      // suffixed form is served anyway because answering it costs one `||` and
      // not answering it costs a connection.
      if (path === AS_METADATA_PATH || path === `${AS_METADATA_PATH}${MCP_PATH}`) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(authorizationServerMetadata(origin), null, 2));
        return;
      }

      // The manifest and the prose form are UNAUTHENTICATED, deliberately. They
      // describe the server, not a workspace, and hold nothing about anybody's
      // data — and a discovery document behind a credential cannot do the one
      // job discovery has, which is telling a caller with no credential yet
      // what to go and get.
      if (path === '/api/public/capabilities') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(capabilities(origin), null, 2));
        return;
      }
      if (path === '/api/public/llms' || path === '/llms.txt') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(llmsText(origin));
        return;
      }

      // The MCP endpoint, canonical and workspace-scoped.
      const scoped = path.startsWith(`${MCP_PATH}/w/`)
        ? path.slice(`${MCP_PATH}/w/`.length)
        : null;
      if (path === MCP_PATH || scoped !== null) {
        if (scoped !== null && !UUID_RE.test(scoped)) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'that is not a workspace id', code: 'not_found' }));
          return;
        }
        if (method !== 'POST') {
          await send(res, methodNotAllowed());
          return;
        }
        const body = await readBody(req);
        if (body === null) {
          res.writeHead(413, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'that request body is too large', code: 'body_too_large' }));
          return;
        }
        await send(res, await handleMcp(toWebRequest(req, body), { db, scopedWorkspaceId: scoped }));
        return;
      }

      const body = method === 'GET' || method === 'HEAD' ? null : await readBody(req);
      if (body === null && method !== 'GET' && method !== 'HEAD') {
        res.writeHead(413, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'that request body is too large', code: 'body_too_large' }));
        return;
      }

      // THE OAUTH DOOR. These endpoints exist to be reached by a caller that
      // holds no credential yet. CVL-388: this server has no REST door; the
      // REST twins are served by .archive/web (app/api/tools/[name], tool-route.ts).
      const oauthed = await handleOauth(toWebRequest(req, body), oauth);
      if (oauthed) {
        await send(res, oauthed);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          error: 'no such endpoint',
          code: 'not_found',
          // The 404 points at the manifest rather than listing routes, so this
          // string cannot become a fourteenth hand-maintained copy of the list.
          published_at: `${origin}/api/public/capabilities`,
        }),
      );
    } catch (error) {
      // D23 (§13a): this catch is the 500 boundary of the whole service, and
      // nothing that reaches it ever rendered a page for the tag to run in.
      // Awaited and sent (Sentry + platform_errors, 0258), not only written to
      // stderr: on Vercel a post still in flight when the 500 goes out may be dropped.
      await captureAndSend(SERVICE, error, { path, method });
      console.error('[cvl-mcp] unhandled:', error);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'that failed on our side', code: 'internal_error' }));
      } else {
        res.end();
      }
    }
  });
}

/** process.env first, local credentials file second (cred-file.mjs strips a BOM, and answers null under a test runner,
 *  CVL-1037). */
function readCred(name: string): string | null {
  const fromEnv = process.env[name];
  if (fromEnv) return fromEnv;
  const text = credFileText(CRED_FILE);
  if (text === null) return null;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith(`${name}=`)) return line.slice(name.length + 1).trim();
  }
  return null;
}

function pgStore(pool: pg.Pool): PgDriver {
  const driver: PgDriver = {
    async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
      const { rows } = await pool.query(sql, params as never[]);
      return rows as T[];
    },
    async exec(sql: string, params?: unknown[]): Promise<void> {
      await pool.query(sql, params as never[]);
    },
    // The pool's own shutdown. Nothing in this process calls it today — the
    // server runs until it is killed — and the typecheck gate is what turned
    // that from "implemented" into "absent": the driver simply did not have the
    // method its own type demanded, and only the absence of a caller kept that
    // from being a crash. That is luck, not typing.
    async close(): Promise<void> {
      await pool.end();
    },
    async transaction<T>(fn: (tx: PgDriver) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const tx: PgDriver = {
          async query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<R[]> {
            const { rows } = await client.query(sql, params as never[]);
            return rows as R[];
          },
          async exec(sql: string, params?: unknown[]): Promise<void> {
            await client.query(sql, params as never[]);
          },
          transaction: (inner) => inner(tx),
          // REFUSED, not forwarded. `close()` on the outer driver ends the
          // whole pool; doing that from inside a transaction would destroy the
          // connection the open BEGIN is running on, and every other caller's
          // with it. Nothing does this — the refusal exists so that the day
          // something tries, it says so instead of taking the process down.
          // Same posture as connect-server's driver refusing a nested
          // transaction rather than silently running it flat.
          close(): Promise<void> {
            return Promise.reject(new Error('close() inside a transaction'));
          },
        };
        const out = await fn(tx);
        await client.query('COMMIT');
        return out;
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      } finally {
        client.release();
      }
    },
  };
  return driver;
}

async function main(): Promise<void> {
  // Before anything else can fail. D23 (§13a): a service that dies says why
  // first — the "dead process" the client tag can never report.
  installProcessCapture(SERVICE);
  const password = readCred('CONVERTLYFT_DB_PASSWORD');
  if (!password) {
    console.error('CONVERTLYFT_DB_PASSWORD not found — mcp-server cannot start without the database.');
    process.exit(1);
  }
  const port = process.env.CONVERTLYFT_DB_POOLER_PORT || '5432';
  const pool = attachPoolErrorHandler(
    new pg.Pool({
      connectionString: `postgresql://postgres.xxxxxxxxxxxxxxxxxxxx:${encodeURIComponent(password)}@aws-0-eu-central-1.pooler.supabase.com:${port}/postgres`,
      ssl: SUPABASE_SSL,
      connectionTimeoutMillis: 10_000,
      max: 2,
    }),
  );
  // THE OAUTH DOOR'S ENVIRONMENT, resolved once here rather than inside
  // `lib/oauth/`. `SUPABASE_URL` is the JWKS host the account cookie is
  // verified against — it is the project's public URL, not a secret — and its
  // absence is not fatal: `verifyAccountToken` fails closed, so the consent
  // screen would answer "nobody is signed in" rather than admit anybody.
  const env: Record<string, string | undefined> = {
    SUPABASE_URL: readCred('SUPABASE_URL') ?? readCred('NEXT_PUBLIC_SUPABASE_URL') ?? undefined,
    SUPABASE_JWT_SECRET: readCred('SUPABASE_JWT_SECRET') ?? undefined,
  };
  const signingKeyValue = readCred('CONVERTLYFT_OAUTH_SIGNING_KEY');
  const db = pgStore(pool);
  createMcpServer({
    db,
    oauth: {
      // With `db`, a signed-out session is nobody (session.ts), as on Vercel (oauth-door.ts).
      readAccount: accountReader(env, db),
      appOrigin: process.env.CONVERTLYFT_APP_ORIGIN || DEFAULT_APP_ORIGIN,
      ...(process.env.OWNER_EMAIL ? { ownerEmail: process.env.OWNER_EMAIL } : {}),
      ...(signingKeyValue
        ? { signingKey: Buffer.from(signingKeyValue, 'utf8') }
        : {}),
    },
  }).listen(PORT, HOST, () => {
    // Names and booleans only — never a value.
    console.log(`mcp-server on http://${HOST}:${PORT}${MCP_PATH} (POST, bearer PAT)`);
    console.log(`manifest: http://${HOST}:${PORT}/api/public/capabilities`);
    console.log(`bound to ${HOST} only — not reachable from the network`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
