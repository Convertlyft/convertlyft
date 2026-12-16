import { createHash } from 'node:crypto';
import type { PgDriver } from '../../../packages/db/src/driver';

/**
 * Agent Surface S12 (D25 / P9) — `Idempotency-Key` on a POST
 * (draft-ietf-httpapi-idempotency-key-header). Used by `POST /api/crawl`.
 *
 *  - No key: `run` runs, exactly as before.
 *  - A key that is not 1–255 printable ASCII characters: 400.
 *  - First use of a key: it is claimed, `run` runs, and a 2xx answer is stored.
 *    Anything else releases the key, so a retry after a refusal really retries.
 *  - The same key again inside the window, same body: the stored answer, with
 *    `Idempotent-Replayed: true`, and `run` does not run.
 *  - Same key, different body: 422. Still running: 409.
 *
 * Keys belong to one credential and one route; the window is 24 hours. Rows are
 * in `api_idempotency_keys` (migration 0244).
 */
export const IDEMPOTENCY_WINDOW_HOURS = 24;
const KEY = /^[\x21-\x7e][\x20-\x7e]{0,254}$/;

interface Row {
  fingerprint: string;
  status: number | null;
  content_type: string | null;
  body: string | null;
}

/** Same request = same JSON value, whatever order its keys arrived in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export async function idempotent(
  db: PgDriver,
  input: { key: string | null; credential: string; route: string; body: unknown },
  run: () => Promise<Response>,
): Promise<Response> {
  const { key, credential, route } = input;
  if (key === null) return run();
  if (!KEY.test(key)) {
    return Response.json(
      { error: 'Idempotency-Key must be 1 to 255 printable characters', code: 'idempotency_key_invalid' },
      { status: 400 },
    );
  }
  const fingerprint = createHash('sha256').update(canonical(input.body)).digest('hex');

  await db.query(
    `delete from api_idempotency_keys where credential = $1 and created_at < now() - make_interval(hours => $2::int)`,
    [credential, IDEMPOTENCY_WINDOW_HOURS],
  );
  const claimed = await db.query<{ key: string }>(
    `insert into api_idempotency_keys (credential, route, key, fingerprint) values ($1, $2, $3, $4)
     on conflict (credential, route, key) do nothing returning key`,
    [credential, route, key, fingerprint],
  );

  if (claimed.length === 0) {
    const [held] = await db.query<Row>(
      `select fingerprint, status, content_type, body from api_idempotency_keys where credential = $1 and route = $2 and key = $3`,
      [credential, route, key],
    );
    if (held && held.fingerprint !== fingerprint) {
      return Response.json(
        { error: 'this Idempotency-Key was already used with a different request body; send a new key for a new request', code: 'idempotency_key_reused' },
        { status: 422 },
      );
    }
    if (held && held.status !== null) {
      return new Response(held.body, {
        status: held.status,
        headers: { 'content-type': held.content_type ?? 'application/json', 'idempotent-replayed': 'true' },
      });
    }
    // Still running — or released between the insert and the read; either way
    // a retry in a moment gets a real answer.
    return Response.json(
      { error: 'a request with this Idempotency-Key is still running; retry in a moment', code: 'idempotency_in_flight' },
      { status: 409, headers: { 'retry-after': '1' } },
    );
  }

  let response: Response;
  try {
    response = await run();
  } catch (error) {
    await release(db, credential, route, key);
    throw error;
  }
  if (response.status < 200 || response.status > 299) {
    await release(db, credential, route, key);
    return response;
  }
  const text = await response.text();
  await db.query(
    `update api_idempotency_keys set status = $4, content_type = $5, body = $6 where credential = $1 and route = $2 and key = $3`,
    [credential, route, key, response.status, response.headers.get('content-type'), text],
  );
  return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
}

async function release(db: PgDriver, credential: string, route: string, key: string): Promise<void> {
  await db.query(`delete from api_idempotency_keys where credential = $1 and route = $2 and key = $3`, [credential, route, key]);
}
