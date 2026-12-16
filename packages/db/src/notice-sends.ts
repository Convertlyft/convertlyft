import type { PgDriver } from './driver';

/**
 * CVL-388 S23 (owner Q15): the budget for the emails and Telegram messages that do not wait for
 * Monday. A notice is claimed here BEFORE it is sent; a refused claim means it is not sent.
 *
 *   urgent          at most 2 per site per 24 hours (email and Telegram together: one notice)
 *   ready_for_you   at most 1 per site per 24 hours
 *   back_to_normal  no cap: it only follows an urgent alert we sent
 *
 * One notice per (site, kind, subject) ever (0394's unique key). The count and the insert run under a
 * per-site, per-kind advisory lock in one transaction, so two sweeps at once cannot both pass the cap.
 */

export type NoticeKind = 'urgent' | 'back_to_normal' | 'ready_for_you';

/**
 * Orchestrator GO 2026-10-20: urgent alerts and Ready for you go out only when CVL_NOTICES_SEND=1.
 * Off, the default, each sender logs what it would send (site, kind, recipients, subject), writes no
 * claim and sends nothing, so the first real sends follow a checked dry-run list and the owner's switch.
 */
export const noticesLive = (): boolean => process.env.CVL_NOTICES_SEND === '1';

export function logWouldSend(workspaceId: string, kind: string, recipients: number, subject: string, telegram = false): void {
  console.log(`notices dry-run: site=${workspaceId} kind=${kind} recipients=${recipients}${telegram ? ' +telegram' : ''} subject=${JSON.stringify(subject)}`);
}

export const NOTICE_CAPS: Record<NoticeKind, { max: number; hours: number } | null> = {
  urgent: { max: 2, hours: 24 },
  ready_for_you: { max: 1, hours: 24 },
  back_to_normal: null,
};

/** email_log's category for each capped kind (0394). */
const EMAIL_CATEGORY: Record<NoticeKind, string> = { urgent: 'urgent_alerts', ready_for_you: 'ready_for_you', back_to_normal: 'urgent_alerts' };
/** Resend's answers that mean the email never reached anyone (platform-sinks.ts EmailStatus). */
const REFUSED = `('suppressed', 'bounced', 'failed')`;
const EMAILS_OF = `select 1 from email_log l where l.workspace_id = s.workspace_id and l.category = $4
                      and l.sent_at >= s.sent_at and l.sent_at < s.sent_at + interval '10 minutes'`;

/** 0416: the notice's Telegram message went out, so it counts against the cap whatever its emails did. */
export async function markTelegramDelivered(db: PgDriver, workspaceId: string, kind: NoticeKind, subject: string): Promise<void> {
  await db.query('update notice_sends set telegram_delivered = true where workspace_id = $1 and kind = $2 and subject = $3', [workspaceId, kind, subject]);
}

/**
 * Pane 5 PRE-PASS: a notice that reached nobody (every channel answered not delivered) gives its claim
 * back, so it does not spend the day's budget and the next sweep sends it.
 */
export async function releaseNotice(db: PgDriver, workspaceId: string, kind: NoticeKind, subject: string): Promise<void> {
  await db.query('delete from notice_sends where workspace_id = $1 and kind = $2 and subject = $3', [workspaceId, kind, subject]);
}

/**
 * True when this notice may go now (and is now recorded as sent); false when the cap or a repeat stops it.
 * `capped: false` is for an email the person asked for by hand (a brief's "Email me", 0414): the cap
 * does not hold it back, but its row still counts toward the day's cap.
 */
export async function claimNotice(db: PgDriver, workspaceId: string, kind: NoticeKind, subject: string, opts: { capped?: boolean } = {}): Promise<boolean> {
  const cap = opts.capped === false ? null : NOTICE_CAPS[kind];
  return db.transaction(async (tx) => {
    await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`notice:${workspaceId}:${kind}`]);
    if (cap) {
      // 0416: a notice nobody could receive (every email refused by Resend, Telegram not delivered) keeps
      // its row, so it is never re-sent, but does not count. Its emails are the site's emails of that kind
      // logged in the 10 minutes after the claim.
      // ponytail: matched by site, kind and time, not by id; two notices of one kind in one site within
      // 10 minutes share their verdict. Upgrade path: carry the notice id on the email_log row.
      const [row] = await tx.query<{ n: number }>(
        `select count(*)::int n from notice_sends s
          where s.workspace_id = $1 and s.kind = $2 and s.sent_at > now() - make_interval(hours => $3)
            and not (not s.telegram_delivered
                     and exists (${EMAILS_OF} and l.status in ${REFUSED})
                     and not exists (${EMAILS_OF} and l.status not in ${REFUSED}))`,
        [workspaceId, kind, cap.hours, EMAIL_CATEGORY[kind]],
      );
      if ((row?.n ?? 0) >= cap.max) return false;
    }
    const inserted = await tx.query<{ id: string }>(
      `insert into notice_sends (workspace_id, kind, subject) values ($1, $2, $3)
       on conflict (workspace_id, kind, subject) do nothing returning id`,
      [workspaceId, kind, subject],
    );
    return inserted.length === 1;
  });
}
