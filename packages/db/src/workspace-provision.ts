import { grantMonthlyCredits } from './credit-ledger';
import type { PgDriver } from './driver';
import { addMembership, listWorkspacesForUser } from './members';
import { billingPeriod } from './plans';
import { createWorkspace, type CreatedWorkspace } from './seed';
import { attachBillingAccount } from './workspace-plan';
import { reverseTrialOn, startReverseTrial } from './plan-overrides';

/**
 * Provisioning: a workspace, its keys, and the account that owns it — the step
 * open signup puts BEHIND email verification (DESIGN.md §7.3).
 *
 * WHY IT IS A FUNCTION AND NOT JUST THE TWO LINES. `POST /api/workspaces` does
 * `createWorkspace` then `addMembership(..., 'owner')` and is reached with a
 * cookie. Verification has no cookie — the whole point is that no cookie exists
 * until this has run — so it cannot go through that route, and the pair of
 * writes would otherwise be spelled out in two places. They are one operation:
 * a workspace with no auth-bound owner is exactly the condition
 * `backfill_orphan_workspace_owners` (0126) exists to clean up, and leaving one
 * behind would hand a stranger's workspace to OWNER_EMAIL on the operator's next
 * sign-in. That is why the failure path below deletes rather than shrugs.
 */

/** Same literal `POST /api/workspaces` defaults to, so a self-serve workspace
 *  and a wizard-created one are not named differently for no reason. */
export const DEFAULT_WORKSPACE_NAME = 'My workspace';

/** CVL-500 C: the default, or the default numbered ("My workspace 2") — a name nobody chose. */
export const DEFAULT_NAME_PATTERN = '^My workspace( [1-9][0-9]*)?$';

/**
 * [removed when published: a note that named a real site or a private business detail]
 * A new one with no name and no site takes the first default none of `taken` (the account's names) has.
 */
export function distinctDefaultName(taken: readonly string[]): string {
  const used = new Set(taken.map((n) => n.trim()));
  if (!used.has(DEFAULT_WORKSPACE_NAME)) return DEFAULT_WORKSPACE_NAME;
  for (let n = 2; ; n += 1) {
    const name = `${DEFAULT_WORKSPACE_NAME} ${n}`;
    if (!used.has(name)) return name;
  }
}

/**
 * EARLY ACCESS (owner decision D7, 2026-09-20): everything is free for now, so
 * a NEW customer workspace starts on `plan='free'` with replay and heatmaps on.
 *
 * It is a step of its own rather than part of `createWorkspace` because that
 * function is also every suite's fixture, and `workspace-plan.ts` keeps NULL
 * meaning "nobody has said". Here somebody has: the owner, for every workspace
 * born from now on. Both doors call it — `provisionWorkspace` below and
 * `POST /api/workspaces`.
 *
 * THE FIRST GRANT LANDS HERE rather than waiting for the daily refill, so the
 * credits line in Billing is true the first time it is read. The refill still
 * reaches this workspace the same month and adds nothing: one grant per
 * workspace per period is the ledger's unique index, not a check made here.
 */
export async function startEarlyAccess(
  db: PgDriver,
  workspaceId: string,
  now: Date = new Date(),
): Promise<void> {
  await db.exec('UPDATE workspaces SET replay_enabled = true, heatmap_enabled = true WHERE id = $1', [workspaceId]);
  // 0245: the plan is the ACCOUNT's. Free only when nobody has said — a second
  // site of a paying account must not knock the account down to Free.
  await db.exec(
    `UPDATE billing_accounts SET plan = 'free'
      WHERE id = (SELECT billing_account_id FROM workspaces WHERE id = $1) AND plan IS NULL`,
    [workspaceId],
  );
  // One grant per account per UTC month; a second site's start is a no-op here.
  await grantMonthlyCredits(db, workspaceId, billingPeriod(now, 'UTC'));
}

export interface ProvisionWorkspaceInput {
  userId: string;
  name?: string;
  siteUrl?: string | null;
  /** D21 — already normalized. null = the browser reported nothing. */
  timezone?: string | null;
}

export interface ProvisionedWorkspace extends CreatedWorkspace {
  /** False when the account already had somewhere to be and this call created
   *  nothing — in which case the two key fields are empty strings, not keys. */
  created: boolean;
}

/**
 * Provision a workspace for an account that has NOWHERE TO BE.
 *
 * "Nowhere to be" is any membership, not merely an owned one, and that
 * distinction is load-bearing: an invited teammate who claims their seat at
 * verification is a `member` of somebody else's workspace, and handing them an
 * owner workspace of their own on top would give them two places, one of which
 * nobody sent them to.
 *
 * Idempotent on the ACCOUNT rather than the request, because verification is
 * reachable more than once in practice — a resent link, a retried click, a mail
 * scanner that fetched the URL before the person did — and none of those should
 * cost somebody a second tenancy with a second tracking key to choose between.
 *
 * The secret key is only ever returned in full at CREATION: `createWorkspace`
 * stores its digest and the plaintext exists once. So the `created: false`
 * branch cannot hand one back, and the caller must not promise a key it does
 * not have. That is what the flag is for.
 */
export async function provisionWorkspace(
  db: PgDriver,
  input: ProvisionWorkspaceInput,
): Promise<ProvisionedWorkspace> {
  const existing = await listWorkspacesForUser(db, input.userId);
  // Prefer one they own when there is a choice — that is the workspace an
  // owner's own screens are about.
  const already = existing.find((workspace) => workspace.role === 'owner') ?? existing[0];
  if (already) {
    return {
      workspace_id: already.workspace_id,
      funnel_id: already.funnel_id,
      public_key: '',
      secret_key: '',
      created: false,
    };
  }

  const created = await createWorkspace(
    db,
    input.name?.trim() || DEFAULT_WORKSPACE_NAME,
    input.siteUrl ?? null,
    input.timezone ?? null,
  );
  try {
    await addMembership(db, created.workspace_id, input.userId, 'owner');
    await attachBillingAccount(db, created.workspace_id, input.userId);
    await startEarlyAccess(db, created.workspace_id);
  } catch (cause) {
    // A workspace with no auth-bound owner is worse than no workspace: it is
    // the exact row 0126 sweeps up for OWNER_EMAIL. `on delete cascade` carries
    // the funnel, stages and mappings with it, so nothing is stranded.
    await db
      .exec('DELETE FROM workspaces WHERE id = $1', [created.workspace_id])
      .catch(() => undefined);
    throw cause;
  }
  // CVL-388 S36a: a new direct account starts its 14-day Pro trial. Every door that makes an account calls this
  // function (web sign-in, email verify, an agent's "Add your site"); the Shopify install does not. Never costs the
  // sign-up: a failure is logged and the account is simply Free.
  if (reverseTrialOn()) {
    try {
      const [w] = await db.query<{ acct: string | null }>('SELECT billing_account_id::text AS acct FROM workspaces WHERE id = $1', [created.workspace_id]);
      if (w?.acct) await startReverseTrial(db, w.acct);
    } catch (error) {
      console.error('[reverse-trial] could not start:', error);
    }
  }
  return { ...created, created: true };
}
