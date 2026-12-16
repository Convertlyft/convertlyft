import {
  CHANGE_MARKER_NOTE_MAX,
  applyProposal,
  approveProposal,
  createChangeMarker,
  deleteChangeMarkerByProposal,
  enqueueProposal,
  getChangeMarkerByProposal,
  hasControlChars,
  revertProposal,
  type ApplyOutcome,
  type ChangeMarkerRow,
  type PgDriver,
  type ProposalAdapter,
  type ProposalRow,
} from '@convertlyft/db';

/**
 * CVL-191 / S19 — the first write an agent may make, and the only machine it
 * is allowed to make it through.
 *
 * THE WHOLE POINT OF THIS FILE IS WHAT IT DOES NOT CONTAIN. There is no
 * approve, no apply, no revert, no idempotency bookkeeping and no crash
 * protocol here — all of that is `packages/db/src/proposals.ts` (CVL-109 /
 * CVL-119), which already claims the row under a lock, state-checks it,
 * re-reads for staleness, performs at most ONE mutation per proposal and
 * appends the fix ledger in the same transaction as the status flip. The
 * ticket's fifth criterion is that a second such machine is a review failure,
 * so this file is an ADAPTER and a plan encoder and nothing else.
 *
 * WHAT THE "VENDOR" IS. Everywhere else a `ProposalAdapter` reaches Google;
 * here the thing being changed is our own `change_markers` table. That is not
 * a shortcut — it is the honest read of the ticket: *"an agent that ships a
 * deploy marks it, then reads the impact."* The entity is the ONE marker
 * `0064`'s partial unique index allows per (workspace, proposal), which is why
 * `readState` can find it with nothing but the proposal row and why the undo
 * has something exact to remove.
 *
 * WHO APPROVED IT. The queue's `approved` state exists because a human said
 * yes. Here the human said yes when they minted a credential carrying
 * `changes:write` — that scope IS the grant, and the tool records it by
 * calling `approveProposal` rather than by inventing a second notion of
 * authorisation. A credential without the scope never reaches this file:
 * `transport.ts` refuses it at the catalogue boundary, naming the scope.
 */

/** The `detail` an apply carries, and the `revert_plan` its undo carries. */
export type ChangeMarkerPlan =
  | { op: 'create'; marked_at: string; note: string | null }
  | { op: 'delete' };

/** `fix_identity` for a marker write. The prefix is load-bearing: migration
 *  `0080`'s partial unique index is scoped to it, which is what makes two
 *  concurrent applies under one key collide instead of both inserting. */
export const CHANGE_MARKER_IDENTITY_PREFIX = 'change_marker:';

export function changeMarkerIdentity(idempotencyKey: string): string {
  return `${CHANGE_MARKER_IDENTITY_PREFIX}${idempotencyKey}`;
}

/** Long enough to be a real key, short enough that `fix_identity` stays a
 *  label. The queue's identity column is unbounded text; a caller-supplied
 *  value is not allowed to be. */
export const MAX_IDEMPOTENCY_KEY = 120;

export type PlanRefusal = { ok: false; reason: string };
export type PlanAccepted = { ok: true; plan: Extract<ChangeMarkerPlan, { op: 'create' }> };

/**
 * Validate the caller's arguments into the plan the queue will store.
 *
 * Reuses the note rules the button path already enforces
 * (`CHANGE_MARKER_NOTE_MAX`, `hasControlChars`) rather than restating them:
 * one marker written two ways with two different limits is how a NUL got into
 * an INSERT once already (CVL-25 / M4).
 *
 * `marked_at` is the agent's own claim about WHEN it shipped, so it is checked
 * rather than trusted — an unparseable stamp becomes a refusal here instead of
 * a `null` timestamp three layers down, and a future stamp is refused because
 * a change that has not happened is not a change and the verdict engine reads
 * these dates as fact.
 */
export function planChangeMarker(
  args: Record<string, unknown>,
  now: Date = new Date(),
): PlanRefusal | PlanAccepted {
  const rawNote = args.note;
  if (rawNote !== undefined && rawNote !== null && typeof rawNote !== 'string') {
    return { ok: false, reason: 'note must be text' };
  }
  const note = typeof rawNote === 'string' ? rawNote.trim() : '';
  if (note.length > CHANGE_MARKER_NOTE_MAX) {
    return { ok: false, reason: `note must be ${CHANGE_MARKER_NOTE_MAX} characters or fewer` };
  }
  if (hasControlChars(note)) return { ok: false, reason: 'note must not contain control characters' };

  const rawAt = args.marked_at;
  if (rawAt !== undefined && rawAt !== null && typeof rawAt !== 'string') {
    return { ok: false, reason: 'marked_at must be an ISO 8601 timestamp' };
  }
  let markedAt = now;
  if (typeof rawAt === 'string' && rawAt.trim() !== '') {
    const parsed = new Date(rawAt);
    if (Number.isNaN(parsed.getTime())) {
      return { ok: false, reason: `marked_at is not a timestamp we can read: ${rawAt}` };
    }
    // A minute of slack for a caller whose clock runs fast. Beyond that it is
    // a claim about the future, which we do not record as a change.
    if (parsed.getTime() > now.getTime() + 60_000) {
      return { ok: false, reason: 'marked_at is in the future — mark a change after you ship it' };
    }
    markedAt = parsed;
  }

  return {
    ok: true,
    plan: { op: 'create', marked_at: markedAt.toISOString(), note: note.length > 0 ? note : null },
  };
}

export function readIdempotencyKey(args: Record<string, unknown>): PlanRefusal | { ok: true; key: string } {
  const raw = args.idempotency_key;
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, reason: 'idempotency_key is required — reuse it to retry safely' };
  }
  const key = raw.trim();
  if (key.length > MAX_IDEMPOTENCY_KEY) {
    return { ok: false, reason: `idempotency_key must be ${MAX_IDEMPOTENCY_KEY} characters or fewer` };
  }
  if (hasControlChars(key)) return { ok: false, reason: 'idempotency_key must not contain control characters' };
  return { ok: true, key };
}

function readPlan(value: unknown): ChangeMarkerPlan | null {
  if (!value || typeof value !== 'object') return null;
  const plan = value as Record<string, unknown>;
  if (plan.op === 'delete') return { op: 'delete' };
  if (plan.op !== 'create') return null;
  if (typeof plan.marked_at !== 'string') return null;
  if (plan.note !== null && typeof plan.note !== 'string') return null;
  return { op: 'create', marked_at: plan.marked_at, note: plan.note };
}

/**
 * The adapter the queue drives.
 *
 * `readState` answers the same question on both flows — "what marker does this
 * proposal have?" — which is what lets `runFlow`'s staleness check work
 * unmodified: an apply expects `null` (baseline), an undo expects the row the
 * apply recorded as `applied_state`. If an owner deleted the marker in
 * between, the undo reads `null`, sees drift and refuses rather than
 * pretending it undid something.
 *
 * `mutate` ignores its `idempotencyKey` argument, and that is a statement
 * rather than an omission: at a real vendor the key is the only thing standing
 * between a retry and a second charge, but this vendor is a table with a
 * unique index on (workspace_id, proposal_id), so ONE proposal can only ever
 * own one marker no matter how many times this runs. The guarantee is in the
 * schema, where it cannot be forgotten.
 */
export function changeMarkerAdapter(db: PgDriver, workspaceId: string): ProposalAdapter {
  return {
    async readState(proposal: ProposalRow): Promise<unknown> {
      return getChangeMarkerByProposal(db, workspaceId, proposal.id);
    },

    async mutate(proposal: ProposalRow, rawPlan: unknown): Promise<unknown> {
      const plan = readPlan(rawPlan);
      if (!plan) throw new Error('proposal plan does not declare a change-marker op');

      if (plan.op === 'delete') {
        const removed = await deleteChangeMarkerByProposal(db, workspaceId, proposal.id);
        // Throwing is how the queue learns the write did not confirm. Zero
        // rows means the marker was already gone, which the staleness check
        // just told us was not true — so something else moved underneath and
        // we say so rather than reporting a successful undo of nothing.
        if (removed === 0) throw new Error('the marker was gone before we could remove it');
        return { removed };
      }

      return createChangeMarker(db, workspaceId, {
        markedAt: plan.marked_at,
        note: plan.note,
        source: 'button',
        proposalId: proposal.id,
      });
    },
  };
}

export interface ChangeWriteResult {
  proposal_id: string;
  status: string;
  /** True when this call performed no write because the key had already been
   *  applied. Straight from `ApplyOutcome.replayed` — the queue's own answer,
   *  not a count this file took. */
  replayed: boolean;
  marker: ChangeMarkerRow | null;
  revert_plan: ChangeMarkerPlan;
}

/** Plain-language refusals for the queue's outcome codes. The agent reading
 *  these is the one that has to decide what to do next, so each says what
 *  happened and what it may try. */
export const APPLY_REFUSALS: Record<string, string> = {
  not_found: 'no such change to apply',
  illegal_state:
    'this idempotency key has already been used and its change is no longer in a state that can be applied — undone changes are not re-applied under the same key. Use a new key.',
  in_flight: 'this change is being applied right now — retry with the same idempotency_key in a moment',
  stale: 'something changed underneath this since it was proposed, so nothing was written',
  unreadable: 'we could not read the current state, so we changed nothing',
  vendor_failed: 'the write did not confirm, so this is not recorded as applied',
};

export const UNDO_REFUSALS: Record<string, string> = {
  not_found: 'no such applied change to undo',
  illegal_state: 'this change is not in a state that can be undone — only an applied change can be',
  in_flight: 'this change is being undone right now — retry in a moment',
  stale: 'the marker changed since it was written, so nothing was removed',
  unreadable: 'we could not read the current state, so we changed nothing',
  vendor_failed: 'the undo did not confirm, so this is still recorded as applied',
};

export function refusalFor(outcome: Extract<ApplyOutcome, { ok: false }>, table: Record<string, string>): string {
  return table[outcome.reason] ?? `this change could not be completed: ${outcome.reason}`;
}

/**
 * Find the proposal a key already owns, if any. The lookup is the fast path
 * that turns a retry into a replay; migration `0080`'s partial unique index is
 * what makes the SLOW path — two callers arriving together — safe, by making
 * the second `enqueueProposal` raise instead of inserting a twin.
 */
export async function findChangeProposal(
  db: PgDriver,
  workspaceId: string,
  fixIdentity: string,
): Promise<ProposalRow | null> {
  const rows = await db.query<ProposalRow>(
    `SELECT id, workspace_id, run_id, fix_identity, status, title, detail, baseline,
            revert_plan, apply_result, applied_state, revert_result, idempotency_key,
            owner_note, vendor_error, superseded_by,
            state_entered_at::text AS state_entered_at, created_at::text AS created_at
       FROM proposals WHERE workspace_id = $1 AND fix_identity = $2`,
    [workspaceId, fixIdentity],
  );
  return rows[0] ?? null;
}

/** The undo an apply hands back, computed at propose time so it never has to
 *  be guessed later. It is the same object stored on the row's `revert_plan`. */
export const CHANGE_MARKER_REVERT: ChangeMarkerPlan = { op: 'delete' };

/**
 * Enqueue → approve → apply, in that order, on the existing queue.
 *
 * Every retry re-enters `applyProposal`, including the one that will answer
 * `replayed`. That is deliberate: reporting "already done" from a lookup here
 * would be this file deciding idempotency, and the whole design is that the
 * queue decides it. `runFlow` sees `status === 'applied'`, returns the stored
 * vendor result and performs no second write.
 */
export async function applyChangeMarker(
  db: PgDriver,
  workspaceId: string,
  key: string,
  plan: Extract<ChangeMarkerPlan, { op: 'create' }>,
  title: string,
): Promise<{ proposalId: string; outcome: ApplyOutcome }> {
  const fixIdentity = changeMarkerIdentity(key);

  let existing = await findChangeProposal(db, workspaceId, fixIdentity);
  if (!existing) {
    try {
      await enqueueProposal(db, {
        workspaceId,
        fixIdentity,
        title,
        detail: plan,
        // No marker exists yet, and `readState` returns null for a proposal
        // that has none — so the apply's staleness check passes exactly when
        // nothing has been written under this proposal, and fails when
        // something has.
        baseline: null,
        revertPlan: CHANGE_MARKER_REVERT,
        idempotencyKey: key,
      });
    } catch {
      // `0080` fired: another caller enqueued this key between our read and
      // our write. Their row is the one that counts.
    }
    existing = await findChangeProposal(db, workspaceId, fixIdentity);
    if (!existing) throw new Error('could not queue this change');
  }

  if (existing.status === 'queued_for_approval') {
    await approveProposal(db, workspaceId, existing.id);
  }

  const outcome = await applyProposal(db, workspaceId, existing.id, changeMarkerAdapter(db, workspaceId));
  return { proposalId: existing.id, outcome };
}

export async function undoChangeMarker(
  db: PgDriver,
  workspaceId: string,
  proposalId: string,
): Promise<ApplyOutcome> {
  return revertProposal(db, workspaceId, proposalId, changeMarkerAdapter(db, workspaceId));
}
