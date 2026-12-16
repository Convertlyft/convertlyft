import type { PgDriver } from './driver';

/**
 * LEAVING IS EASY (pricing v2 V8; owner decisions 2026-10-16, Q14 + the #897 rulings).
 *
 *   close        the owner closes the account in Settings: its sites stop recording, and its data
 *                is kept 12 months (CLOSED_KEEP_MONTHS), then deleted. Reopen any time before then.
 *   delete now   the owner deletes everything in Settings: the sites stop recording at once, an
 *                email with a way to cancel goes out, and the account is deleted DELETE_GRACE_HOURS
 *                (72) later unless the owner cancels (reopens) first.
 *
 * Both are recorded by 0357's definer functions (one admin audit-trail row each, ids and dates only)
 * and erased by the SAME path: the admin module's one eraser (A10 runGdpr, account scope, on
 * cvl_eraser, as 0307's system actor) — handed in by scripts/account-retention.ts.
 *
 * WHEN AN ACCOUNT MAY BE ERASED is decided twice, the same way (security review F1): in SQL by
 * 0357's cvl_account_erase_due at the database clock (the only way cvl_cron sees the due list), and
 * again here by eraseDue before the eraser is called. An account the owner never closed is never
 * due, whatever its purge_after says. The date is cleared afterwards only through 0357's
 * cvl_account_purge_done, which can set it to NULL and nothing else.
 */

/** Decisions Q14: a closed account's data is kept 12 months, then deleted. Mirrored in 0357. */
export const CLOSED_KEEP_MONTHS = 12;

/** Owner ruling 2026-10-16: "Delete everything" can be cancelled for 72 hours. Mirrored in 0357. */
export const DELETE_GRACE_HOURS = 72;

export type LeaveMode = 'close' | 'delete_now';

export interface LeaveDates {
  closedAt: string | null;
  purgeAfter: string | null;
  deleteRequestedAt: string | null;
}

export interface LeaveState extends LeaveDates {
  accountId: string;
  ownerUserId: string | null;
  plan: string | null;
  billingSource: string | null;
}

const iso = (v: string | Date | null | undefined): string | null => (v == null ? null : new Date(v).toISOString());
const HOUR_MS = 3_600_000;

/** closed_at + 12 calendar months, as Postgres's interval '12 months' adds them. */
function plusMonths(at: Date, months: number): Date {
  const d = new Date(at.getTime());
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d;
}

/** When a deletion request stops being cancellable. */
export function graceEndsAt(deleteRequestedAt: string): Date {
  return new Date(new Date(deleteRequestedAt).getTime() + DELETE_GRACE_HOURS * HOUR_MS);
}

/** THE ERASE RULE — 0357's cvl_account_erase_due, in TypeScript (tests hold the two equal). */
export function eraseDue(d: LeaveDates, now: Date): boolean {
  if (d.closedAt === null || d.purgeAfter === null) return false;
  const t = now.getTime();
  if (new Date(d.purgeAfter).getTime() > t) return false;
  const graceOver = d.deleteRequestedAt !== null && graceEndsAt(d.deleteRequestedAt).getTime() <= t;
  const keptLongEnough = plusMonths(new Date(d.closedAt), CLOSED_KEEP_MONTHS).getTime() <= t;
  return graceOver || keptLongEnough;
}

/** A deletion that can still be cancelled (reopen), at `now`. */
export function deletionCancellable(d: LeaveDates, now: Date): boolean {
  return d.deleteRequestedAt !== null && graceEndsAt(d.deleteRequestedAt).getTime() > now.getTime();
}

/** The account a site belongs to, with what leaving needs to know. Null = no such site / account. */
export async function leaveState(db: PgDriver, workspaceId: string): Promise<LeaveState | null> {
  const [r] = await db.query<{
    id: string; owner: string | null; plan: string | null; source: string | null;
    closed_at: string | Date | null; purge_after: string | Date | null; delete_requested_at: string | Date | null;
  }>(
    `SELECT a.id::text, a.owner_user_id::text AS owner, a.plan, a.billing_source AS source,
            a.closed_at, a.purge_after, a.delete_requested_at
       FROM workspaces w JOIN billing_accounts a ON a.id = w.billing_account_id
      WHERE w.id = $1`,
    [workspaceId],
  );
  if (!r) return null;
  return {
    accountId: r.id, ownerUserId: r.owner, plan: r.plan, billingSource: r.source,
    closedAt: iso(r.closed_at), purgeAfter: iso(r.purge_after), deleteRequestedAt: iso(r.delete_requested_at),
  };
}

export type LeaveRefusal = 'billed_by_shopify' | 'paid_plan_live' | 'already_deleting';

/**
 * Why this account cannot be closed / deleted from Settings right now, or null.
 *   billed_by_shopify  the plan and its charge are Shopify's: leaving is removing the app there.
 *   paid_plan_live     close only: a paid plan is still on file. The owner cancels first and drops
 *                      to Free (tracking never stops), then closes. "Delete everything" ends the
 *                      Stripe subscription at the press instead (owner ruling: no refund).
 *   already_deleting   "Delete everything" was pressed already (cancel it to start again).
 */
export function leaveRefusal(s: LeaveState, mode: LeaveMode): LeaveRefusal | null {
  if (s.billingSource === 'shopify') return 'billed_by_shopify';
  if (s.deleteRequestedAt !== null) return 'already_deleting';
  if (mode === 'close' && s.plan !== null && s.plan !== 'free') return 'paid_plan_live';
  return null;
}

/** Records the owner's close / delete request (0357); returns when the data goes, ISO. */
export async function requestLeave(db: PgDriver, accountId: string, actorUserId: string, mode: LeaveMode): Promise<string> {
  const [r] = await db.query<{ purge_after: string | Date }>(
    'SELECT public.cvl_account_close($1::uuid, $2::uuid, $3) AS purge_after',
    [accountId, actorUserId, mode],
  );
  return iso(r!.purge_after)!;
}

/** Reopens a closed account, or cancels a deletion inside its 72 hours. True when it did. */
export async function reopenAccount(db: PgDriver, accountId: string, actorUserId: string): Promise<boolean> {
  const [r] = await db.query<{ ok: boolean }>('SELECT public.cvl_account_reopen($1::uuid, $2::uuid) AS ok', [accountId, actorUserId]);
  return r?.ok === true;
}

/** Whether the person has a verified authenticator (0357, GoTrue's factors): then aal2 is needed. */
export async function hasSecondFactor(db: PgDriver, userId: string): Promise<boolean> {
  const [r] = await db.query<{ has: boolean }>('SELECT public.cvl_user_has_second_factor($1::uuid) AS has', [userId]);
  return r?.has === true;
}

export interface DueAccount extends LeaveDates {
  accountId: string;
  purgeAfter: string;
  kind: 'deleted_by_owner' | 'closed_12_months';
}

/** The accounts 0357's erase rule says are due now (database clock), oldest first. */
export async function dueAccounts(db: PgDriver): Promise<DueAccount[]> {
  const rows = await db.query<{ id: string; closed_at: string | Date | null; purge_after: string | Date; delete_requested_at: string | Date | null }>(
    'SELECT id::text, closed_at, purge_after, delete_requested_at FROM public.cvl_accounts_due_for_erase()',
  );
  return rows.map((r) => ({
    accountId: r.id, closedAt: iso(r.closed_at), purgeAfter: iso(r.purge_after)!, deleteRequestedAt: iso(r.delete_requested_at),
    kind: r.delete_requested_at ? 'deleted_by_owner' : 'closed_12_months',
  }));
}

export const ERASE_REASON: Record<DueAccount['kind'], string> = {
  deleted_by_owner: `the owner deleted everything in Settings; ${DELETE_GRACE_HOURS} hours to cancel have passed (pricing v2 V8)`,
  closed_12_months: `closed account, kept ${CLOSED_KEEP_MONTHS} months (pricing v2 V8, decisions Q14)`,
};

export interface RetentionDeps {
  now?: Date;
  /** List what is due and change nothing (no erase, no marker). */
  dryRun?: boolean;
  /** The admin module's eraser (A10 runGdpr, account scope). Absent = count, erase nothing. */
  eraseAccount?: (accountId: string, reason: string) => Promise<{ ok: boolean; detail?: string }>;
  log?: (line: string) => void;
}

export interface RetentionCounts {
  due: number;
  erased: number;
  /** Due with no eraser wired: left for the next pass, said out loud. */
  erase_pending: number;
  failed: number;
  /** Handed over by SQL but refused by the TypeScript rule: never erased, said out loud. */
  refused: number;
  dry_run: boolean;
}

export async function runAccountRetention(db: PgDriver, deps: RetentionDeps = {}): Promise<RetentionCounts & { accounts: DueAccount[] }> {
  const now = deps.now ?? new Date();
  const listed = await dueAccounts(db);
  // Belt and braces: the TypeScript rule must agree, or the account is left alone.
  const due = listed.filter((a) => eraseDue(a, now));
  const counts: RetentionCounts = { due: due.length, erased: 0, erase_pending: 0, failed: 0, refused: listed.length - due.length, dry_run: deps.dryRun === true };
  for (const a of listed) if (!due.includes(a)) deps.log?.(`account-retention: ${a.accountId} listed as due but not due by eraseDue — left alone`);
  if (deps.dryRun) {
    for (const a of due) deps.log?.(`account-retention: due ${a.accountId} (${a.kind}, purge_after ${a.purgeAfter})`);
    return { ...counts, accounts: due };
  }
  for (const a of due) {
    if (!deps.eraseAccount) {
      counts.erase_pending++;
      continue;
    }
    try {
      const done = await deps.eraseAccount(a.accountId, ERASE_REASON[a.kind]);
      if (done.ok) {
        counts.erased++;
        // The account row survives the erase with ids only (gdpr-plan.ts); its date goes — to NULL,
        // through the one definer that can do only that — so it is not handed over again.
        await db.query('SELECT public.cvl_account_purge_done($1::uuid)', [a.accountId]);
      } else {
        counts.failed++;
        deps.log?.(`account-retention: erase of ${a.accountId} did not finish: ${(done.detail ?? '').slice(0, 200)}`);
      }
    } catch (error) {
      counts.failed++;
      deps.log?.(`account-retention: erase of ${a.accountId} failed: ${String(error).slice(0, 200)}`);
    }
  }
  return { ...counts, accounts: due };
}
