import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createConnectServer } from '../server.ts';
import { ConvertlyftDb } from '../../../packages/db/src/db.ts';
import type { PgDriver } from '../../../packages/db/src/driver.ts';
import { AUTHZ_ENV, as, grant, seedPrincipal, type Principal } from './authz-fixtures.ts';

/**
 * CVL-582 S17c GATE (review #1836 r3, HIGH 1b): GET /connect/errors/issue counts an error's events over the window
 * the page sends. Over a month this site archived it answers the refusal every events read answers (200,
 * refused: archived, the months, the window and the sentence) instead of counting that month as zero. A window
 * after it, or none (its last 30 days), reads as before.
 */
let db: ConvertlyftDb;
let ws: string;
let owner: Principal;
let server: Server;
let base: string;
const FP = 'a1a2a3a4b5b60718';
const LINE = "This range reaches January 2025. Visits from then are archived, so they can't be counted here. Pick dates after that.";
const get = (q: string) => fetch(`${base}/connect/errors/issue?ws=${ws}&fingerprint=${FP}${q}`, { headers: as(owner) });

beforeAll(async () => {
  db = await ConvertlyftDb.openInMemory();
  const driver = db.rawDriver() as unknown as PgDriver;
  ws = (await db.createWorkspace('issue archived', 'https://issue-archived.example')).workspace_id;
  owner = await seedPrincipal(db, 'archived-owner@example.com');
  await grant(db, ws, owner, 'owner');
  await driver.exec(
    `INSERT INTO issue_groups (workspace_id, fingerprint, title, level, first_seen, last_seen, event_count, kind, owner, owner_source, status)
     VALUES ($1, $2, 'TypeError: cart is undefined', 'error', '2024-12-01', now() - interval '1 day', 2, 'exception', 'yours', 'rule', 'ongoing')`,
    [ws, FP],
  );
  await driver.exec(
    `insert into events_archive_months (workspace_id, month, state, rows, manifest_path, manifest_sha256, exported_at, verified_at, dropped_at)
     values ($1, '2025-01-01', 'dropped', 5, $2, 'x', now(), now(), now())`, [ws, `events/${ws}/2025-01/manifest.json`]);
  server = createConnectServer({ env: AUTHZ_ENV, store: driver });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}, 120_000);

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await db.close();
});

describe('GET /connect/errors/issue over an archived month', () => {
  it('a window over January 2025 is refused with the months and the sentence', async () => {
    const res = await get('&from=2025-01-05&to=2025-01-20');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ refused: 'archived', months: ['2025-01'], from: '2025-01-05', to: '2025-01-20', line: LINE });
  });

  it('a window after it, and no window (the last 30 days), read the issue as before', async () => {
    for (const q of ['&from=2025-02-01&to=2025-02-10', '']) {
      const res = await get(q);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, any>;
      expect(body.refused).toBeUndefined();
      expect(body.issue.fingerprint).toBe(FP);
    }
  });
});
