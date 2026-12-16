import type { PgDriver } from './driver';
import { readEmailPrefs, setEmailPrefs } from './email-prefs';

/**
 * CVL-76 / T1 — who the digest email goes to, and what happened when we tried.
 *
 * The rendering and the provider call live in the web app (lib/digest-email,
 * lib/email-provider); this module is only the two tables migration 0029 adds
 * and the queries over them.
 *
 * CVL-388 S22: who gets which email is email_prefs (0391, packages/db/src/email-prefs.ts),
 * one switch per kind; `digest_email_prefs` is only kept in step until it is dropped.
 */

export type DigestEdition = 'daily' | 'weekly';

export interface DigestEmailRecipient {
  user_id: string;
  email: string;
}

/**
 * The workspace's members who should receive the briefing.
 *
 * AUTH-BOUND MEMBERS ONLY. `workspace_members` still carries legacy 0007-era
 * email-only rows which grant no access to anything (see members.ts) — mailing
 * them a workspace's numbers would hand data to someone the product refuses to
 * let in through the front door.
 *
 * Scoped by workspace_id, and the address is read from the joined account
 * rather than from anything the caller passed: there is no parameter here that
 * could point the query at another tenant's people.
 *
 * CVL-223. Reads through `digest_recipient_emails` (0055), a SECURITY
 * DEFINER function, rather than joining `auth.users` directly — the cron
 * calls this with `cvl_cron`, which deliberately has no USAGE on schema
 * `auth`, and a direct join threw `permission denied for schema auth` on
 * every workspace before this existed.
 */
export async function digestRecipients(
  db: PgDriver,
  workspaceId: string,
): Promise<DigestEmailRecipient[]> {
  return db.query<DigestEmailRecipient>(
    `SELECT user_id, email FROM digest_recipient_emails($1)`,
    [workspaceId],
  );
}

/**
 * True when this member still gets the daily email or the Monday report. CVL-388 S22: the switch
 * per kind lives in email_prefs (0391); this all-or-nothing reading is kept for the routes that
 * still speak it.
 */
export async function isSubscribedToDigestEmail(
  db: PgDriver,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const prefs = await readEmailPrefs(db, workspaceId, userId);
  return prefs.weekly_report || prefs.daily_brief;
}

/**
 * The old all-or-nothing switch, in S22's terms: the daily email and the Monday report together.
 * Writes email_prefs (and, through setEmailPrefs, the old flag), so the senders see it.
 * Idempotent: clicking an old link twice leaves the member unsubscribed.
 */
export async function setDigestEmailSubscription(
  db: PgDriver,
  workspaceId: string,
  userId: string,
  subscribed: boolean,
  _at: string,
): Promise<void> {
  await setEmailPrefs(db, workspaceId, userId, { weekly_report: subscribed, daily_brief: subscribed });
}

/**
 * CVL-303 round 2 — count a refused unsubscribe click where SQL can read it.
 *
 * The route already warns `unsubscribe_token_invalid` on every 400. Measured
 * 2026-08-19, this project carries `[]` Vercel log drains and its runtime-logs
 * API answers 404, so that line reaches an ephemeral dashboard view and
 * nothing an operator can query. A link that cannot work and a link nobody
 * clicked stayed the same observation, and they need different people: the
 * first is our two hosts disagreeing about `CONVERTLYFT_SESSION_SECRET`, the
 * second is nothing at all.
 *
 * ONE ROW PER (day, reason, method), INCREMENTED — never a row per request.
 * `/api/digest/unsubscribe` is unauthenticated by necessity, because an email
 * client cannot send a cookie, so an insert-per-call would be an unbounded
 * write reachable with no credential. Four rows a day is the ceiling whatever
 * arrives, and the question the ticket asks — were links dead today, and how
 * many clicks hit one — is answered by `select * from unsubscribe_refusals`.
 *
 * `at` is passed rather than read from the clock so the day a refusal lands on
 * is the caller's to decide and a test can pin it.
 */
export async function recordUnsubscribeRefusal(
  db: PgDriver,
  reason: 'no_token' | 'invalid',
  method: 'GET' | 'POST',
  at: string,
): Promise<void> {
  await db.exec(
    `INSERT INTO unsubscribe_refusals (day, reason, method, count, last_at)
     VALUES (($1::timestamptz)::date, $2, $3, 1, $1::timestamptz)
     ON CONFLICT (day, reason, method) DO UPDATE
       SET count = unsubscribe_refusals.count + 1,
           last_at = EXCLUDED.last_at`,
    [at, reason, method],
  );
}

/**
 * What happened to one workspace's mail for one period.
 *
 * CVL-296 — the two `skipped_*` values are neither sends nor failures. They are
 * the record that a briefing was computed and correctly went to nobody, and
 * WHICH of the two absences it was, because they need different people: a
 * workspace with no `workspace_members` row is an onboarding gap that is ours,
 * and a workspace whose members have all unsubscribed is the customer's own
 * choice and the product behaving. Before this both incremented one in-memory
 * counter that died with the process, so a run reporting `sent: 5, failed: 0`
 * [removed when published: a note that named a real site or a private business detail]
 */
export type DeliveryStatus =
  | 'sent'
  | 'failed'
  | 'skipped_no_members'
  | 'skipped_no_recipients'
  | 'skipped_unmailable'
  /** 0406, owner 2026-10-20: nothing new that day (or no data that week), so no email. */
  | 'skipped_nothing_new';

/**
 * Reserved top-level domains that cannot hold an MX record by specification
 * rather than by configuration: `.test`, `.example`, `.invalid` and
 * `.localhost` (RFC 2606) and `.internal` (RFC 8375). None of them is delegated
 * in the public DNS, so no address under one can ever receive mail.
 *
 * CVL-297. `demo-seed@convertlyft.internal` was mailed every morning and logged
 * as `sent`, because `status = 'sent'` means the PROVIDER ACCEPTED THE REQUEST
 * and nothing more. The cost is not the wasted call: a recurring hard bounce
 * from a low-volume sender degrades deliverability for the addresses that do
 * matter.
 *
 * MATCHED ON THE RESERVED LABEL, NOT ON `convertlyft.internal`. A hardcoded
 * domain would be the same class of guess this codebase refuses elsewhere, and
 * it would miss the next fixture address someone invents. `internal.example.com`
 * is a normal domain and stays mailable — the label has to be the LAST one.
 */
const UNMAILABLE_TLDS = new Set(['test', 'example', 'invalid', 'localhost', 'internal']);

/**
 * CVA-10: a Shopify shop's internal identity (shopify-install.ts shopIdentityEmail) owns a site but is
 * no mailbox; the digest bounced on it (10-16, 10-18). Named here once, so every sender that asks this
 * function (digest and Monday report, urgent alert, Ready for you, lifecycle, Mautic) skips it.
 */
export const SHOP_IDENTITY_DOMAIN = 'shops.convertlyft.example';

/** True when this address is in a domain that cannot exist in the public DNS, or is a shop's identity. */
export function isUnmailableAddress(email: string): boolean {
  const domain = email.trim().toLowerCase().split('@').pop() ?? '';
  if (domain === '') return false;
  return domain === SHOP_IDENTITY_DOMAIN || UNMAILABLE_TLDS.has(domain.split('.').pop() ?? '');
}

/**
 * The `recipient` of a skip row. There is no address — that IS the fact being
 * recorded — and the column is `not null` and part of the primary key, so the
 * empty string gives exactly one skip row per workspace per edition per period.
 * It can never collide with a real address: `digest_recipient_emails` (0055)
 * filters `u.email <> ''`.
 */
export const NO_RECIPIENT = '';

/**
 * How many members this workspace has AT ALL, subscribed or not.
 *
 * CVL-296 — `digestRecipients` returns nothing for two different reasons and
 * this is what tells them apart. It counts membership rather than recipients on
 * purpose: "nobody can sign in to this workspace" is the state that needs us,
 * and it is true whatever the digest preferences say.
 */
export async function digestMemberCount(db: PgDriver, workspaceId: string): Promise<number> {
  const rows = await db.query<{ members: number }>(
    `SELECT count(*)::int AS members FROM workspace_members
      WHERE workspace_id = $1 AND user_id IS NOT NULL`,
    [workspaceId],
  );
  return Number(rows[0]?.members ?? 0);
}

export interface DeliveryAttempt {
  workspaceId: string;
  edition: DigestEdition;
  /** The last UTC day the edition covers — the daily digest's own day, or the
   *  last day of the week the rollup reports on. */
  periodEnd: string;
  /** `NO_RECIPIENT` on a skip row — there is nobody to name. */
  recipient: string;
  status: DeliveryStatus;
  error: string | null;
  attemptedAt: string;
}

/**
 * Has this exact edition already reached this address?
 *
 * A retry after a failed night must resend to the people who did not get it
 * and leave alone the people who did — so only a 'sent' row suppresses a send.
 */
export async function alreadyDelivered(
  db: PgDriver,
  workspaceId: string,
  edition: DigestEdition,
  periodEnd: string,
  recipient: string,
): Promise<boolean> {
  const rows = await db.query<{ status: string }>(
    `SELECT status FROM digest_email_log
     WHERE workspace_id = $1 AND edition = $2 AND period_end = $3::date AND recipient = $4`,
    [workspaceId, edition, periodEnd, recipient],
  );
  return rows[0]?.status === 'sent';
}

/** Record the outcome. The latest attempt replaces the previous one, so a
 *  retry that succeeds clears the failure rather than stacking behind it. */
export async function logDelivery(db: PgDriver, attempt: DeliveryAttempt): Promise<void> {
  await db.exec(
    `INSERT INTO digest_email_log
       (workspace_id, edition, period_end, recipient, status, error, attempted_at)
     VALUES ($1, $2, $3::date, $4, $5, $6, $7::timestamptz)
     ON CONFLICT (workspace_id, edition, period_end, recipient) DO UPDATE SET
       status = EXCLUDED.status,
       error = EXCLUDED.error,
       attempted_at = EXCLUDED.attempted_at`,
    [
      attempt.workspaceId,
      attempt.edition,
      attempt.periodEnd,
      attempt.recipient,
      attempt.status,
      attempt.error,
      attempt.attemptedAt,
    ],
  );
}

export interface DeliveryLogRow {
  edition: DigestEdition;
  period_end: string;
  recipient: string;
  status: DeliveryStatus;
  error: string | null;
}

/** Every delivery attempt for one workspace, newest period first. */
export async function deliveryLog(
  db: PgDriver,
  workspaceId: string,
): Promise<DeliveryLogRow[]> {
  return db.query<DeliveryLogRow>(
    `SELECT edition, to_char(period_end, 'YYYY-MM-DD') AS period_end, recipient, status, error
     FROM digest_email_log
     WHERE workspace_id = $1
     ORDER BY period_end DESC, edition ASC, recipient ASC`,
    [workspaceId],
  );
}
