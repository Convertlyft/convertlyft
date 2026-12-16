import fs from 'node:fs';
import { CRED_FILE, credFileText } from '../../web/cred-file.mjs';

/**
 * Environment resolution for the connect-server. Fail-closed throughout:
 * a missing variable makes its feature answer a typed refusal (503
 * github_app_not_configured, 401, 409 unavailable), never a crash and never
 * a silently-open door.
 *
 * SOURCES, in winning order: process.env, then the local credentials file
 * (same file and same parse style apps/web/server.mjs uses). Values are
 * never logged; the mapping below moves NAMES around only.
 *
 * THE GITHUB NAME MAPPING. The old app's env-manifest declares
 * CONVERTLYFT_GITHUB_APP_ID / _PRIVATE_KEY_BASE64 / _APP_SLUG / _CLIENT_ID /
 * _CLIENT_SECRET / _WEBHOOK_SECRET. The credentials file predates four of
 * those names and holds the same credentials under earlier ones. The mapping
 * was verified against GitHub itself on 2026-08-22: a JWT minted from
 * GH_APP_ID + the KEY_PATH PEM was accepted at GET /app, and the answer's
 * slug and client_id matched GH_APP_NAME and GH_APP_CLIENT_ID; the
 * OAUTH_CLIENT_ID/SECRET pair is a DIFFERENT, older client (GitHub answers
 * incorrect_client_credentials for it against this App) and is deliberately
 * NOT used.
 */

export type EnvMap = Record<string, string | undefined>;

export function readCredFile(path: string = CRED_FILE): Record<string, string> {
  // BOM stripped there; null under a test runner (CVL-1037) as for a missing file.
  const text = credFileText(path);
  if (text === null) throw new Error('credentials file unreadable');
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const i = line.indexOf('=');
    if (i > 0 && /^[A-Z0-9_]+$/.test(line.slice(0, i))) out[line.slice(0, i)] = line.slice(i + 1).trim();
  }
  return out;
}

/** process.env over the credentials file, with the GitHub App's earlier names
 *  folded onto the manifest names the ported libs read. */
export function resolveEnv(overrides: EnvMap = process.env, credPath: string = CRED_FILE): EnvMap {
  let file: Record<string, string> = {};
  try {
    file = readCredFile(credPath);
  } catch {
    // No credentials file is not fatal: every consumer fails closed on a
    // missing name, and tests inject overrides with no file at all.
  }
  const env: EnvMap = { ...file };
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) env[key] = value;
  }

  env.CONVERTLYFT_GITHUB_APP_ID ??= env.CONVERTLYFT_GH_APP_ID;
  env.CONVERTLYFT_GITHUB_APP_SLUG ??= env.CONVERTLYFT_GH_APP_NAME;
  env.CONVERTLYFT_GITHUB_CLIENT_ID ??= env.CONVERTLYFT_GH_APP_CLIENT_ID;
  if (!env.CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64 && env.CONVERTLYFT_GH_APP_KEY_PATH) {
    try {
      const pem = fs.readFileSync(env.CONVERTLYFT_GH_APP_KEY_PATH, 'utf8');
      if (pem.includes('PRIVATE KEY')) {
        env.CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64 = Buffer.from(pem, 'utf8').toString('base64');
      }
    } catch {
      // Unreadable key file = unconfigured; githubAppEnv answers null.
    }
  }
  return env;
}

/**
 * Who the connect-server's pool connects as (every /connect route runs through
 * it, via pgStore). DASHBOARD_DATABASE_URL is the dashboard's own role
 * (`cvl_dashboard`, migration 0211), which carries statement_timeout = 8s, so a
 * slow query is cancelled by the database. Without it: exactly the connection
 * the pool always made — the `postgres` pooler user on `port` (6543, the
 * transaction pooler, in production; 5432 locally). Null when neither is set.
 * This pool never read DATABASE_URL, so that is not the fallback.
 */
/**
 * 2026-10-16: which project the pool dials, and the fail-closed rule keeping previews off production.
 * A copy of packages/db/src/prod-db-guard.ts — this file is also type-checked by workspaces that
 * reject the `.ts` import spelling this service's Node runtime needs, so it cannot import it. Why it
 * exists is written there; staging/tests/prod-db-guard.test.mjs holds the copies to one answer.
 */
const PROD_SUPABASE_REF = 'xxxxxxxxxxxxxxxxxxxx';
const PROD_POOLER_HOST = 'aws-0-eu-central-1.pooler.supabase.com';

export function refuseProdDbOutsideProduction(target: string | null | undefined, env: EnvMap = process.env): void {
  const tier = env.VERCEL_ENV;
  if (!tier || tier === 'production') return;
  if (String(target ?? '').includes(PROD_SUPABASE_REF)) {
    throw new Error(
      `[cvl-db] refusing to connect: this is a ${tier} deployment and its database target is the PRODUCTION ` +
        `Supabase project (${PROD_SUPABASE_REF}). Set SUPABASE_PROJECT_REF / SUPABASE_POOLER_HOST / DATABASE_URL ` +
        'to the staging project.',
    );
  }
}

export function poolerConnectionString(password: string, port: string | number, env: EnvMap = process.env): string {
  const ref = env.SUPABASE_PROJECT_REF?.trim() || PROD_SUPABASE_REF;
  const host = env.SUPABASE_POOLER_HOST?.trim() || PROD_POOLER_HOST;
  if (!/^[a-z]{20}$/.test(ref)) throw new Error('[cvl-db] SUPABASE_PROJECT_REF is not a Supabase project ref');
  if (!/^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host)) throw new Error('[cvl-db] SUPABASE_POOLER_HOST is not a Supabase pooler host');
  const url = `postgresql://postgres.${ref}:${encodeURIComponent(password)}@${host}:${port}/postgres`;
  refuseProdDbOutsideProduction(url, env);
  return url;
}

export function dashboardDatabaseUrl(env: EnvMap, port: '5432' | '6543'): string | null {
  if (env.DASHBOARD_DATABASE_URL) {
    refuseProdDbOutsideProduction(env.DASHBOARD_DATABASE_URL, env);
    return env.DASHBOARD_DATABASE_URL;
  }
  const password = env.CONVERTLYFT_DB_PASSWORD;
  if (!password) return null;
  // The project comes from SUPABASE_PROJECT_REF / SUPABASE_POOLER_HOST (production when unset), and
  // a preview naming production is refused — packages/db/src/prod-db-guard.ts.
  return poolerConnectionString(password, port, env);
}

export type ConnectEnvironment = 'development' | 'production';

export interface ConnectConfig {
  previewBaseUrl: string;
  /** Public base the GitHub callback URL is built from. */
  publicBase: string;
  /** Which `connections.environment` rows this service reads and writes.
   *  Defaults to `production`: the value every prod native github row carries
   *  (verified by SELECT against prod, 2026-08-22). */
  environment: ConnectEnvironment;
}

export function connectConfig(env: EnvMap): ConnectConfig {
  const environment: ConnectEnvironment = env.CONNECT_ENVIRONMENT === 'development' ? 'development' : 'production';
  return {
    previewBaseUrl: env.PREVIEW_BASE_URL || 'http://localhost:3000',
    publicBase: env.CONNECT_PUBLIC_BASE || 'http://127.0.0.1:8788',
    environment,
  };
}

/** True when the App's own identity is complete enough to mint tokens and
 *  build install URLs. Its absence is OUR outage: 503 github_app_not_configured,
 *  never a 500. */
export function githubAppConfigured(env: EnvMap): boolean {
  return Boolean(
    env.CONVERTLYFT_GITHUB_APP_ID &&
      env.CONVERTLYFT_GITHUB_PRIVATE_KEY_BASE64 &&
      env.CONVERTLYFT_GITHUB_APP_SLUG,
  );
}

/**
 * The dashboard sign-in allowlist (the /auth/* OAuth gate).
 *
 * ABSENT VARIABLES SEED THE OWNER. This is a single-owner local tool: when
 * AUTH_ALLOWED_EMAILS / AUTH_ALLOWED_LOGINS are not set at all, the list is
 * the owner's own Google address and GitHub login — the only people this
 * dashboard exists for. A PRESENT variable is taken literally: an empty
 * string parses to an empty list, and an empty list lets NOBODY in. Fail
 * closed on any doubt — a misconfigured allowlist must be a locked door the
 * owner notices, never an open one they don't.
 *
 * Comparison is case-insensitive on both sides (Google does not promise the
 * case of an email, and GitHub logins compare case-insensitively).
 */
export interface AuthAllowlist {
  emails: string[];
  logins: string[];
}

const AUTH_DEFAULT_EMAILS = ['account-c59dad@example.com'];
const AUTH_DEFAULT_LOGINS = ['no_default_login'];

function parseAllowlist(value: string): string[] {
  return value
    .split(',')
    .map((v) => v.trim().toLowerCase())
    .filter((v) => v.length > 0);
}

export function authAllowlist(env: EnvMap): AuthAllowlist {
  return {
    emails:
      env.AUTH_ALLOWED_EMAILS === undefined
        ? [...AUTH_DEFAULT_EMAILS]
        : parseAllowlist(env.AUTH_ALLOWED_EMAILS),
    logins:
      env.AUTH_ALLOWED_LOGINS === undefined
        ? [...AUTH_DEFAULT_LOGINS]
        : parseAllowlist(env.AUTH_ALLOWED_LOGINS),
  };
}
