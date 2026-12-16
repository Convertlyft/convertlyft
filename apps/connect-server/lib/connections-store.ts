import type pg from 'pg';

/**
 * The connections ledger, over a plain `pg` pool.
 *
 * The SQL is ported statement-for-statement from packages/db/src/connections.ts
 * (itself migration 0033 + 0058) so this service reads and writes the SAME
 * prod rows the old app did — same upsert keys, same guards, same status
 * vocabulary. Both custodies are carried: the native GitHub bind and the
 * Pipedream bind/park/delete the brokered Google providers reconcile against.
 *
 * NO TOKEN COLUMNS are read or written here, exactly as upstream: a row says
 * "the workspace is connected", it can never authenticate as the customer.
 *
 * `PgDriver` is the minimal seam the ported libs were written against — the
 * old `@convertlyft/db` driver answered `query` (rows) and `exec` (no rows);
 * `pgStore` adapts a `pg.Pool` to it, and tests hand a fake instead.
 */

export interface PgDriver {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  /** BEGIN/COMMIT on ONE connection, ROLLBACK on throw — the same shape
   *  `@convertlyft/db`'s driver answers, so the pglite driver the tests hand in
   *  satisfies this interface as-is. Needed because `markInsight` moves a row
   *  and its rule counter together, and half of that is worse than neither. */
  transaction<T>(fn: (tx: PgDriver) => Promise<T>): Promise<T>;
}

export function pgStore(pool: pg.Pool): PgDriver {
  const over = (run: (sql: string, params: unknown[]) => Promise<{ rows: unknown[] }>): PgDriver => ({
    async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
      return (await run(sql, params)).rows as T[];
    },
    async exec(sql: string, params: unknown[] = []): Promise<void> {
      await run(sql, params);
    },
    // Nesting would need SAVEPOINTs, and nothing here nests. Refuse loudly
    // rather than silently running the inner block outside its own boundary.
    transaction() {
      throw new Error('nested transaction');
    },
  });
  return {
    ...over((sql, params) => pool.query(sql, params)),
    async transaction<T>(fn: (tx: PgDriver) => Promise<T>): Promise<T> {
      // The pool is max:1 in production, so this checkout serialises the
      // service's queries for the length of the transaction — which is what we
      // want: a mark is two writes and nobody may read between them.
      const client = await pool.connect();
      let broken: Error | undefined;
      try {
        await client.query('begin');
        const out = await fn(over((sql, params) => client.query(sql, params)));
        await client.query('commit');
        return out;
      } catch (err) {
        // A failed transaction may leave the connection mid-transaction (a client-side
        // query_timeout does not end it): destroy it, never hand it back to the pool.
        // Incident 2026-10-16: a leftover READ ONLY transaction refused ingest INSERTs.
        broken = err as Error;
        await client.query('rollback').catch(() => {});
        throw err;
      } finally {
        client.release(broken);
      }
    },
  };
}

export type ConnectionStatus = 'connected' | 'needs_reauth' | 'disconnected';

/** The CHECK constraint in migration 0033 — no other values exist. */
export type ConnectEnvironment = 'development' | 'production';

/** `native` is the only custody this service reads or writes (0058). */
export type ConnectionCustody = 'pipedream' | 'native';

export interface ConnectionRow {
  id: string;
  provider: string;
  pipedream_account_id: string | null;
  custody: ConnectionCustody;
  /** The GitHub App installation id on native rows. */
  account_ref: string | null;
  environment: ConnectEnvironment;
  asset_ref: string | null;
  asset_label: string | null;
  status: ConnectionStatus;
  connected_at: string | null;
  last_ok_at: string | null;
  pending_delete_account_id: string | null;
  revoke_requested_at: string | null;
}

const AT = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const COLUMNS =
  `id, provider, pipedream_account_id, custody, account_ref, environment, asset_ref, asset_label, status, ` +
  `${AT('connected_at')} AS connected_at, ${AT('last_ok_at')} AS last_ok_at, ` +
  `pending_delete_account_id, ${AT('revoke_requested_at')} AS revoke_requested_at`;

/** Every connection row for ONE workspace in ONE environment. */
export async function listConnections(
  db: PgDriver,
  workspaceId: string,
  environment: ConnectEnvironment,
): Promise<ConnectionRow[]> {
  return db.query<ConnectionRow>(
    `SELECT ${COLUMNS} FROM connections
      WHERE workspace_id = $1 AND environment = $2
      ORDER BY provider ASC`,
    [workspaceId, environment],
  );
}

/** The parked-ids column, as the list it abbreviates. */
export function splitPendingDeletes(value: string | null | undefined): string[] {
  return value ? value.split(',').filter((id) => id.length > 0) : [];
}

/**
 * A PIPEDREAM-custody binding: `accountId` is the Pipedream account id, and
 * — as upstream (packages/db/src/connections.ts) — it is written to BOTH
 * `pipedream_account_id` and `account_ref`, so a brokered row's `account_ref`
 * IS the Pipedream account id and every asset/data path can key on the one
 * column. `connected_at` stamps the moment the binding is NEW — a refresh
 * that re-confirms the same account keeps the original stamp. A rebind onto
 * a DIFFERENT account clears the chosen asset (a different account is a
 * different asset universe), and a bind supersedes any revoke stamp still on
 * the row, so `revoke_requested_at` clears here.
 */
export async function bindConnection(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  accountId: string,
): Promise<void> {
  await db.exec(
    `INSERT INTO connections
       (workspace_id, provider, environment, pipedream_account_id, account_ref, status, connected_at, last_ok_at)
     VALUES ($1, $2, $3, $4, $4, 'connected', now(), now())
     ON CONFLICT (workspace_id, provider, environment) DO UPDATE SET
       status = 'connected',
       pipedream_account_id = excluded.pipedream_account_id,
       account_ref = excluded.pipedream_account_id,
       custody = 'pipedream',
       connected_at = CASE
         WHEN connections.status = 'connected'
          AND connections.pipedream_account_id = excluded.pipedream_account_id
         THEN connections.connected_at ELSE now() END,
       asset_ref = CASE
         WHEN connections.pipedream_account_id = excluded.pipedream_account_id
         THEN connections.asset_ref ELSE NULL END,
       asset_label = CASE
         WHEN connections.pipedream_account_id = excluded.pipedream_account_id
         THEN connections.asset_label ELSE NULL END,
       last_ok_at = now(),
       revoke_requested_at = NULL,
       updated_at = now()`,
    [workspaceId, provider, environment, accountId],
  );
}

/**
 * Park (or clear) the Pipedream account ids whose delete has not been
 * confirmed. Empty `ids` clears the column — a retry that confirmed
 * everything. `revokeRequested` stamps `revoke_requested_at`, which is what
 * distinguishes an unfinished REVOKE (surfaced to the owner as
 * revoke_incomplete, and guarded against re-binding by reconciliation) from
 * a duplicate-collapse delete that will quietly be retried.
 */
export async function setPendingDeletes(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  ids: string[],
  revokeRequested = false,
): Promise<void> {
  await db.exec(
    `UPDATE connections SET
       pending_delete_account_id = $4,
       revoke_requested_at = CASE
         WHEN $5 THEN now()
         WHEN $4::text IS NULL THEN NULL
         ELSE revoke_requested_at END,
       updated_at = now()
      WHERE workspace_id = $1 AND provider = $2 AND environment = $3`,
    [workspaceId, provider, environment, ids.length > 0 ? ids.join(',') : null, revokeRequested],
  );
}

/**
 * A successful MINT lifts the revoke guard: the owner opening the door again
 * is the one signal that whatever account the new consent creates is wanted,
 * so reconciliation may bind for this pair once more. The link route is the
 * chosen clearing seam (not the bind path alone) because reconciliation
 * refuses to bind while the stamp is set — waiting for a bind to clear it
 * would deadlock the reconnect. Parked deletes stay parked; only the stamp
 * clears.
 */
export async function clearRevokeRequested(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
): Promise<void> {
  await db.exec(
    `UPDATE connections SET revoke_requested_at = NULL, updated_at = now()
      WHERE workspace_id = $1 AND provider = $2 AND environment = $3`,
    [workspaceId, provider, environment],
  );
}

/** A NATIVE-custody binding: `accountRef` is the GitHub App installation id and
 * there is no Pipedream account behind it. A rebind onto a DIFFERENT
 * installation clears the chosen repository — a different installation is a
 * different set of repositories, and keeping the old choice would point a push
 * at a repo this installation may not reach.
 */
export async function bindNativeConnection(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  accountRef: string,
): Promise<void> {
  await db.exec(
    `INSERT INTO connections
       (workspace_id, provider, environment, custody, account_ref, status, connected_at, last_ok_at)
     VALUES ($1, $2, $3, 'native', $4, 'connected', now(), now())
     ON CONFLICT (workspace_id, provider, environment) DO UPDATE SET
       status = 'connected',
       custody = 'native',
       account_ref = excluded.account_ref,
       pipedream_account_id = NULL,
       connected_at = CASE
         WHEN connections.status = 'connected'
          AND connections.account_ref = excluded.account_ref
         THEN connections.connected_at ELSE now() END,
       asset_ref = CASE
         WHEN connections.account_ref = excluded.account_ref
         THEN connections.asset_ref ELSE NULL END,
       asset_label = CASE
         WHEN connections.account_ref = excluded.account_ref
         THEN connections.asset_label ELSE NULL END,
       last_ok_at = now(),
       revoke_requested_at = NULL,
       updated_at = now()`,
    [workspaceId, provider, environment, accountRef],
  );
}

/**
 * The row a native webhook is talking about. GitHub's `installation.deleted`
 * payload names the installation and nothing else — no workspace, no
 * environment. Scoped to native custody so a Pipedream account id that happens
 * to collide with an installation id can never be matched.
 */
export async function findNativeConnections(
  db: PgDriver,
  provider: string,
  accountRef: string,
): Promise<Array<ConnectionRow & { workspace_id: string; environment: ConnectEnvironment }>> {
  return db.query(
    `SELECT ${COLUMNS}, workspace_id FROM connections
      WHERE provider = $1 AND account_ref = $2 AND custody = 'native'`,
    [provider, accountRef],
  );
}

/**
 * The owner revoked: the row flips and is authoritative. A disconnected row
 * that still named its installation would let the webhook path find, and act
 * on, a binding the owner already ended — so `account_ref` clears with it.
 */
export async function disconnectConnection(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
): Promise<void> {
  await db.exec(
    `INSERT INTO connections (workspace_id, provider, environment, status)
     VALUES ($1, $2, $3, 'disconnected')
     ON CONFLICT (workspace_id, provider, environment) DO UPDATE SET
       status = 'disconnected',
       pipedream_account_id = NULL,
       account_ref = NULL,
       updated_at = now()`,
    [workspaceId, provider, environment],
  );
}

/** Only a connected row can degrade to needs_reauth — a row already degraded
 *  or disconnected keeps its own truth. When the caller names the Pipedream
 *  account it RESOLVED (the vault's brokered branch does), the flip also
 *  requires that binding to still stand — a row rebound to a new account
 *  between resolution and flip keeps its fresh truth. */
export async function markNeedsReauth(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  pipedreamAccountId?: string,
): Promise<void> {
  const params: unknown[] = [workspaceId, provider, environment];
  let accountGuard = '';
  if (pipedreamAccountId !== undefined) {
    params.push(pipedreamAccountId);
    accountGuard = ' AND pipedream_account_id = $4';
  }
  await db.exec(
    `UPDATE connections SET status = 'needs_reauth', updated_at = now()
      WHERE workspace_id = $1 AND provider = $2 AND environment = $3
        AND status = 'connected'${accountGuard}`,
    params,
  );
}

/**
 * Store the chosen repository for a CONNECTED row. The `accountRef` guard
 * makes the write require the binding the caller resolved to still stand — an
 * interleaved reconnect onto a new installation must not inherit a stale
 * choice. Returns whether the write LANDED.
 */
export async function setConnectionAsset(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  assetRef: string,
  assetLabel: string,
  accountRef?: string,
): Promise<boolean> {
  const params: unknown[] = [workspaceId, provider, environment, assetRef, assetLabel];
  let accountGuard = '';
  if (accountRef !== undefined) {
    params.push(accountRef);
    accountGuard = ' AND account_ref = $6';
  }
  const rows = await db.query<{ asset_ref: string }>(
    `UPDATE connections SET asset_ref = $4, asset_label = $5, updated_at = now()
      WHERE workspace_id = $1 AND provider = $2 AND environment = $3
        AND status = 'connected'${accountGuard}
      RETURNING asset_ref`,
    params,
  );
  return rows.length > 0;
}

/**
 * CVL-551: what the bound account may do on the picked property (Search Console's permissionLevel), stored beside
 * asset_ref, with the asset_ref it was read for (asset_permission_ref): a permission counts only while that is still
 * asset_ref, so one written for an earlier pick is never read as this one's. Its own statement: before 0500 is applied
 * the columns are missing (42703), which must never cost the pick (the property reads as not verified, as every row
 * picked before this did); any other failure is thrown.
 */
export async function setConnectionAssetPermission(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  assetRef: string,
  permission: string | null,
): Promise<void> {
  try {
    await db.query(
      `UPDATE connections SET asset_permission = $5, asset_permission_ref = $4
        WHERE workspace_id = $1 AND provider = $2 AND environment = $3 AND asset_ref = $4`,
      [workspaceId, provider, environment, assetRef, permission],
    );
  } catch (e) {
    if ((e as { code?: string }).code !== '42703') throw e; // the columns are not there yet: not verified
  }
}

/** CVL-551: the stored permission on the picked property, or null (not stored, stored for another property, or the
 *  columns not there yet). */
export async function connectionAssetPermission(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
): Promise<string | null> {
  try {
    const [r] = await db.query<{ p: string | null }>(
      `SELECT asset_permission AS p FROM connections WHERE workspace_id = $1 AND provider = $2 AND environment = $3
          AND asset_permission_ref = asset_ref`,
      [workspaceId, provider, environment],
    );
    return r?.p ?? null;
  } catch { return null; }
}

/** A successful credential use proves the connection works RIGHT NOW — and
 *  only on a row that still says connected. */
export async function touchConnectionOk(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
): Promise<void> {
  await db.exec(
    `UPDATE connections SET last_ok_at = now(), updated_at = now()
      WHERE workspace_id = $1 AND provider = $2 AND environment = $3
        AND status = 'connected'`,
    [workspaceId, provider, environment],
  );
}

/** ONE usage-ledger row, idempotent by the table's unique index. */
export async function recordConnectionUsage(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  kind: 'retrieval' | 'run',
  ref: string,
): Promise<void> {
  await db.exec(
    `INSERT INTO connection_usage (workspace_id, provider, kind, ref)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (workspace_id, provider, kind, ref) DO NOTHING`,
    [workspaceId, provider, kind, ref],
  );
}

/**
 * Record that a snippet pull request was opened. FIRST PUSH WINS: a second
 * press finds the same branch and must not restart a clock already running.
 * Never fails the caller — the pull request is open on the customer's host
 * whatever our row says.
 */
export async function markSnippetPushed(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  at: Date,
): Promise<void> {
  await db.exec(
    `UPDATE connections
        SET snippet_pushed_at = $4, updated_at = now()
      WHERE workspace_id = $1 AND provider = $2 AND environment = $3
        AND snippet_pushed_at IS NULL`,
    [workspaceId, provider, environment, at.toISOString()],
  );
}

/** What the push and scan paths need from the workspace row — the tag's
 *  public key, the funnel template that decides ecommerce autocapture, and
 *  the site origin every URL-writing guard rule is checked against. */
export interface WorkspaceSnapshot {
  site_url: string | null;
  public_key: string;
  funnel_template: 'ecommerce' | 'lead_gen' | null;
}

export async function workspaceSnapshot(
  db: PgDriver,
  workspaceId: string,
): Promise<WorkspaceSnapshot | null> {
  const rows = await db.query<WorkspaceSnapshot>(
    'SELECT site_url, public_key, funnel_template FROM workspaces WHERE id = $1',
    [workspaceId],
  );
  return rows[0] ?? null;
}
