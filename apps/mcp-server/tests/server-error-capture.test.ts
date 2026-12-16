import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setCaptureSinkForTesting,
  type CapturedError,
} from '../../../packages/db/src/server-errors';
import type { PgDriver } from '../../../packages/db/src/driver';
import { createMcpServer } from '../server';

/**
 * D23 / §13a on THIS service: a deliberately thrown server error reaches the
 * capture through the service's own 500 boundary.
 *
 * The throw is real and the boundary is real — the credential resolver asks the
 * database, the database rejects, and `server.ts`'s single `catch` is what
 * answers. Nothing is stubbed except the sink.
 *
 * NO PGLITE, unlike `harness.ts`. This suite is about what happens when the
 * database is the thing that has failed, so a working one would be in the way —
 * and it keeps a fork-bound suite from booting another WASM Postgres to assert
 * four fields.
 */

const BOOM = 'the pooler dropped the connection';

/**
 * SHAPE-VALID AND UNKNOWN, both deliberately. `cvl_pat_<12 hex>_<64 hex>` is
 * what `api-tokens.ts` parses; anything else is refused as `token_malformed`
 * BEFORE the database is asked, and a malformed token would therefore prove
 * nothing about a boundary that only fires once the resolver reaches the
 * store.
 */
const WELL_FORMED_PAT = `cvl_pat_${'a'.repeat(12)}_${'b'.repeat(64)}`;

/** Fails the way a dead pooler fails: every call rejects. */
const deadDb: PgDriver = {
  query: () => Promise.reject(new Error(BOOM)),
  exec: () => Promise.reject(new Error(BOOM)),
  transaction: () => Promise.reject(new Error(BOOM)),
  close: () => Promise.resolve(),
};

let server: Server;
let base: string;
const captured: CapturedError[] = [];

beforeAll(async () => {
  setCaptureSinkForTesting((record) => captured.push(record));
  server = createMcpServer({ db: deadDb });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  setCaptureSinkForTesting(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('the 500 boundary captures', () => {
  it('records the throw, names the service and the door, and still answers 500', async () => {
    captured.length = 0;
    // CVL-388: through /mcp (lib/rest.ts, whose /api/whoami this used, is deleted); the same resolver, the same boundary.
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${WELL_FORMED_PAT}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });

    // The boundary still behaves: a caller gets an answer, not a hung socket.
    expect(res.status).toBe(500);

    const record = captured.find((r) => r.value === BOOM);
    expect(record, `captured: ${JSON.stringify(captured)}`).toBeDefined();
    expect(record!.service).toBe('mcp');
    expect(record!.kind).toBe('handled');
    expect(record!.context?.path).toBe('/mcp');
    expect(record!.context?.method).toBe('POST');
    expect(record!.frames.length).toBeGreaterThan(0);
  });

  it('says nothing about the failure to the caller', async () => {
    // CVL-388: through /mcp (lib/rest.ts, whose /api/whoami this used, is deleted); the same resolver, the same boundary.
    const res = await fetch(`${base}/mcp`, {
      method: 'POST',
      headers: { authorization: `Bearer ${WELL_FORMED_PAT}`, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    const body = (await res.json()) as { error?: string; code?: string };

    // The record is for us; the answer is for them. A 500 that quoted the
    // database error would hand a stranger the shape of our infrastructure.
    expect(body.code).toBe('internal_error');
    expect(JSON.stringify(body)).not.toContain(BOOM);
  });
});
