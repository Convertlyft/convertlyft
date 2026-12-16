import {
  disconnectConnection,
  findNativeConnections,
  setConnectionAsset,
  type PgDriver,
} from './connections-store.ts';
import type { EnvSource } from './connect-native.ts';
import { verifyWebhookSignature } from './github-install.ts';
import type { PgDriver as DbDriver } from '../../../packages/db/src/driver.ts';
import { markErrorFixed } from '../../../packages/db/src/error-triage.ts';
import { resolveIssueRef } from '../../../packages/db/src/error-detail.ts';

/**
 * GitHub telling us the owner changed their mind (CVL-15, ported), and — since Task 11 — GitHub
 * telling us a fix shipped (§7.4, Q6).
 *
 * The HMAC over the RAW body is the whole gate — this endpoint is called by
 * GitHub's servers, so no session could authenticate it, and a
 * re-serialized body is a different byte string. UNCONFIGURED REFUSES: a
 * webhook endpoint that accepts unsigned payloads when a variable is missing
 * is an open door that looks shut, and `installation.deleted` disconnects a
 * customer's integration.
 *
 * FOUR EVENTS now:
 *
 *   installation.deleted            they removed the App. The row goes
 *                                   disconnected. THE SNIPPET STAYS INSTALLED
 *                                   — it is a line in their own repository.
 *   installation_repositories.removed
 *                                   they took OUR repository out of the
 *                                   installation. The row stays connected and
 *                                   loses its selection, so the vault answers
 *                                   needs_selection until one is picked again.
 *   pull_request (closed, merged)   our own error-fix PR landed. Its branch is
 *                                   `convertlyft/error-<8 hex>` (Ruling R3) —
 *                                   never anything else, so matching the name
 *                                   is the whole of "is this ours" — and
 *                                   `markErrorFixed(…, 'pr_merged')` starts the
 *                                   clock at `merged_at`.
 *   push (to the default branch)    a commit says `Fixes CVL-E<8 hex>` (the
 *                                   short ref, same 8 hex), and
 *                                   `markErrorFixed(…, 'commit')` starts the
 *                                   clock when the push ARRIVED (`now`), never
 *                                   at the commit's own timestamp: that is the
 *                                   AUTHORED date, which can be days before the
 *                                   commit reached the default branch, and
 *                                   every visit in between ran the old code.
 *
 * ONE INSTALLATION, POSSIBLY SEVERAL WORKSPACES: `findNativeConnections` can
 * [removed when published: a note that named a real site or a private business detail]
 * installation). The fingerprint prefix is resolved against ALL of them
 * together, not the first one that happens to match — a workspace that does
 * [removed when published: a note that named a real site or a private business detail]
 * happen to hold the same 8 hex prefix are refused as ambiguous rather than
 * guessed between (Ruling R3), exactly as `resolveIssueRef` already refuses
 * an ambiguous prefix inside one workspace.
 *
 * DEDUPE: GitHub redelivers on a timeout or a 5xx, and the two events above
 * are the two events on this endpoint with a real side effect worth not
 * repeating (`installation.deleted`'s disconnect is already idempotent as a
 * `status` write). `x-github-delivery` is a GUID per delivery attempt at the
 * SAME event; it rides in the `fix_marker` activity row `markErrorFixed`
 * already writes (`detail.delivery_id`) rather than a new table — a second
 * delivery with the same id, for the same issue, is a no-op.
 *
 * Anything else is acknowledged and ignored: GitHub retries a non-2xx, and
 * retrying something we will never handle is noise on both sides.
 *
 * Pure in/out — the server reads the raw body and headers, this decides.
 */

/** Ruling R3, verbatim: the branch our own fix-PR flow (story 16) opens, and the only branch name
 *  this handler treats as "ours". */
const FIX_BRANCH_RE = /^convertlyft\/error-([0-9a-f]{8})$/;

/** A commit closing the loop names the issue's short ref. Case-insensitive like `resolveIssueRef`'s
 *  own `REF_RE` (`error-detail.ts`) — a person can type or paste this into a commit message.
 *  Fix round 1: bounded on both sides — `(?<![a-z])` refuses "unfixes"/"prefixes" (a longer word that
 *  merely contains "fixes" is not the keyword), and `(?![0-9a-f])` refuses a 9th hex digit right after
 *  the 8 (an ordinary hex-looking string one character too long must never be silently truncated into
 *  someone else's valid 8-hex prefix). Neither assertion requires a character to exist — a letter-less
 *  start of message and a non-hex character right after both still match. */
const FIXES_COMMIT_RE = /(?<![a-z])fixes\s+CVL-E([0-9a-f]{8})(?![0-9a-f])/gi;

/** Adapts this service's `PgDriver` (no `close`) to the shape `markErrorFixed` and `resolveIssueRef`
 *  are typed against (`packages/db/src/driver.ts`). Mirrors `ask-tools.ts`'s `asDbDriver` without
 *  pulling that module's much larger Ask-surface dependency graph into a webhook handler. `close` is
 *  never called on this path — a webhook never owns the pool. */
function dbDriverOf(db: PgDriver): DbDriver {
  return {
    query: (sql, params) => db.query(sql, params),
    exec: (sql, params) => db.exec(sql, params),
    transaction: (fn) => db.transaction((tx) => fn(dbDriverOf(tx))),
    close: async () => {
      throw new Error('github-webhook: this service does not own the database pool');
    },
  };
}

type ResolveResult =
  | { ok: true; workspaceId: string; fingerprint: string }
  | { ok: false; reason: 'not_found' | 'ambiguous' };

/** Resolves a `CVL-E<8 hex>` ref against every workspace this installation is bound to (not just the
 *  first). An ambiguous match inside ANY one of them, or one match apiece in two different ones, is
 *  refused the same way — a workspace whose own issue list happens to collide with another's is not
 *  a reason to guess (Ruling R3). */
async function resolveAcrossWorkspaces(
  db: DbDriver, workspaceIds: string[], ref: string,
): Promise<ResolveResult> {
  const matches: Array<{ workspaceId: string; fingerprint: string }> = [];
  for (const workspaceId of workspaceIds) {
    const result = await resolveIssueRef(db, workspaceId, { ref });
    if (result.ok) matches.push({ workspaceId, fingerprint: result.fingerprint });
    else if (result.reason === 'ambiguous') return { ok: false, reason: 'ambiguous' };
  }
  if (matches.length === 0) return { ok: false, reason: 'not_found' };
  if (matches.length > 1) return { ok: false, reason: 'ambiguous' };
  return { ok: true, ...matches[0]! };
}

/** True when this exact delivery already marked this issue fixed — the `fix_marker` activity row
 *  `markErrorFixed` writes carries `detail.delivery_id` for exactly this check. */
async function alreadyDelivered(
  store: PgDriver, workspaceId: string, fingerprint: string, deliveryId: string,
): Promise<boolean> {
  const rows = await store.query<{ hit: number }>(
    `SELECT 1 AS hit FROM issue_activity
      WHERE workspace_id = $1 AND fingerprint = $2 AND kind = 'fix_marker' AND detail ->> 'delivery_id' = $3
      LIMIT 1`,
    [workspaceId, fingerprint, deliveryId],
  );
  return rows.length > 0;
}

export async function handleGithubWebhook(
  store: PgDriver,
  env: EnvSource,
  raw: string,
  signatureHeader: string | null,
  eventHeader: string | null,
  deliveryId: string | null = null,
  /** When this delivery was received — the marker time for a `push` (final review, item 1). */
  now: Date = new Date(),
): Promise<{ status: number; body: unknown }> {
  if (!verifyWebhookSignature(raw, signatureHeader, env)) {
    return { status: 401, body: { error: 'bad_signature' } };
  }

  let body: {
    action?: unknown;
    installation?: { id?: unknown };
    repositories_removed?: Array<{ full_name?: unknown }>;
    pull_request?: { merged?: unknown; merged_at?: unknown; head?: { ref?: unknown } };
    ref?: unknown;
    repository?: { default_branch?: unknown };
    commits?: Array<{ message?: unknown }>;
  };
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    return { status: 400, body: { error: 'invalid JSON body' } };
  }

  const installationId = body.installation?.id;
  if (typeof installationId !== 'number' && typeof installationId !== 'string') {
    return { status: 200, body: { ok: true, handled: 'no installation named' } };
  }

  const rows = await findNativeConnections(store, 'github', String(installationId));
  if (rows.length === 0) return { status: 200, body: { ok: true, handled: 'no connection' } };

  // THE EVENT, NOT JUST THE ACTION WORD: a signed `repository` event with
  // {"action":"deleted"} — which needs only the Metadata permission — must
  // never disconnect anyone. Only these two pairs act.
  if (eventHeader === 'installation' && body.action === 'deleted') {
    for (const row of rows) {
      await disconnectConnection(store, row.workspace_id, 'github', row.environment);
    }
    return { status: 200, body: { ok: true, handled: 'disconnected', rows: rows.length } };
  }

  if (
    eventHeader === 'installation_repositories' &&
    body.action === 'removed' &&
    Array.isArray(body.repositories_removed)
  ) {
    const removed = new Set(
      body.repositories_removed
        .map((repo) => repo?.full_name)
        .filter((name): name is string => typeof name === 'string'),
    );
    let cleared = 0;
    for (const row of rows) {
      // Only when it is THE repository this workspace picked. Another
      // repository leaving an installation is none of our business.
      if (row.asset_ref === null || !removed.has(row.asset_ref)) continue;
      await setConnectionAsset(store, row.workspace_id, 'github', row.environment, '', '');
      cleared += 1;
    }
    return { status: 200, body: { ok: true, handled: 'selection cleared', rows: cleared } };
  }

  const workspaceIds = rows.map((r) => r.workspace_id);
  const db = dbDriverOf(store);

  if (eventHeader === 'pull_request') {
    // Only a MERGE closes the loop — a PR closed without merging shipped nothing.
    if (body.action !== 'closed' || body.pull_request?.merged !== true) {
      return { status: 200, body: { ok: true, handled: 'ignored' } };
    }
    const headRef = body.pull_request?.head?.ref;
    const mergedAt = body.pull_request?.merged_at;
    if (typeof headRef !== 'string' || typeof mergedAt !== 'string') {
      return { status: 200, body: { ok: true, handled: 'ignored' } };
    }
    const branch = FIX_BRANCH_RE.exec(headRef);
    if (!branch) return { status: 200, body: { ok: true, handled: 'ignored' } };

    const resolved = await resolveAcrossWorkspaces(db, workspaceIds, `CVL-E${branch[1]}`);
    if (!resolved.ok) return { status: 200, body: { ok: true, handled: resolved.reason } };
    if (deliveryId && (await alreadyDelivered(store, resolved.workspaceId, resolved.fingerprint, deliveryId))) {
      return { status: 200, body: { ok: true, handled: 'duplicate' } };
    }
    const fixMarkedAt = await markErrorFixed(
      db, resolved.workspaceId, resolved.fingerprint, 'pr_merged', mergedAt,
      deliveryId ? { delivery_id: deliveryId } : {},
    );
    return { status: 200, body: { ok: true, handled: 'fixed', fixMarkedAt } };
  }

  if (eventHeader === 'push') {
    const ref = body.ref;
    const defaultBranch = body.repository?.default_branch;
    // Only the default branch counts — a fix on a feature branch is not live.
    if (typeof ref !== 'string' || typeof defaultBranch !== 'string' || ref !== `refs/heads/${defaultBranch}`) {
      return { status: 200, body: { ok: true, handled: 'ignored' } };
    }
    const commits = Array.isArray(body.commits) ? body.commits : [];
    // Received, not authored: the commit reached the live branch now (see the header).
    const at = now.toISOString();
    let fixed = 0;
    let outcome: 'ignored' | 'ambiguous' | 'duplicate' | 'fixed' = 'ignored';
    for (const commit of commits) {
      const message = typeof commit?.message === 'string' ? commit.message : '';
      // One commit can name several refs — `matchAll` over the global regex catches each.
      for (const match of message.matchAll(FIXES_COMMIT_RE)) {
        const resolved = await resolveAcrossWorkspaces(db, workspaceIds, `CVL-E${match[1]!.toLowerCase()}`);
        if (!resolved.ok) {
          if (resolved.reason === 'ambiguous') outcome = 'ambiguous';
          continue;
        }
        if (deliveryId && (await alreadyDelivered(store, resolved.workspaceId, resolved.fingerprint, deliveryId))) {
          if (outcome === 'ignored') outcome = 'duplicate';
          continue;
        }
        await markErrorFixed(
          db, resolved.workspaceId, resolved.fingerprint, 'commit', at,
          deliveryId ? { delivery_id: deliveryId } : {},
        );
        fixed += 1;
        outcome = 'fixed';
      }
    }
    return { status: 200, body: { ok: true, handled: outcome, fixed } };
  }

  return { status: 200, body: { ok: true, handled: 'ignored' } };
}
