// CVL-461 S15 — THE CRAWLER'S FINISH CALLBACK, CHECKED (POST /api/seo-spider-finished, staging/api).
//
// The crawler (SPIDER_FINISH_CALLBACK) POSTs {runId, tenant, status} the moment a run ends, signed the way Convertlyft
// signs its own webhooks: `Convertlyft-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "<t>.<body>">` with the shared
// SPIDER_FINISH_CALLBACK_SECRET. It is a WAKE-UP: what it says about the run is never written anywhere. The handler
// runs the same poll the 5-minute cron runs, for that one workspace, and the poll reads the run from the crawler.
//
// Refused: no secret configured (404, as before this existed), a missing or wrong signature, a timestamp more than
// MAX_SKEW_S away (401), a body that is not the three fields (400), and a run that is not one this workspace is
// waiting on (409) — which is what a replay of a finished run's callback, or a made-up run id, is — and a second
// callback for one workspace inside LIMIT_WINDOW_S (429).
// CVL-750: the crawler calls back for every run it ends. A signed one for a tenant that is not a workspace (NOT_A_WORKSPACE:
// the public free scan's, the crawler's default) has nothing to land here: 204, nothing read, polled or counted.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { PUBLIC_SCAN_TENANT } from './seo-spider-client.mjs';

export const MAX_SKEW_S = 300;
export const MAX_BODY_BYTES = 2_048;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Whether `header` signs `body` with `secret`, within MAX_SKEW_S of `nowS`. */
export function signatureOk(secret, header, body, nowS = Math.floor(Date.now() / 1000)) {
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(String(header ?? '').trim());
  if (!secret || !m) return false;
  const t = Number(m[1]);
  if (!Number.isSafeInteger(t) || Math.abs(nowS - t) > MAX_SKEW_S) return false;
  const want = Buffer.from(createHmac('sha256', secret).update(`${t}.${body}`).digest('hex'), 'utf8');
  const got = Buffer.from(m[2], 'utf8');
  return want.length === got.length && timingSafeEqual(want, got);
}

/** The crawler's tenants that are not a workspace: the public free scan's and its default one. */
export const NOT_A_WORKSPACE = new Set([PUBLIC_SCAN_TENANT, 'default']);

/** Whether the (signed) body names a run of a tenant in NOT_A_WORKSPACE. */
function notAWorkspaceRun(body) {
  let j;
  try { j = JSON.parse(body); } catch { return false; }
  return Boolean(j) && RUN_ID.test(String(j.runId ?? '')) && NOT_A_WORKSPACE.has(String(j.tenant ?? ''));
}

/** The callback's two fields we act on, or null. */
export function finishBody(body) {
  let j;
  try { j = JSON.parse(body); } catch { return null; }
  return j && RUN_ID.test(String(j.runId ?? '')) && UUID.test(String(j.tenant ?? '')) ? { runId: String(j.runId), ws: String(j.tenant) } : null;
}

export const LIMIT_WINDOW_S = 10;

/**
 * Owner Q7 (2026-10-25): at most one callback per workspace per LIMIT_WINDOW_S, so a replayed callback (valid within
 * MAX_SKEW_S) runs at most one extra poll. Counted in api_quota (shared by every instance, swept by age), in fixed
 * 10 s windows under the 'minute' bucket name the table allows; only a signed callback for a crawl the workspace waits
 * on is counted (the one that would poll).
 */
async function overLimit(pool, ws) {
  const r = await pool.query(
    `insert into api_quota (credential, scope, bucket, bucket_start, count)
     values ($1, '', 'minute', to_timestamp(floor(extract(epoch from now()) / $2) * $2), 1)
     on conflict (credential, scope, bucket, bucket_start) do update set count = api_quota.count + 1
     returning count`,
    [`finish-callback:${ws}`, LIMIT_WINDOW_S],
  );
  const row = (Array.isArray(r) ? r : r?.rows ?? [])[0];
  return Number(row?.count ?? 0) > 1;
}

/**
 * The whole decision, apart from the transport. `pollAudit(ws)` is the cron's poll; `pool` reads seo_audit_runs.
 * Answers [status, body].
 */
export async function handleFinish({ secret, header, body, pool, pollAudit, nowS }) {
  if (!secret) return [404, { error: 'not_found' }];
  if (typeof body !== 'string' || Buffer.byteLength(body) > MAX_BODY_BYTES) return [400, { error: 'bad_body' }];
  if (!signatureOk(secret, header, body, nowS)) return [401, { error: 'bad_signature' }];
  if (notAWorkspaceRun(body)) return [204, null];
  const f = finishBody(body);
  if (!f) return [400, { error: 'bad_body' }];
  // A database or poll error is a clean 500 (the crawler logs it; the cron still finishes the run).
  try {
    const r = await pool.query(`select 1 from seo_audit_runs where workspace_id = $1 and task_id = $2 and provider = 'spider' and status = 'posted' limit 1`, [f.ws, f.runId]);
    if ((Array.isArray(r) ? r : r?.rows ?? []).length === 0) return [409, { error: 'not_waiting', reason: 'No running crawl of this workspace has that id; nothing to read.' }];
    if (await overLimit(pool, f.ws)) return [429, { error: 'rate_limited', reason: `One callback per workspace every ${LIMIT_WINDOW_S} s; the cron finishes the run.` }];
    await pollAudit(f.ws);
  } catch (err) {
    console.error('seo-spider-finished: read failed:', err?.message);
    return [500, { error: 'read_failed' }];
  }
  return [200, { polled: true }];
}
