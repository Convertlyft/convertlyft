import type { PgDriver } from './driver';

/**
 * Connect S1 (CVL-123) — the connection ledger's store.
 *
 * One row per (workspace, provider, environment), and the row MIRRORS
 * Pipedream: nothing here decides whether a channel is connected — the
 * reconciliation in apps/web/lib/connect-channels reads Pipedream's account
 * list and calls these to make the row match. NO TOKENS anywhere in this
 * module or its table (migration 0033): credentials live at Pipedream, the
 * row holds account ids only.
 *
 * Lives beside board.ts rather than in db.ts for the same reason board.ts
 * does: db.ts is over the 500-line rule, and callers reach these through the
 * sanctioned `rawDriver()` path.
 */

export type ConnectionStatus = 'connected' | 'needs_reauth' | 'disconnected';

export type ConnectEnvironment = 'development' | 'production';

/**
 * WHERE THIS ROW'S CREDENTIAL COMES FROM (CVL-15).
 *
 *   pipedream  brokered OAuth. `vaultCredentials` fetches per call.
 *   native     minted by us from a secret we hold — a GitHub App installation
 *              token, signed from our own private key. Not an OAuth flow, so
 *              the vault cannot hold it, and Pipedream must never be asked
 *              about it.
 */
export type ConnectionCustody = 'pipedream' | 'native';

export interface ConnectionRow {
  id: string;
  provider: string;
  /** DEPRECATED, kept one release. Read `account_ref`. */
  pipedream_account_id: string | null;
  custody: ConnectionCustody;
  /**
   * Whatever names the far side: a Pipedream account id, a GitHub installation
   * id, or a shop domain. Only the row's own custody path interprets it, which
   * is why one column is honest rather than three nullable ones.
   */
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

/** Every connection row for ONE workspace in ONE environment — what both the
 *  channels payload and a reconciliation pass read. */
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

/**
 * Reconciliation SAW a healthy account: make the row say connected, bound to
 * that account. `connected_at` stamps the moment the binding is NEW — a
 * refresh that re-confirms the same account keeps the original stamp and
 * only advances `last_ok_at`. A bind is also a fact that supersedes any
 * revoke stamp still on the row, so `revoke_requested_at` clears here.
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
       -- CVL-15: both columns are written for one release. The CASE arms
       -- below still compare pipedream_account_id because that is the value
       -- this path has always keyed on and the two hold the same thing here;
       -- switching the comparison as well would change rebind semantics in
       -- the same commit that introduces the column.
       account_ref = excluded.pipedream_account_id,
       custody = 'pipedream',
       connected_at = CASE
         WHEN connections.status = 'connected'
          AND connections.pipedream_account_id = excluded.pipedream_account_id
         THEN connections.connected_at ELSE now() END,
       -- CVL-125: a different account is a different asset universe — a
       -- rebind onto a NEW account clears the chosen asset so enumeration
       -- picks again; re-confirming the same account keeps the choice.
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
 * CVL-15 — a NATIVE-custody binding: the far side is named by `accountRef`
 * (a GitHub App installation id today) and there is no Pipedream account
 * behind it, so `pipedream_account_id` stays null and reconciliation must
 * never ask Pipedream about this row.
 *
 * Deliberately a second function rather than a flag on `bindConnection`. That
 * one carries the Pipedream-only rebind semantics — parked deletes, the
 * pre-BYO guard, the ≤1-account invariant — and threading a custody parameter
 * through them would put four Pipedream-shaped branches in a path that has no
 * Pipedream in it. The two share the table and the status vocabulary, which is
 * the part that must not fork.
 *
 * A rebind onto a DIFFERENT installation clears the chosen repository, for
 * exactly the reason `bindConnection` clears the asset on a new account: a
 * different installation is a different set of repositories, and keeping the
 * old choice would point `push()` at a repo this installation may not reach.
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
 * CVL-15 — the row a native webhook is talking about. GitHub's
 * `installation.deleted` payload names the installation and nothing else: no
 * workspace, no environment. Scoped to native custody so a Pipedream account
 * id that happens to collide with an installation id can never be matched.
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

/** The bound account exists but is not healthy: the person has to consent
 *  again, and only a connected row can degrade to saying so. When the caller
 *  names the account it RESOLVED (CVL-124: the vault does), the flip also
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
 * The owner revoked: the row flips FIRST and is authoritative — Pipedream
 * cleanup happens after, and its failures are parked, never allowed to keep
 * the row saying connected. Upserts so revoking a never-reconciled channel
 * still leaves a place to park a failed delete.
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
       -- CVL-15: the generic column clears with the one it replaced. A
       -- disconnected row that still named its installation would let the
       -- webhook path find, and act on, a binding the owner already ended.
       account_ref = NULL,
       updated_at = now()`,
    [workspaceId, provider, environment],
  );
}

/**
 * Park (or clear) the Pipedream account ids whose delete has not been
 * confirmed. Empty `ids` clears the column — a retry that confirmed
 * everything. `revokeRequested` stamps `revoke_requested_at`, which is what
 * distinguishes an unfinished REVOKE (surfaced to the owner as
 * revoke_incomplete, and guarded against re-binding by reconciliation) from
 * a duplicate-collapse delete that will quietly be retried.
 *
 * Stamp lifecycle: the revoke stamp wins when this call IS the revoke;
 * otherwise emptying the parked ids ends the stamp's job and NULLs it too.
 * (The other clearing seams: bindConnection, and the link route's mint.)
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

/** The parked-ids column, as the list it abbreviates. */
export function splitPendingDeletes(value: string | null | undefined): string[] {
  return value ? value.split(',').filter((id) => id.length > 0) : [];
}

/**
 * Connect S3 (CVL-125): store the chosen asset (a GSC site, GA4 property,
 * Ads customer, GBP location) for a CONNECTED row. When the caller names the
 * account it resolved (reconciliation and the selection route both do), the
 * write also requires that binding to still stand — an interleaved reconnect
 * onto a new account must not inherit a stale choice. Returns whether the
 * write LANDED, so a caller can refuse to claim success for a guarded no-op.
 */
export async function setConnectionAsset(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: ConnectEnvironment,
  assetRef: string,
  assetLabel: string,
  /** CVL-15: `account_ref`, not `pipedream_account_id`. The two hold the same
   *  value on a brokered row (bindConnection writes both) so this changes
   *  nothing there, and a NATIVE row has no Pipedream account at all — guarding
   *  on the old column made every native pick match zero rows and report
   *  "someone reconnected mid-flight" when nobody had. */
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
 * Connect S2 (CVL-124): a successful credentials retrieval proves the
 * connection works RIGHT NOW — `last_ok_at` advances, and only on a row that
 * still says connected (a row degraded mid-flight keeps its degraded truth).
 */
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

/**
 * Connect S2 (CVL-124): ONE usage-ledger row, idempotent by the table's
 * unique (workspace, provider, kind, ref) index — a replayed ref lands
 * nothing. The vault writes kind='retrieval' with a ref it generated; the
 * operator runtime writes kind='run' through lib/connect-vault's
 * recordRunUsage, never directly.
 */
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

export interface UsagePeriod {
  /** Inclusive ISO instant. */
  from: string;
  /** Exclusive ISO instant — a period boundary belongs to one period only. */
  to: string;
}

export interface UsageStatementRow {
  provider: string;
  kind: 'retrieval' | 'run';
  count: number;
}

/**
 * CVL-128 — THE CREDIT METER'S AUTHORITATIVE INPUT (the statement CVL-115
 * prices; no credit math lives here, and none may).
 *
 * One row per (workspace, provider, kind, ref) by unique index, so a
 * replayed ref — a retried retrieval, a re-run, a duplicated apply — is
 * the SAME consumption and is counted once. That idempotence is precisely
 * what makes the statement billable: asked twice for the same period it
 * answers identically, and a customer can be shown the query that
 * produced their number.
 *
 * Ordering is deterministic (provider, then kind) so two runs of the same
 * period are byte-comparable, not merely set-equal.
 */
export async function usageStatement(
  db: PgDriver,
  workspaceId: string,
  period: UsagePeriod,
): Promise<UsageStatementRow[]> {
  const rows = await db.query<{ provider: string; kind: 'retrieval' | 'run'; count: string }>(
    `SELECT provider, kind, count(*)::text AS count
       FROM connection_usage
      WHERE workspace_id = $1
        AND at >= $2::timestamptz
        AND at <  $3::timestamptz
      GROUP BY provider, kind
      ORDER BY provider ASC, kind ASC`,
    [workspaceId, period.from, period.to],
  );
  return rows.map((r) => ({ provider: r.provider, kind: r.kind, count: Number(r.count) }));
}

/**
 * CVL-94: has this exact usage ref already landed? The mutate seam's
 * idempotency read — a duplicate apply key must never re-fire the vendor
 * call, and the ledger row is the durable memory of "this ran".
 */
export async function hasConnectionUsage(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  kind: 'retrieval' | 'run',
  ref: string,
): Promise<boolean> {
  const rows = await db.query<{ one: number }>(
    `SELECT 1 AS one FROM connection_usage
      WHERE workspace_id = $1 AND provider = $2 AND kind = $3 AND ref = $4`,
    [workspaceId, provider, kind, ref],
  );
  return rows.length > 0;
}

/**
 * CVL-251 — the snippet install confirmation, and the two writes that make
 * "did it actually land?" answerable at all.
 *
 * Before this, the product opened a draft pull request, the owner merged it on
 * their own host, and nothing happened. A tag that landed in a file the
 * framework does not render, a CSP that blocks the script, a merge that was
 * reverted — all four looked identical from our side: a connected row and a
 * `sessions` count that does not move.
 */

/**
 * Record that a snippet request was opened. FIRST PUSH WINS.
 *
 * `where snippet_pushed_at is null` is the whole of it: `push()` is idempotent
 * by change-hash, so a second press finds the same branch and reports the
 * request that already exists. Restarting the clock there would make a
 * customer who pressed twice look like they merged slower than they did, and
 * would reset a wait that is already close to its timeout.
 *
 * Returns whether this call was the one that started the clock — so a caller
 * can tell "I began the wait" from "a wait was already running", without
 * reading the row back and racing another press.
 */
export async function markSnippetPushed(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: string,
  at: Date,
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE connections
        SET snippet_pushed_at = $4, updated_at = now()
      WHERE workspace_id = $1 AND provider = $2 AND environment = $3
        AND snippet_pushed_at IS NULL
      RETURNING id`,
    [workspaceId, provider, environment, at.toISOString()],
  );
  return rows.length > 0;
}

export interface SnippetConfirmation {
  /** Waits still outstanding after this pass. */
  waiting: number;
  /** Waits this pass closed, because an event finally arrived. */
  confirmed: number;
}

/**
 * Close every outstanding wait whose workspace has received an event SINCE the
 * push. One pass, run by the nightly sweep.
 *
 * THE EVIDENCE IS TRAFFIC, never a merge notification. A webhook saying a pull
 * request merged tells us a file changed; it says nothing about whether the
 * tag runs, which is the only thing an owner is actually promised. So the
 * question asked here is the narrow one: did anything at all arrive from this
 * workspace after we opened the request?
 *
 * `is_internal` is deliberately NOT filtered. An internal event — the owner
 * [removed when published: a note that named a real site or a private business detail]
 * stranger's, and it is the FIRST event most installs will ever see. Filtering
 * it would leave a working install unconfirmed until a real visitor happened
 * by, which is exactly the silence this exists to end.
 */
export async function confirmSnippetInstalls(db: PgDriver, at: Date): Promise<SnippetConfirmation> {
  const confirmed = await db.query<{ id: string }>(
    `UPDATE connections c
        SET snippet_confirmed_at = $1, updated_at = now()
      WHERE c.snippet_pushed_at IS NOT NULL
        AND c.snippet_confirmed_at IS NULL
        AND EXISTS (
          SELECT 1 FROM events_v2 e
           WHERE e.workspace_id = c.workspace_id
             AND e.occurred_at > c.snippet_pushed_at
        )
      RETURNING c.id`,
    [at.toISOString()],
  );
  const waiting = await db.query<{ n: string }>(
    `SELECT count(*)::text AS n FROM connections
      WHERE snippet_pushed_at IS NOT NULL AND snippet_confirmed_at IS NULL`,
  );
  return { confirmed: confirmed.length, waiting: Number(waiting[0]?.n ?? 0) };
}

export interface SnippetInstallState {
  pushedAt: string | null;
  confirmedAt: string | null;
}

/**
 * What one channel's install looks like right now. Three states out of two
 * nullable timestamps: never pushed, waiting, confirmed — no fourth column
 * holding a word derived from the other two.
 */
export async function snippetInstallState(
  db: PgDriver,
  workspaceId: string,
  provider: string,
  environment: string,
): Promise<SnippetInstallState | null> {
  const rows = await db.query<{ pushed_at: string | null; confirmed_at: string | null }>(
    `SELECT snippet_pushed_at::text AS pushed_at, snippet_confirmed_at::text AS confirmed_at
       FROM connections
      WHERE workspace_id = $1 AND provider = $2 AND environment = $3`,
    [workspaceId, provider, environment],
  );
  const row = rows[0];
  return row ? { pushedAt: row.pushed_at, confirmedAt: row.confirmed_at } : null;
}
