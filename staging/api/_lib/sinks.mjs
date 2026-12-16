import { workspacePool } from './workspace-key.mjs';

/**
 * Shared by the two doors that write the platform sinks (0258):
 * api/internal/sink.mjs and api/webhooks/resend.mjs. The row rules live in
 * packages/db/src/platform-sinks.ts, bundled into vendor/db.
 */

let sinksModule = null;

/** { driver, sinks } over the prod pool, or driver null when there is no password. */
export async function loadSinkRuntime() {
  if (!sinksModule) sinksModule = await import('../../vendor/db/platform-sinks.mjs');
  const pool = workspacePool();
  return {
    sinks: sinksModule,
    driver: pool
      ? {
          query: async (sql, params = []) => (await pool.query(sql, params)).rows,
          exec: async (sql, params = []) => { await pool.query(sql, params); },
        }
      : null,
  };
}

/** The request body as raw bytes, or null when it is over `max` or the stream failed. */
export function readRawBody(req, max) {
  return new Promise((resolve) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    req.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8');
      size += buf.length;
      if (size > max) return finish(null);
      chunks.push(buf);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}

/** Staging and preview deployments hold the PRODUCTION database: these doors answer in production only. */
export function isProduction(env = process.env) {
  return env.VERCEL_ENV === 'production';
}
