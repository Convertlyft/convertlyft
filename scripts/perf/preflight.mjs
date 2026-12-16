/**
 * L2 (SPEED-SCALE-BUILD) — FAIL CLOSED BEFORE ANYTHING STARTS.
 *
 * The CI timing harness runs the real servers against a throwaway Postgres. Their defaults point at
 * PRODUCTION (apps/web/server.mjs statsConnectionString, connect-server's dashboardDatabaseUrl), so the
 * stack never inherits the job's environment: every child gets `childEnv()` — a short allowlist plus the
 * local values — and `assertLocalOnly()` refuses to start unless every database URL in it is loopback and no
 * production secret is present. HOME / USERPROFILE point at an empty directory, so neither server can read
 * a `~/.ai_credentials.env` either.
 */

import net from 'node:net';

/** What a child may inherit from the job: enough to run node, nothing else. */
export const INHERIT = ['PATH', 'Path', 'SYSTEMROOT', 'SystemRoot', 'COMSPEC', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'CI', 'NODE_OPTIONS'];

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);
/** Names that mean production credentials, wherever they appear. The synthetic local session secret is allowed. */
const SECRET = /(^SUPABASE_|_API_KEY$|_ACCESS_TOKEN$|^CONVERTLYFT_DB_PASSWORD$|_SERVICE_ROLE|PRIVATE_KEY|_CLIENT_SECRET$|^VERCEL_|^RAILWAY_|^STRIPE_|^SENTRY_)/;
const ALLOWED_SECRET = new Set(['CONVERTLYFT_SESSION_SECRET']);
/** The stack's own signing secret for the synthetic owner's cookie: generated per run, never a real one. */
export const LOCAL_JWT_PREFIX = 'local-perf-';

/** The env every child of the stack runs with: the allowlist from `from`, then `local`. */
export function childEnv(from, local) {
  const out = {};
  for (const k of INHERIT) if (from[k] !== undefined) out[k] = from[k];
  return { ...out, ...local };
}

/** The reasons `env` is not safe to start the stack with; empty when it is. */
export function preflightProblems(env) {
  const problems = [];
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined || v === '') continue;
    if (/DATABASE_URL$/.test(k)) {
      let host = null;
      try {
        host = new URL(v).hostname;
      } catch {
        host = null;
      }
      if (!host || !LOOPBACK.has(host)) problems.push(`${k} is not a loopback database`);
    }
    const local = k === 'SUPABASE_JWT_SECRET' && String(v).startsWith(LOCAL_JWT_PREFIX);
    if (SECRET.test(k) && !ALLOWED_SECRET.has(k) && !local) problems.push(`${k} is a production credential and must not be set`);
  }
  if (!env.DASHBOARD_DATABASE_URL) problems.push('DASHBOARD_DATABASE_URL must be set (the stats server would otherwise default to production)');
  return problems;
}

/**
 * Two runs share a box (cvl-arm-1 and -2 are one machine), so the stack never takes a fixed port: a run
 * that found 8787 taken used to measure the other run's servers. A port the OS just handed out and released.
 */
export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

/** The proxy table with each target's fixed dev port swapped for this run's (`ports`: dev port → run port). */
export function retarget(table, ports) {
  return table.map(([prefix, target]) => {
    const url = new URL(target);
    const port = ports[url.port];
    if (port) url.port = String(port);
    return [prefix, port ? url.origin : target];
  });
}

/** Throw, naming every problem (never a value), unless `env` is local-only. */
export function assertLocalOnly(env) {
  const problems = preflightProblems(env);
  if (problems.length) throw new Error(`perf stack refused to start:\n  - ${problems.join('\n  - ')}`);
}
