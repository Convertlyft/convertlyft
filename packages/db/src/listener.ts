import pg from 'pg';
import { pgSsl } from './supabase-tls';
import type { PgDriver } from './driver';

/**
 * A dedicated LISTEN connection (CVL-134) — the subscribe half of the live
 * event bus. Lives here because raw-connection concerns belong behind the db
 * package (driver.ts owns the pg dependency); the transport logic that uses
 * it stays in the web app's event-bus module.
 */
export interface PgListener {
  start(onPayload: (raw: string) => void, onDown: (err: unknown) => void): Promise<void>;
  stop(): Promise<void>;
}

/** The publish half: one NOTIFY through whatever driver the caller holds. */
export async function pgNotify(driver: PgDriver, channel: string, payload: string): Promise<void> {
  await driver.exec('SELECT pg_notify($1, $2)', [channel, payload]);
}

/**
 * The real LISTEN connection: a dedicated node-postgres client on the direct
 * connection (DATABASE_DIRECT_URL, falling back to DATABASE_URL). Supabase's
 * transaction-mode pooler (port 6543) silently cannot LISTEN, so a pooled URL
 * with no DATABASE_DIRECT_URL fails loudly here — never a silent fallback
 * (CVL-132 finding #3).
 */
export function createNodePgListener(channel: string): PgListener {
  if (!/^[a-z_][a-z0-9_]*$/.test(channel)) {
    throw new Error(`invalid LISTEN channel: ${channel}`);
  }
  let client: pg.Client | null = null;
  let stopping = false;
  return {
    async start(onPayload, onDown) {
      const direct = process.env.DATABASE_DIRECT_URL;
      const url = direct ?? process.env.DATABASE_URL;
      if (!url) {
        throw new Error('LISTEN needs DATABASE_URL or DATABASE_DIRECT_URL');
      }
      if (!direct && /:6543\//.test(url)) {
        throw new Error(
          'LISTEN cannot run on the transaction-mode pooler (port 6543) — set DATABASE_DIRECT_URL to the direct connection',
        );
      }
      const candidate = new pg.Client({ connectionString: url, ssl: pgSsl(url), connectionTimeoutMillis: 10_000 });
      candidate.on('error', (err) => {
        if (!stopping) onDown(err);
      });
      await candidate.connect();
      try {
        await candidate.query(`LISTEN ${channel}`);
      } catch (err) {
        // A connected client that never got its LISTEN would leak one live
        // connection per reconnect attempt — end it before failing the start.
        await candidate.end().catch(() => {});
        throw err;
      }
      candidate.on('notification', (n) => onPayload(n.payload ?? ''));
      client = candidate;
    },
    async stop() {
      stopping = true;
      const open = client;
      client = null;
      if (open) await open.end().catch(() => {});
    },
  };
}
