import { timingSafeEqual } from 'node:crypto';
import { workspacePool } from './_lib/workspace-key.mjs';

/**
 * GET /api/ops-alerts — the ops alerter (admin module A8; decisions doc §8, R20, R21).
 *
 * Run by Vercel's scheduler every 5 minutes (staging/vercel.json) with
 * `Authorization: Bearer $CRON_SECRET`, the same door as /api/seo-flow and
 * /api/crawl-webhooks. PRODUCTION ONLY: staging and preview deployments hold
 * the production database and must not send a second copy of every alert.
 * Anything else — wrong bearer, no secret, not production — is a 404.
 *
 * The work is packages/db/src/ops-alerter.ts (bundled into vendor/db by
 * scripts/build-staging.mjs); the send-only ops bot is ops-telegram.ts. With
 * OPS_TELEGRAM_BOT_TOKEN / OPS_TELEGRAM_CHAT_ID unset every send is a logged
 * no-op, and the run still keeps its state and writes its marker. The CVA hook
 * (ops-alert-hook.ts, CVL-379) wraps the bot: each page is posted to the relay first.
 */

let runtimeOverride = null;
/** Test seam: { run(env) } — null to restore. */
export function setOpsAlertsRuntimeForTesting(runtime) {
  runtimeOverride = runtime;
}

function authorised(req) {
  const secret = process.env.CRON_SECRET ?? '';
  const given = String(req.headers?.authorization ?? '').replace(/^Bearer\s+/i, '');
  if (!secret || !given) return false;
  // BYTE lengths: timingSafeEqual throws on a byte-length mismatch.
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(secret, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

function answer(res, status, body) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

async function liveRuntime() {
  const [{ runOpsAlerter }, { opsTelegramSender }, { alertHookSender }] = await Promise.all([
    import('../vendor/db/ops-alerter.mjs'),
    import('../vendor/db/ops-telegram.mjs'),
    import('../vendor/db/ops-alert-hook.mjs'),
  ]);
  return {
    async run(env) {
      const pool = workspacePool();
      if (!pool) throw new Error('CONVERTLYFT_DB_PASSWORD is not set');
      const db = {
        query: async (sql, params = []) => (await pool.query(sql, params)).rows,
        exec: async (sql, params = []) => { await pool.query(sql, params); },
      };
      // CVL-379: each page also becomes a CVA task (CVL_ALERTS_HOOK_URL); unset = Telegram only.
      return runOpsAlerter({ db, sender: alertHookSender(opsTelegramSender(env), env) });
    },
  };
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const method = (req.method ?? 'GET').toUpperCase();
  if (process.env.VERCEL_ENV !== 'production' || method !== 'GET' || !authorised(req)) {
    return answer(res, 404, { error: 'not_found' });
  }
  try {
    const runtime = runtimeOverride ?? (await liveRuntime());
    const out = await runtime.run(process.env);
    // Counts only: the messages themselves are in ops_alert_fires.
    return answer(res, 200, { findings: out.findings, messages: out.messages, errors: out.errors.length });
  } catch (error) {
    console.error('[ops-alerts] run failed:', String(error?.message ?? error).slice(0, 300));
    return answer(res, 503, { error: 'unavailable' });
  }
}
