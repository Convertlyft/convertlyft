import type { PgDriver } from './driver';
import { appendLedger, canonicalJson } from './fix-ledger';

/**
 * CVL-119 — the approval queue.
 *
 * THE STATE MACHINE LIVES IN THE GUARDS, exactly as operator_runs does:
 * every transition is a single UPDATE whose WHERE clause admits only the
 * legal source states, so an illegal transition matches zero rows and
 * answers false — it never throws and never half-applies.
 *
 * The one rule the whole file exists to keep: A VENDOR MUTATION HAPPENS AT
 * MOST ONCE PER PROPOSAL. Everything here — the applying claim, the stored
 * result, the crash protocol — is in service of that. When we cannot
 * determine whether a mutation landed, we STOP and say so; we never retry
 * into a maybe.
 */

/**
 * THE NARROWEST DRIVER THIS FILE NEEDS — query, exec and a transaction.
 *
 * Not `PgDriver`, which also carries `close()`. Nothing here closes a pool,
 * and requiring the method means a caller holding a narrower handle (the
 * connect-server route family holds one without `close`) cannot pass it
 * without a cast — a cast at a type boundary being exactly where a real
 * mismatch would stop being visible. `markInsight` narrows the same way and
 * for the same reason.
 *
 * `PgDriver` satisfies this structurally, so every existing caller is
 * unaffected.
 */
export interface ProposalDriver {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  transaction<T>(fn: (tx: ProposalDriver) => Promise<T>): Promise<T>;
}

export const PROPOSAL_STATUSES = [
  // S17. The agent writes proposals now (G2-Q22), and a draft it has not sent
  // is not a fix waiting for a press — 0039's machine started at
  // `queued_for_approval`, which assumes somebody already decided it was worth
  // the owner's attention.
  'drafted',
  'queued_for_approval',
  'approved',
  'applying',
  'applied',
  'apply_failed',
  'rejected',
  'superseded',
  'reverting',
  'reverted',
  'revert_failed',
] as const;

export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export interface ProposalRow {
  id: string;
  workspace_id: string;
  run_id: string | null;
  fix_identity: string;
  status: ProposalStatus;
  title: string;
  detail: unknown;
  baseline: unknown;
  revert_plan: unknown;
  apply_result: unknown;
  /** A READ of the entity taken right after the successful mutation — the
   *  only honest basis for the undo's staleness check. Null when that read
   *  failed, which makes the undo refuse rather than guess. */
  applied_state: unknown;
  revert_result: unknown;
  idempotency_key: string | null;
  owner_note: string | null;
  vendor_error: string | null;
  superseded_by: string | null;
  /** 'agent' or 'owner'. Shown on every Drafts row (G2-Q31) and not derivable:
   *  the same route serves both. */
  drafted_by: string;
  /** The optional "why" from a dismissal, in the owner's own words. The agent
   *  reads it the following week; it is never rendered back as our reason. */
  dismissed_note: string | null;
  state_entered_at: string;
  created_at: string;
}

const COLUMNS = `id, workspace_id, run_id, fix_identity, status, title, detail, baseline,
                 revert_plan, apply_result, applied_state, revert_result, idempotency_key,
                 owner_note, vendor_error, superseded_by, drafted_by, dismissed_note,
                 state_entered_at::text AS state_entered_at, created_at::text AS created_at`;

/**
 * Owner-facing failure copy. Plain language, and it states the limit in the
 * same breath as the finding: when a vendor call fails mid-flight we do NOT
 * know whether the change landed, and saying "nothing was changed" would be
 * inventing a fact we do not have.
 */
export const OWNER_NOTE_APPLY_FAILED =
  'We could not confirm this change went through, so we have not recorded it as applied. ' +
  'We will not try again on our own — check the channel, or ask us to retry.';

export const OWNER_NOTE_REVERT_FAILED =
  'We could not confirm this change was undone, so we have left it recorded as applied. ' +
  'We will not try again on our own — check the channel, or ask us to retry.';

export const OWNER_NOTE_STALE =
  'This changed at the provider since we proposed it, so we stopped and put it back in your ' +
  'queue rather than overwrite something you did.';

/**
 * A read that FAILED is not drift. Reporting "this changed at the provider"
 * when we never managed to look would be asserting a vendor event we did not
 * observe — the exact fabrication this file refuses everywhere else. We say
 * what we know: we could not see it, so we did nothing.
 */
export const OWNER_NOTE_CANNOT_READ =
  'We could not read this setting at your provider just now, so we changed nothing. ' +
  'We will not try again on our own — reconnect the channel, or ask us to retry.';

export const OWNER_NOTE_CRASH_UNDETERMINED =
  'We were interrupted while making this change and could not tell whether it went through. ' +
  'We have left it for you to decide rather than risk doing it twice.';

export interface EnqueueInput {
  workspaceId: string;
  runId?: string | null;
  fixIdentity: string;
  title: string;
  detail: unknown;
  /** Vendor state as it was when this was proposed. REQUIRED: a proposal
   *  with no recorded baseline cannot be staleness-checked, and applying it
   *  would mean overwriting whatever is there now, sight unseen. */
  baseline: unknown;
  /** REQUIRED for the same reason Undo is a promise, not a hope: computed
   *  at propose time, when we can still see what we are about to change. */
  revertPlan: unknown;
  idempotencyKey?: string | null;
}

export interface EnqueueResult {
  id: string;
  /** The queued rows this one displaced (queue hygiene: one live proposal
   *  per fix identity, so an owner never sees the same fix twice). */
  supersededIds: string[];
  /** Set when a previous proposal for this identity was displaced — the
   *  card's "previously proposed on <date>" line. */
  previouslyProposedAt: string | null;
}

/**
 * Enqueue a proposal, superseding any queued proposal for the same fix
 * identity. Both statements ride ONE transaction: a superseded row with no
 * replacement would silently drop a fix from the owner's queue.
 */
export async function enqueueProposal(db: ProposalDriver, input: EnqueueInput): Promise<EnqueueResult> {
  return db.transaction(async (tx) => {
    const displaced = await tx.query<{ id: string; created_at: string }>(
      `UPDATE proposals SET status = 'superseded', state_entered_at = now(), updated_at = now()
        WHERE workspace_id = $1 AND fix_identity = $2 AND status = 'queued_for_approval'
        RETURNING id, created_at::text AS created_at`,
      [input.workspaceId, input.fixIdentity],
    );
    const rows = await tx.query<{ id: string }>(
      `INSERT INTO proposals (workspace_id, run_id, fix_identity, title, detail,
                              baseline, revert_plan, idempotency_key)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8)
       RETURNING id`,
      [
        input.workspaceId,
        input.runId ?? null,
        input.fixIdentity,
        input.title,
        JSON.stringify(input.detail ?? {}),
        JSON.stringify(input.baseline ?? null),
        JSON.stringify(input.revertPlan ?? null),
        input.idempotencyKey ?? null,
      ],
    );
    const id = rows[0]?.id;
    if (!id) throw new Error('enqueueProposal: insert returned no row');
    if (displaced.length > 0) {
      await tx.exec(`UPDATE proposals SET superseded_by = $1 WHERE id = ANY($2::uuid[])`, [
        id,
        displaced.map((row) => row.id),
      ]);
    }
    return {
      id,
      supersededIds: displaced.map((row) => row.id),
      previouslyProposedAt: displaced[0]?.created_at ?? null,
    };
  });
}

/** Workspace-scoped read. The workspace predicate is on EVERY query in this
 *  file — a proposal id from another tenant must answer not-found, not a
 *  row. */
export async function getProposal(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
): Promise<ProposalRow | null> {
  const rows = await db.query<ProposalRow>(
    `SELECT ${COLUMNS} FROM proposals WHERE id = $1 AND workspace_id = $2`,
    [proposalId, workspaceId],
  );
  return rows[0] ?? null;
}

export async function listProposals(
  db: ProposalDriver,
  workspaceId: string,
  statuses: readonly ProposalStatus[] = ['queued_for_approval'],
): Promise<ProposalRow[]> {
  return db.query<ProposalRow>(
    `SELECT ${COLUMNS} FROM proposals
      WHERE workspace_id = $1 AND status = ANY($2::text[])
      ORDER BY created_at ASC`,
    [workspaceId, statuses],
  );
}

async function transition(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
  from: readonly ProposalStatus[],
  to: ProposalStatus,
  extra?: { ownerNote?: string | null; vendorError?: string | null },
): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `UPDATE proposals
        SET status = $4, state_entered_at = now(), updated_at = now(),
            owner_note = COALESCE($5, owner_note),
            vendor_error = COALESCE($6, vendor_error)
      WHERE id = $1 AND workspace_id = $2 AND status = ANY($3::text[])
      RETURNING id`,
    [
      proposalId,
      workspaceId,
      from,
      to,
      extra?.ownerNote ?? null,
      extra?.vendorError ? extra.vendorError.slice(0, 1000) : null,
    ],
  );
  return rows.length > 0;
}

/**
 * The staleness bounce. It cannot be a plain transition: while this row sat
 * in `approved`, a later run may have queued a NEWER proposal for the same
 * fix identity — and `proposals_one_queued_per_identity` allows exactly one
 * queued row per identity, so sending this one back would raise a unique
 * violation and strand it in `applying` forever.
 *
 * When a newer proposal is already waiting, this row is superseded BY it
 * rather than duplicated beside it: the newer one was computed against
 * fresher vendor state, which is precisely what the staleness check just
 * told us we lacked.
 */
async function bounceToQueue(
  db: ProposalDriver,
  row: ProposalRow,
  ownerNote: string,
  vendorError: string | null,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const queued = await tx.query<{ id: string }>(
      `SELECT id FROM proposals
        WHERE workspace_id = $1 AND fix_identity = $2 AND status = 'queued_for_approval'
        LIMIT 1`,
      [row.workspace_id, row.fix_identity],
    );
    const successor = queued[0]?.id ?? null;
    const moved = await tx.query<{ id: string }>(
      `UPDATE proposals
          SET status = $3, superseded_by = COALESCE($4, superseded_by),
              owner_note = $5, vendor_error = $6,
              state_entered_at = now(), updated_at = now()
        WHERE id = $1 AND status = $2
        RETURNING id`,
      [
        row.id,
        'applying',
        successor ? 'superseded' : 'queued_for_approval',
        successor,
        ownerNote,
        vendorError ? vendorError.slice(0, 1000) : null,
      ],
    );
    return moved.length > 0;
  });
}

/* --- S17: DRAFTS, REOPENING, AND THE COPY-READY PATH ---------------------
 *
 * 0039 built the queue, the state machine and the hash-chained ledger, and
 * nothing ever produced a row. What follows is the rest of the machine the
 * producers need, and it is deliberately the SAME shape as what is above it:
 * every transition is a guarded UPDATE whose WHERE clause carries the
 * workspace and the statuses it is legal from, so an illegal move matches
 * zero rows and answers false rather than throwing.
 */

/** One block of a copy-ready proposal: a thing the owner pastes somewhere. */
export interface ProposalBlockRow {
  id: string;
  proposal_id: string;
  workspace_id: string;
  kind: string;
  page_url: string;
  content: string;
  finding_id: string | null;
  position: number;
  released_at: string | null;
  copied_at: string | null;
}

const BLOCK_COLUMNS = `id, proposal_id, workspace_id, kind, page_url, content, finding_id,
                       position, released_at::text AS released_at, copied_at::text AS copied_at`;

export interface DraftBlockInput {
  kind: string;
  pageUrl: string;
  content: string;
  findingId?: string | null;
}

export interface DraftInput extends EnqueueInput {
  /** 'agent' for the weekly cycle, 'owner' for a pressed "Write the fix". */
  draftedBy?: 'agent' | 'owner';
  /** The copy-ready blocks. Empty for a proposal that applies through an
   *  adapter (S18's draft PR) rather than through the owner's clipboard. */
  blocks?: readonly DraftBlockInput[];
}

/**
 * Write a proposal the owner has not been asked about yet.
 *
 * Same supersede rule as `enqueueProposal`, over `drafted` rather than
 * `queued_for_approval`: the weekly cycle runs again next week and must not
 * leave two drafts for one fix. The blocks are written here, unreleased --
 * they exist so the review can show them, and they become copyable only when
 * the owner approves.
 */
export async function draftProposal(db: ProposalDriver, input: DraftInput): Promise<EnqueueResult> {
  return db.transaction(async (tx) => {
    const displaced = await tx.query<{ id: string; created_at: string }>(
      `UPDATE proposals SET status = 'superseded', state_entered_at = now(), updated_at = now()
        WHERE workspace_id = $1 AND fix_identity = $2 AND status = 'drafted'
        RETURNING id, created_at::text AS created_at`,
      [input.workspaceId, input.fixIdentity],
    );
    const rows = await tx.query<{ id: string }>(
      `INSERT INTO proposals (workspace_id, run_id, fix_identity, status, title, detail,
                              baseline, revert_plan, idempotency_key, drafted_by)
       VALUES ($1, $2, $3, 'drafted', $4, $5::jsonb, $6::jsonb, $7::jsonb, $8, $9)
       RETURNING id`,
      [
        input.workspaceId,
        input.runId ?? null,
        input.fixIdentity,
        input.title,
        JSON.stringify(input.detail ?? {}),
        JSON.stringify(input.baseline ?? null),
        JSON.stringify(input.revertPlan ?? null),
        input.idempotencyKey ?? null,
        input.draftedBy ?? 'agent',
      ],
    );
    const id = rows[0]?.id;
    if (!id) throw new Error('draftProposal: insert returned no row');
    let position = 0;
    for (const block of input.blocks ?? []) {
      await tx.exec(
        `INSERT INTO proposal_blocks (proposal_id, workspace_id, kind, page_url, content,
                                      finding_id, position)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [id, input.workspaceId, block.kind, block.pageUrl, block.content,
          block.findingId ?? null, position++],
      );
    }
    if (displaced.length > 0) {
      await tx.exec(`UPDATE proposals SET superseded_by = $1 WHERE id = ANY($2::uuid[])`, [
        id,
        displaced.map((row) => row.id),
      ]);
    }
    return {
      id,
      supersededIds: displaced.map((row) => row.id),
      previouslyProposedAt: displaced[0]?.created_at ?? null,
    };
  });
}

/**
 * Move a row into the queue, supersede-safe.
 *
 * 0039's partial unique index allows ONE `queued_for_approval` row per
 * (workspace, fix identity). A bare guarded UPDATE into that status therefore
 * RAISES when a queued row for the same identity already exists — and an
 * uncaught raise out of a route is a 500 where the caller documented a 409.
 * `bounceToQueue` has dealt with this since 0039; these two movers were
 * written without it.
 *
 * The older queued row is superseded rather than the new move refused: the
 * newer row is the one somebody just acted on, and leaving the owner two cards
 * for one fix is the duplication the index exists to stop.
 */
async function moveIntoQueue(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
  from: readonly ProposalStatus[],
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const rows = await tx.query<{ fix_identity: string }>(
      `SELECT fix_identity FROM proposals
        WHERE id = $1 AND workspace_id = $2 AND status = ANY($3::text[])`,
      [proposalId, workspaceId, from],
    );
    const identity = rows[0]?.fix_identity;
    if (!identity) return false;
    await tx.exec(
      `UPDATE proposals SET status = 'superseded', superseded_by = $3,
              state_entered_at = now(), updated_at = now()
        WHERE workspace_id = $1 AND fix_identity = $2
          AND status = 'queued_for_approval' AND id <> $3`,
      [workspaceId, identity, proposalId],
    );
    const moved = await tx.query<{ id: string }>(
      `UPDATE proposals SET status = 'queued_for_approval',
              state_entered_at = now(), updated_at = now()
        WHERE id = $1 AND workspace_id = $2 AND status = ANY($3::text[])
        RETURNING id`,
      [proposalId, workspaceId, from],
    );
    return moved.length > 0;
  });
}

/** Send a draft to the owner's inbox: drafted -> queued_for_approval. */
export async function sendForApproval(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
): Promise<boolean> {
  return moveIntoQueue(db, workspaceId, proposalId, ['drafted']);
}

/**
 * Reopen a dismissal: rejected -> queued_for_approval.
 *
 * 0039 called `rejected` terminal. G2-Q31 says Dismissed can come back, and
 * the `dismissed_note` survives the reopen on purpose -- the agent reads the
 * owner's own words the following week, which it cannot do if the only way
 * back is a new row with a new identity.
 */
export async function reopenProposal(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
): Promise<boolean> {
  return moveIntoQueue(db, workspaceId, proposalId, ['rejected']);
}

/** Every block of one proposal, in the order the review shows them. */
export async function listBlocks(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
): Promise<ProposalBlockRow[]> {
  return db.query<ProposalBlockRow>(
    `SELECT ${BLOCK_COLUMNS} FROM proposal_blocks
      WHERE proposal_id = $1 AND workspace_id = $2 ORDER BY position`,
    [proposalId, workspaceId],
  );
}

export interface CopyOutcome {
  ok: boolean;
  /** True on the press that made every released block copied. */
  applied: boolean;
}

/**
 * Record that the owner pressed Copy on one block.
 *
 * THE PRESS IS THE EVIDENCE. Without it, `applied` would mean "we showed him
 * some text" and the ledger entry under it would be a receipt for nothing. So
 * the row is stamped, and when the last released block is stamped the proposal
 * reaches `applied` -- with ONE ledger entry, written there and not at
 * `approved`, because approving is a decision and copying is the change.
 *
 * Copying twice is allowed and records nothing the second time: the owner may
 * paste a block again, and the ledger is append-only.
 */
export async function copyBlock(
  db: ProposalDriver,
  workspaceId: string,
  blockId: string,
): Promise<CopyOutcome> {
  return db.transaction(async (tx) => {
    // Released only. A block nobody approved is not copyable, and the
    // workspace predicate is on the same statement rather than a read before
    // it -- a check and a write in two statements is a race.
    const stamped = await tx.query<{ proposal_id: string }>(
      `UPDATE proposal_blocks SET copied_at = COALESCE(copied_at, now())
        WHERE id = $1 AND workspace_id = $2 AND released_at IS NOT NULL
        RETURNING proposal_id`,
      [blockId, workspaceId],
    );
    const proposalId = stamped[0]?.proposal_id;
    if (!proposalId) return { ok: false, applied: false };

    // THE LOCK BEFORE THE COUNT, and it is not belt-and-braces. Two owners
    // pressing Copy on the last two blocks at once each read the other's block
    // as still uncopied under READ COMMITTED, both answer `applied: false`, and
    // the proposal stays `approved` with every block copied and NO LEDGER
    // ENTRY — a receipt silently never written for a change that happened.
    await tx.query(
      `SELECT id FROM proposals WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
      [proposalId, workspaceId],
    );

    const remaining = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM proposal_blocks
        WHERE proposal_id = $1 AND released_at IS NOT NULL AND copied_at IS NULL`,
      [proposalId],
    );
    if ((remaining[0]?.n ?? 0) > 0) return { ok: true, applied: false };

    // The status guard is what makes the ledger entry singular: a second press
    // on an already-applied proposal matches zero rows and appends nothing.
    const moved = await tx.query<{ id: string; fix_identity: string; title: string }>(
      `UPDATE proposals SET status = 'applied', state_entered_at = now(), updated_at = now()
        WHERE id = $1 AND workspace_id = $2 AND status = 'approved'
        RETURNING id, fix_identity, title`,
      [proposalId, workspaceId],
    );
    const row = moved[0];
    if (!row) return { ok: true, applied: false };

    await appendLedger(tx, {
      workspaceId,
      proposalId,
      kind: 'applied',
      entry: {
        fix_identity: row.fix_identity,
        title: row.title,
        how: 'copy_ready',
        blocks_copied: true,
      },
    });
    return { ok: true, applied: true };
  });
}

/**
 * Could not apply.
 *
 * approved/applying -> apply_failed, with the owner sentence and NO ledger
 * entry: nothing changed, so there is nothing to record. The idempotency key
 * is left alone so a Retry is the same attempt rather than a second one.
 */
export async function markApplyFailed(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
  vendorError?: string,
): Promise<boolean> {
  return transition(db, workspaceId, proposalId, ['approved', 'applying'], 'apply_failed', {
    ownerNote: OWNER_NOTE_APPLY_FAILED,
    vendorError: vendorError ?? null,
  });
}

/**
 * Retry a failed apply: apply_failed -> approved.
 *
 * WITHOUT THIS, `apply_failed` WAS TERMINAL. The ticket asks for "Could not
 * apply + Retry with the same key", and keeping the key was only half of it:
 * `applyProposal` moves from `approved`, nothing moved a row back there, and
 * every retry answered `illegal_state` forever. The Retry button had no code
 * behind it.
 *
 * SAME KEY, DELIBERATELY. `idempotency_key` is untouched, so the vendor sees
 * one attempt however many times the owner presses — which is the whole reason
 * the key exists. The owner note is cleared because it describes a failure the
 * owner has now chosen to move past.
 */
export async function retryProposal(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
): Promise<boolean> {
  const moved = await transition(db, workspaceId, proposalId, ['apply_failed'], 'approved');
  if (moved) {
    await db.exec(
      `UPDATE proposals SET owner_note = NULL WHERE id = $1 AND workspace_id = $2`,
      [proposalId, workspaceId],
    );
  }
  return moved;
}

/** Owner approves: queued_for_approval → approved. False = not theirs, or
 *  no longer queued (rejected, superseded, already moving). */
export async function approveProposal(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const moved = await transition(tx, workspaceId, proposalId, ['queued_for_approval'], 'approved');
    if (!moved) return false;
    // APPROVAL IS WHAT MAKES A BLOCK COPYABLE, and the two ride one
    // transaction: an approved proposal whose blocks were never released is a
    // fix the owner said yes to and cannot act on.
    await tx.exec(
      `UPDATE proposal_blocks SET released_at = COALESCE(released_at, now())
        WHERE proposal_id = $1 AND workspace_id = $2`,
      [proposalId, workspaceId],
    );
    return true;
  });
}

/**
 * Owner dismisses: queued_for_approval -> rejected.
 *
 * NO LONGER TERMINAL (S17, G2-Q31): `reopenProposal` brings it back. The
 * optional `why` is the owner's own words and is stored as given -- the agent
 * reads it the following week, and it is never rendered back as our reason.
 */
export async function rejectProposal(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
  why?: string,
): Promise<boolean> {
  const moved = await transition(db, workspaceId, proposalId, ['queued_for_approval'], 'rejected');
  if (moved && why) {
    await db.exec(
      `UPDATE proposals SET dismissed_note = $3 WHERE id = $1 AND workspace_id = $2`,
      [proposalId, workspaceId, why.slice(0, 2000)],
    );
  }
  return moved;
}

/**
 * What the runtime must be able to do at a vendor for a fix to be applied
 * or undone. Deliberately three narrow operations: read the live state,
 * write once under an idempotency key, and — for crash recovery only —
 * answer whether a specific keyed mutation already landed.
 */
export interface ProposalAdapter {
  /** Fresh vendor state for the entity this proposal touches. */
  readState(proposal: ProposalRow): Promise<unknown>;
  /** The single vendor write. CVL-94's mutate(op, idempotency_key). */
  mutate(proposal: ProposalRow, plan: unknown, idempotencyKey: string): Promise<unknown>;
}

export type ApplyOutcome =
  | { ok: true; result: unknown; replayed: boolean }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'illegal_state'
        | 'in_flight'
        | 'stale'
        | 'unreadable'
        | 'vendor_failed';
      status?: ProposalStatus;
    };

interface FlowConfig {
  from: ProposalStatus;
  inFlight: ProposalStatus;
  done: ProposalStatus;
  failed: ProposalStatus;
  /** Where a staleness bounce sends the row. */
  bounceTo: ProposalStatus;
  resultColumn: 'apply_result' | 'revert_result';
  /** Apply records a post-mutation read as the undo's future comparison
   *  basis. Revert has nothing after it, so it records none. */
  recordsAppliedState: boolean;
  /** What the fresh vendor read is compared against. */
  expected: (row: ProposalRow) => unknown;
  plan: (row: ProposalRow) => unknown;
  failedNote: string;
  ledgerKind: string;
  keySuffix: string;
}

const APPLY: FlowConfig = {
  from: 'approved',
  inFlight: 'applying',
  done: 'applied',
  failed: 'apply_failed',
  bounceTo: 'queued_for_approval',
  resultColumn: 'apply_result',
  recordsAppliedState: true,
  expected: (row) => row.baseline,
  plan: (row) => row.detail,
  failedNote: OWNER_NOTE_APPLY_FAILED,
  ledgerKind: 'fix_applied',
  keySuffix: 'apply',
};

const REVERT: FlowConfig = {
  from: 'applied',
  inFlight: 'reverting',
  done: 'reverted',
  failed: 'revert_failed',
  // An undo that finds drift does NOT go back in the queue as a new fix —
  // it stays applied, which is the truth, and says why it stopped.
  bounceTo: 'applied',
  resultColumn: 'revert_result',
  recordsAppliedState: false,
  // Compared against the post-apply READ, not the vendor's mutate response:
  // a resource name is not a state, and comparing a fresh read to one would
  // refuse every undo we ever attempted.
  expected: (row) => row.applied_state,
  plan: (row) => row.revert_plan,
  failedNote: OWNER_NOTE_REVERT_FAILED,
  ledgerKind: 'fix_reverted',
  keySuffix: 'revert',
};

function mutationKey(row: ProposalRow, suffix: string): string {
  return `${row.idempotency_key ?? row.id}:${suffix}`;
}

async function runFlow(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
  adapter: ProposalAdapter,
  flow: FlowConfig,
): Promise<ApplyOutcome> {
  // 1. Claim. The row is locked, state-checked and moved to its in-flight
  //    status in ONE transaction, which COMMITS before any vendor call —
  //    a transaction held open across a network round trip exhausts the
  //    pool, and the in-flight status is precisely the crash marker the
  //    recovery sweep looks for.
  const claim = await db.transaction(async (tx) => {
    const rows = await tx.query<ProposalRow>(
      `SELECT ${COLUMNS} FROM proposals WHERE id = $1 AND workspace_id = $2 FOR UPDATE`,
      [proposalId, workspaceId],
    );
    const row = rows[0];
    if (!row) return { kind: 'not_found' as const };
    // The idempotent replay: already done, so answer with what the vendor
    // said the first time and perform NO second write.
    if (row.status === flow.done) {
      return { kind: 'replay' as const, result: row[flow.resultColumn] };
    }
    if (row.status === flow.inFlight) return { kind: 'in_flight' as const };
    if (row.status !== flow.from) return { kind: 'illegal' as const, status: row.status };
    await tx.exec(
      `UPDATE proposals SET status = $2, state_entered_at = now(), updated_at = now()
        WHERE id = $1`,
      [proposalId, flow.inFlight],
    );
    return { kind: 'claimed' as const, row };
  });

  if (claim.kind === 'not_found') return { ok: false, reason: 'not_found' };
  if (claim.kind === 'replay') return { ok: true, result: claim.result, replayed: true };
  if (claim.kind === 'in_flight') return { ok: false, reason: 'in_flight' };
  if (claim.kind === 'illegal') return { ok: false, reason: 'illegal_state', status: claim.status };

  const row = claim.row;

  // 2. Staleness. The precomputed plan was built against a vendor state we
  //    read earlier; if that state moved, the plan may undo someone else's
  //    deliberate change. Stop and hand it back.
  const bounce = async (ownerNote: string, vendorError: string | null): Promise<void> => {
    if (flow.bounceTo === 'queued_for_approval') {
      await bounceToQueue(db, row, ownerNote, vendorError);
      return;
    }
    await transition(db, workspaceId, proposalId, [flow.inFlight], flow.bounceTo, {
      ownerNote,
      vendorError,
    });
  };

  let live: unknown;
  try {
    live = await adapter.readState(row);
  } catch (error) {
    // We could not look. That is NOT drift, and must not be reported as it.
    await bounce(OWNER_NOTE_CANNOT_READ, error instanceof Error ? error.message : String(error));
    return { ok: false, reason: 'unreadable' };
  }
  if (canonicalJson(live) !== canonicalJson(flow.expected(row))) {
    await bounce(OWNER_NOTE_STALE, null);
    return { ok: false, reason: 'stale' };
  }

  // 3. The one vendor write.
  let result: unknown;
  try {
    result = await adapter.mutate(row, flow.plan(row), mutationKey(row, flow.keySuffix));
  } catch (error) {
    await transition(db, workspaceId, proposalId, [flow.inFlight], flow.failed, {
      ownerNote: flow.failedNote,
      vendorError: error instanceof Error ? error.message : String(error),
    });
    return { ok: false, reason: 'vendor_failed' };
  }

  // 4. What the change actually left behind, measured rather than assumed —
  //    the undo's future staleness basis. A read that fails leaves null,
  //    and null never matches a live read, so the undo refuses instead of
  //    guessing. It is deliberately NOT allowed to fail the apply: the
  //    vendor write already succeeded.
  let appliedState: unknown = null;
  if (flow.recordsAppliedState) {
    appliedState = await adapter.readState(row).catch(() => null);
  }

  // 5. Ledger append and status flip in ONE transaction: a fix recorded as
  //    done with no ledger entry — or a ledger entry for a fix the queue
  //    never marked done — is not a state the database may hold.
  //    The status guard matters as much as the transaction: a crash sweep
  //    may already have resolved this row while we were slow at the vendor.
  //    Landing it a second time would append a SECOND ledger entry for ONE
  //    mutation — into a table nothing can delete from.
  const landed = await db.transaction(async (tx) => {
    const moved = await tx.query<{ id: string }>(
      `UPDATE proposals SET status = $2, ${flow.resultColumn} = $3::jsonb,
              applied_state = CASE WHEN $4 THEN $5::jsonb ELSE applied_state END,
              state_entered_at = now(), updated_at = now()
        WHERE id = $1 AND status = $6
        RETURNING id`,
      [
        proposalId,
        flow.done,
        JSON.stringify(result ?? null),
        flow.recordsAppliedState,
        JSON.stringify(appliedState ?? null),
        flow.inFlight,
      ],
    );
    if (moved.length === 0) return false;
    await appendLedger(tx, {
      workspaceId,
      proposalId,
      kind: flow.ledgerKind,
      entry: {
        fix_identity: row.fix_identity,
        title: row.title,
        plan: flow.plan(row),
        result: result ?? null,
      },
    });
    return true;
  });

  // The vendor write happened either way — but someone else already recorded
  // this proposal's outcome, and their record stands.
  if (!landed) return { ok: false, reason: 'illegal_state' };
  return { ok: true, result, replayed: false };
}

/** Apply an approved proposal. See runFlow for the ordering. */
export async function applyProposal(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
  adapter: ProposalAdapter,
): Promise<ApplyOutcome> {
  return runFlow(db, workspaceId, proposalId, adapter, APPLY);
}

/** Undo an applied proposal. Mirrors apply exactly — same lock, same
 *  state-check, same staleness re-read, same one-transaction landing. */
export async function revertProposal(
  db: ProposalDriver,
  workspaceId: string,
  proposalId: string,
  adapter: ProposalAdapter,
): Promise<ApplyOutcome> {
  return runFlow(db, workspaceId, proposalId, adapter, REVERT);
}

export interface StuckProposal {
  row: ProposalRow;
  /** Which flow was interrupted. */
  flow: 'apply' | 'revert';
  /** The key the interrupted mutation would have carried. */
  mutationKey: string;
}

/** Rows parked in a transient state past the timeout: crash markers. */
export async function findStuckProposals(
  db: ProposalDriver,
  nowIso: string,
  timeoutMinutes = 15,
): Promise<StuckProposal[]> {
  const rows = await db.query<ProposalRow>(
    `SELECT ${COLUMNS} FROM proposals
      WHERE status IN ('applying', 'reverting')
        AND state_entered_at < $1::timestamptz - ($2 || ' minutes')::interval
      ORDER BY state_entered_at ASC`,
    [nowIso, String(timeoutMinutes)],
  );
  return rows.map((row) => {
    const flow = row.status === 'applying' ? ('apply' as const) : ('revert' as const);
    return { row, flow, mutationKey: mutationKey(row, flow) };
  });
}

/**
 * What a caller must be able to answer about an interrupted mutation. It is
 * a callback rather than an adapter because determining "did this land"
 * needs the web app's vendor clients, and this package must not depend on
 * them.
 */
export type StuckResolver = (stuck: StuckProposal) => Promise<{
  finding: 'landed' | 'not_landed' | 'undetermined';
  vendorResult?: unknown;
  appliedState?: unknown;
}>;

export interface StuckSweepResult {
  examined: number;
  resolved: number;
  /** Still in flight after this sweep: either no resolver was supplied, or
   *  the resolver itself failed. Reported so they can be alerted on rather
   *  than sitting invisible — a proposal stuck in `applying` is refused by
   *  every retry and shows on no owner's queue. */
  unresolved: string[];
}

/**
 * The crash sweep. Runs beside the dead-man's switch for operator runs and
 * for the same reason: work interrupted mid-flight leaves a row nothing
 * else will ever move.
 *
 * A resolver that THROWS leaves its row in flight for the next sweep — we
 * could not determine anything, and inventing a finding here would be the
 * one thing this protocol exists to prevent. Without a resolver at all, the
 * sweep reports and changes nothing.
 */
export async function sweepStuckProposals(
  db: ProposalDriver,
  nowIso: string,
  resolver?: StuckResolver,
  timeoutMinutes = 15,
): Promise<StuckSweepResult> {
  const stuck = await findStuckProposals(db, nowIso, timeoutMinutes);
  const unresolved: string[] = [];
  let resolved = 0;
  for (const row of stuck) {
    if (!resolver) {
      unresolved.push(row.row.id);
      continue;
    }
    try {
      const finding = await resolver(row);
      const moved = await resolveStuckProposal(db, row, finding.finding, {
        vendorResult: finding.vendorResult,
        appliedState: finding.appliedState,
      });
      if (moved) resolved += 1;
      else unresolved.push(row.row.id);
    } catch {
      unresolved.push(row.row.id);
    }
  }
  return { examined: stuck.length, resolved, unresolved };
}

/**
 * Resolve one crash marker. The caller has re-read vendor state under the
 * mutation key and answers ONLY what it found:
 *
 *   'landed'       — the mutation is present at the vendor. Record it:
 *                    ledger append + the done status, one transaction.
 *   'not_landed'   — provably absent. Return the row to the state it left,
 *                    where the owner can decide again.
 *   'undetermined' — we could not tell. The row goes to its failed state
 *                    with owner-visible copy that says exactly that. WE DO
 *                    NOT MUTATE AGAIN on a maybe.
 */
export async function resolveStuckProposal(
  db: ProposalDriver,
  stuck: StuckProposal,
  finding: 'landed' | 'not_landed' | 'undetermined',
  opts?: {
    /** Whatever the vendor reported about the mutation. */
    vendorResult?: unknown;
    /** The state read that PROVED it landed — which is exactly the undo's
     *  staleness basis, so it is recorded as such. */
    appliedState?: unknown;
  },
): Promise<boolean> {
  const flow = stuck.flow === 'apply' ? APPLY : REVERT;
  const { row } = stuck;
  const workspaceId = row.workspace_id;

  if (finding === 'not_landed') {
    return transition(db, workspaceId, row.id, [flow.inFlight], flow.from, {
      ownerNote: null,
      vendorError: null,
    });
  }
  if (finding === 'undetermined') {
    return transition(db, workspaceId, row.id, [flow.inFlight], flow.failed, {
      ownerNote: OWNER_NOTE_CRASH_UNDETERMINED,
      vendorError: null,
    });
  }

  return db.transaction(async (tx) => {
    const moved = await tx.query<{ id: string }>(
      `UPDATE proposals SET status = $2, ${flow.resultColumn} = $3::jsonb,
              applied_state = CASE WHEN $5 THEN $6::jsonb ELSE applied_state END,
              state_entered_at = now(), updated_at = now()
        WHERE id = $1 AND status = $4
        RETURNING id`,
      [
        row.id,
        flow.done,
        JSON.stringify(opts?.vendorResult ?? null),
        flow.inFlight,
        flow.recordsAppliedState,
        JSON.stringify(opts?.appliedState ?? null),
      ],
    );
    if (moved.length === 0) return false;
    await appendLedger(tx, {
      workspaceId,
      proposalId: row.id,
      kind: flow.ledgerKind,
      entry: {
        fix_identity: row.fix_identity,
        title: row.title,
        plan: flow.plan(row),
        result: opts?.vendorResult ?? null,
        recovered: true,
      },
    });
    return true;
  });
}
