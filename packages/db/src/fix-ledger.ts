import { createHash } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * CVL-119 — the fix ledger: append-only, hash-chained.
 *
 * What it is for: an owner must be able to ask "what did you change on my
 * account, and when" and get an answer that cannot have been quietly
 * rewritten afterwards. Each row's hash covers its own bytes AND the
 * previous row's hash, so editing any historic entry breaks every hash
 * after it — `verify` reports the first seq that no longer computes.
 *
 * The chain proves TAMPERING, not authorship. Someone with write access to
 * the database could rewrite an entry and recompute the whole tail. What
 * they cannot do is edit one row and leave the rest looking untouched,
 * which is the realistic failure (a hurried fix, a bad migration) — and the
 * DB-level append-only trigger (0039) is what makes even that require
 * deliberate effort rather than a stray UPDATE.
 */

/** The narrowest driver an append needs. Same reason as `ProposalDriver`:
 *  nothing here closes a pool, and requiring `close()` forces a cast on every
 *  caller that holds a narrower handle. */
export interface LedgerDriver {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
}

export interface LedgerEntryInput {
  workspaceId: string;
  proposalId?: string | null;
  kind: string;
  /** Anything JSON-serialisable. Stored canonicalised. */
  entry: unknown;
}

export interface LedgerRow {
  id: string;
  seq: number;
  proposal_id: string | null;
  kind: string;
  entry: string;
  prev_hash: string;
  hash: string;
  created_at: string;
}

/** The first link's predecessor — a fixed, recognisable anchor. */
export const LEDGER_GENESIS_HASH = '0'.repeat(64);

/**
 * Deterministic JSON: keys sorted at every depth, `undefined` members
 * dropped. Two structurally equal values MUST serialise identically or the
 * chain would break on a re-verify that changed nothing.
 */
export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

/** The link function. Covers position, predecessor, kind and payload — so
 *  reordering rows breaks the chain just as loudly as editing one. */
export function ledgerHash(seq: number, prevHash: string, kind: string, entry: string): string {
  return createHash('sha256').update(`${seq}|${prevHash}|${kind}|${entry}`).digest('hex');
}

/** A stable 60-bit lock key per workspace, derived in JS so the SQL needs no
 *  vendor hash function. Collisions across workspaces would only ever cost a
 *  brief wait, never correctness. */
function lockKeyFor(workspaceId: string): string {
  return BigInt(`0x${workspaceId.replace(/-/g, '').slice(0, 15)}`).toString();
}

/**
 * Append one entry.
 *
 * CONCURRENCY, and why it is a lock and not just a retry: the production
 * callers append INSIDE their transaction, because a fix recorded as done
 * without its ledger row is not a state we allow. But inside a transaction
 * Postgres aborts EVERYTHING on a constraint violation — so a duplicate seq
 * would poison the caller's transaction, and the retry's own next statement
 * would fail with 25P02 and escape, rolling back a status flip whose vendor
 * write had already landed. A transaction-scoped advisory lock serialises
 * the seq claim per workspace so that violation never happens.
 *
 * The lock is held for the caller's transaction and released with it. Outside
 * a transaction it is taken and dropped per statement and therefore does
 * nothing — which is exactly when the retry below is both safe (no
 * transaction to poison) and sufficient.
 */
export async function appendLedger(db: LedgerDriver, input: LedgerEntryInput): Promise<LedgerRow> {
  const entry = canonicalJson(input.entry);
  await db.query('SELECT pg_advisory_xact_lock($1::bigint)', [lockKeyFor(input.workspaceId)]);
  for (let attempt = 0; attempt < 5; attempt++) {
    const tail = await db.query<{ seq: string; hash: string }>(
      `SELECT seq::text AS seq, hash FROM fix_ledger
        WHERE workspace_id = $1 ORDER BY seq DESC LIMIT 1`,
      [input.workspaceId],
    );
    const seq = tail[0] ? Number(tail[0].seq) + 1 : 1;
    const prevHash = tail[0] ? tail[0].hash : LEDGER_GENESIS_HASH;
    const hash = ledgerHash(seq, prevHash, input.kind, entry);
    try {
      const rows = await db.query<LedgerRow>(
        `INSERT INTO fix_ledger (workspace_id, seq, proposal_id, kind, entry, prev_hash, hash)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, seq::int AS seq, proposal_id, kind, entry, prev_hash, hash,
                   created_at::text AS created_at`,
        [input.workspaceId, seq, input.proposalId ?? null, input.kind, entry, prevHash, hash],
      );
      const row = rows[0];
      if (!row) throw new Error('appendLedger: insert returned no row');
      return row;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Someone else took this seq. Re-read the tail and link onto it.
      if (!/duplicate key|unique/i.test(message)) throw error;
    }
  }
  throw new Error('appendLedger: could not claim a sequence number after 5 attempts');
}

export type LedgerVerdict = { ok: true; length: number } | { ok: false; breakAt: number };

/**
 * Walk the chain from the genesis anchor. Answers the FIRST seq that does
 * not compute — everything before it is intact, and that boundary is what
 * an investigator actually needs.
 *
 * A gap in the sequence is a break too: a deleted row is tampering that a
 * hash-only check would miss entirely.
 *
 * CVL-246 — WHAT IT CANNOT SEE, measured rather than reasoned while wiring the
 * nightly audit: a chain truncated at its END. Deleting the last k rows leaves
 * `1..n-k` with no gap and every hash still computing, so it verifies as a
 * shorter intact chain. The claim this function supports is therefore "nobody
 * edited or reordered history", not "nobody erased the end of it" — closing
 * that needs a per-workspace expected length or an external anchor, which is
 * schema. `228-ledger-audit.test.ts` pins the limit as a PASSING test, so
 * whoever closes it is told to come back and delete that test.
 */
export async function verifyLedger(db: PgDriver, workspaceId: string): Promise<LedgerVerdict> {
  const rows = await db.query<{ seq: string; kind: string; entry: string; prev_hash: string; hash: string }>(
    `SELECT seq::text AS seq, kind, entry, prev_hash, hash FROM fix_ledger
      WHERE workspace_id = $1 ORDER BY seq ASC`,
    [workspaceId],
  );
  let prevHash = LEDGER_GENESIS_HASH;
  let expectedSeq = 1;
  for (const row of rows) {
    const seq = Number(row.seq);
    if (seq !== expectedSeq) return { ok: false, breakAt: expectedSeq };
    if (row.prev_hash !== prevHash) return { ok: false, breakAt: seq };
    if (ledgerHash(seq, row.prev_hash, row.kind, row.entry) !== row.hash) {
      return { ok: false, breakAt: seq };
    }
    prevHash = row.hash;
    expectedSeq += 1;
  }
  return { ok: true, length: rows.length };
}

/**
 * CVL-246 — verify EVERY workspace's chain, which is what makes the word
 * "tamper-evident" true rather than available.
 *
 * `verifyLedger` has existed and been correct since CVL-119 with no caller
 * outside its tests. A hash chain nobody walks is a log with extra steps: the
 * tampering it can detect is only detected if something looks, and until now
 * nothing did. `scripts/replay-sweep.ts` calls this nightly.
 *
 * It reads the whole chain per workspace rather than sampling. `fix_ledger`
 * grows one row per approved proposal, `proposals` is the only writer, and
 * there are two rows in production today — so "walk all of it" is correct now
 * and its cost is visible in `entries` when it stops being.
 */
export interface LedgerAudit {
  /** Workspaces holding at least one ledger row. */
  workspaces: number;
  /** Rows covered by an INTACT chain. A broken workspace contributes none —
   *  counting its rows would report coverage the walk did not achieve. */
  entries: number;
  broken: Array<{ workspaceId: string; breakAt: number }>;
}

export async function verifyAllLedgers(db: PgDriver): Promise<LedgerAudit> {
  const rows = await db.query<{ workspace_id: string }>(
    `SELECT DISTINCT workspace_id FROM fix_ledger ORDER BY workspace_id ASC`,
  );
  const audit: LedgerAudit = { workspaces: rows.length, entries: 0, broken: [] };
  for (const { workspace_id: workspaceId } of rows) {
    // Per workspace, and the loop does not stop at the first break: an
    // investigator needs every affected tenant, not the alphabetically first.
    const verdict = await verifyLedger(db, workspaceId);
    if (verdict.ok) audit.entries += verdict.length;
    else audit.broken.push({ workspaceId, breakAt: verdict.breakAt });
  }
  return audit;
}

/**
 * The owner-facing history, newest first. `entry` is parsed back for the
 * caller; the stored text remains the hashed truth.
 *
 * CVL-246 — NO PRODUCTION CALLER, and this is the honest note the ticket asks
 * for rather than a fourth option. CVL-119 shipped the approval queue's
 * schema, API and dashboard, and the dashboard reads `proposals` rows; it
 * never reads the history. The surface that would is a per-proposal "what
 * changed on my account, and when" panel, and it belongs inside the v9
 * framework (**CVL-202**, in progress) rather than as a bare endpoint.
 *
 * It was NOT wired to a new `GET /api/proposals/[id]` in this pass on purpose:
 * an endpoint nothing calls is the same orphan one layer up, which is what
 * this ticket exists to stop rather than to relocate.
 */
export async function listLedger(
  db: PgDriver,
  workspaceId: string,
  limit = 50,
): Promise<Array<Omit<LedgerRow, 'entry'> & { entry: unknown }>> {
  const rows = await db.query<LedgerRow>(
    `SELECT id, seq::int AS seq, proposal_id, kind, entry, prev_hash, hash,
            created_at::text AS created_at
       FROM fix_ledger WHERE workspace_id = $1 ORDER BY seq DESC LIMIT $2`,
    [workspaceId, limit],
  );
  return rows.map((row) => ({ ...row, entry: JSON.parse(row.entry) as unknown }));
}
