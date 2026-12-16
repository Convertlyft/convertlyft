import { gatePool } from './_lib/gate.mjs';
import { requireSession } from './_lib/require-session.mjs';
import { json } from './_lib/respond.mjs';
import { UPSERT_SQL, foldSamples, readSamples, upsertParams } from './_lib/rum.mjs';

// CVL-968 (a): this function's database waits count as '/api/rum' (pool-wait.mjs), from the route file, never the URL.
globalThis.__cvlPoolKind = '/api/rum';

/**
 * POST /api/rum — L1 (docs/design/SPEED-SCALE-BUILD.md; master plan 4.2): the
 * dashboard's own room timings, as a batch of { room, kind, ms } (internals/rum.js
 * sends it with navigator.sendBeacon when the tab is hidden, or every 30 s).
 *
 * Signed-in only (the account cookie rides a same-origin beacon; a cross-site POST
 * does not carry it). Bad samples are dropped, never stored; a batch is folded into
 * one upsert of the day's histogram (0321 rum_room_speed: no person, workspace, URL
 * or figure). A database failure is logged and answered 204 — the page never waits
 * on, or retries, its own telemetry.
 */
const MAX_BODY = 8 * 1024;

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') {
    try { return JSON.parse(req.body); } catch { return null; }
  }
  if (typeof req.on !== 'function') return null;
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    return null;
  }
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'private, no-cache'); // C23's rule: never a shared cache
  if ((req.method ?? 'GET') !== 'POST') {
    res.setHeader('allow', 'POST');
    return json(res, 405, { error: 'method_not_allowed' });
  }
  const identity = await requireSession(req, res);
  if (!identity) return json(res, 401, { error: 'unauthenticated' });
  const samples = readSamples(await readBody(req));
  if (!samples) return json(res, 400, { error: 'not_a_beacon' });
  const folded = foldSamples(samples);
  const pool = gatePool();
  if (folded.length && pool) {
    try {
      await pool.query(UPSERT_SQL, upsertParams(folded));
    } catch (error) {
      console.error('room timings not recorded:', error);
    }
  }
  res.statusCode = 204;
  return res.end();
}
