import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { vi, afterAll, beforeAll, describe, expect, it } from 'vitest';

// The GitHub connector is OFF in the product (owner ruling 2026-10-14; packages/db/src/features.ts).
// This file pins the dormant code behind it, so it runs with the switch on;
// github-connector-off.test.ts pins what the product does with it off.
vi.mock('../../../packages/db/src/features.ts', () => ({ GITHUB_CONNECTOR: true }));
import {
  setCaptureSinkForTesting,
  type CapturedError,
} from '../../../packages/db/src/server-errors';
import { createConnectServer } from '../server.ts';
import type { PgDriver } from '../lib/connections-store.ts';
import { AUTHZ_ENV, accountCookie } from './authz-fixtures.ts';

/**
 * D23 / §13a on THIS service: a deliberately thrown server error reaches the
 * capture through the service's own 500 boundary.
 *
 * The throw is real and the boundary is real — the store rejects, the failure
 * climbs out of whatever route was mid-flight, and `server.ts`'s single
 * `catch` is what answers. Nothing is stubbed except the sink, so reverting the
 * capture line turns this red and reverting the 502 turns it red as well.
 *
 * NO DATABASE. Every other suite in this directory boots pglite because it is
 * asserting what a route DOES; this one is asserting what happens when the
 * database is exactly what has failed, so a working one would be in the way.
 */

const BOOM = 'the database went away mid-request';

/** A store that fails the way a dead pooler fails: every call rejects. */
const deadStore: PgDriver = {
  query: () => Promise.reject(new Error(BOOM)),
  exec: () => Promise.reject(new Error(BOOM)),
  transaction: () => Promise.reject(new Error(BOOM)),
};

let server: Server;
let base: string;
const captured: CapturedError[] = [];

beforeAll(async () => {
  setCaptureSinkForTesting((record) => captured.push(record));
  server = createConnectServer({ env: AUTHZ_ENV, store: deadStore });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  setCaptureSinkForTesting(null);
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('the 500 boundary captures', () => {
  it('records the throw, names the service and the door, and still answers 502', async () => {
    captured.length = 0;
    // The role check is the first thing this route does that touches the
    // store, so the throw comes from the gate — the deepest, least stubbable
    // place a request can fail in this service.
    const res = await fetch(`${base}/connect/github/install?ws=${randomUUID()}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: accountCookie(randomUUID(), 'owner@example.com'),
      },
      body: '{}',
    });

    // The boundary still behaves: a caller gets an answer, not a hung socket.
    expect(res.status).toBe(502);

    const record = captured.find((r) => r.value === BOOM);
    expect(record, `captured: ${JSON.stringify(captured)}`).toBeDefined();
    expect(record!.service).toBe('connect');
    expect(record!.kind).toBe('handled');
    expect(record!.type).toBe('Error');
    expect(record!.context?.method).toBe('POST');
    expect(record!.context?.path).toBe('/connect/github/install');
    // The query string carries a workspace id and never enters the record.
    expect(String(record!.context?.path ?? '')).not.toContain('ws=');
    expect(record!.frames.length).toBeGreaterThan(0);
  });
});
