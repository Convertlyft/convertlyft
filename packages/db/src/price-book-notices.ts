/**
 * PRICE CHANGE NOTICES (admin module A4; decision D: one email at publish and
 * one reminder, logged in email_log).
 *
 * SIGNED OFF BY THE OWNER, 2026-10-14 (Q12):
 *   - the notice period is 30 days (set once in Admin, Pricing tab; audited);
 *   - DESIGN.md §10a's transactional lane is widened to contractual
 *     price-change notices, and to nothing else: they go to the billing
 *     account's owner whatever their Convertlyft mail preference, with no
 *     unsubscribe (an account notice, not a list);
 *   - the wording is plain facts only: the old price, the new price, the date
 *     it takes effect (the first renewal after the notice period) and where to
 *     cancel or change plan. No marketing, no adjectives, no invented claims.
 *
 * WHO SENDS. The lifecycle sweep (`lifecycle-email-sweep.ts`, every five
 * minutes) calls `sendDuePriceNotices` with `priceNoticeSender`; a notice is
 * `held` until its `due_at` and the next pass after it. Every figure comes from
 * the two price book versions, never typed here; a notice whose figures cannot
 * be read, whose price does not change, or whose move is no longer pending is
 * `skipped`, never sent with a vaguer sentence.
 */
import { loadVersion, versionPriceUsd, type PriceBookStore } from './price-book';
import { PLANS, isPlanId, isPlanInterval } from './plans';
import type { TransactionalMessage, TransactionalSendResult } from './transactional-email';
import { W7_LIGHT, renderW7Email, type RenderedEmail } from './w7-email';

export const PRICE_NOTICE_SIGNED_OFF = true;

/** The lane the email log records these under (0258's pattern: ^[a-z][a-z0-9_]{0,39}$). */
export const PRICE_NOTICE_LANE = 'price_notice';

export interface PriceNoticeFacts {
  kind: 'publish' | 'reminder';
  planLabel: string;
  interval: 'month' | 'year' | null;
  oldUsd: number | null;
  newUsd: number | null;
  effectiveAt: string;
  /** The notice period the new version was published with. */
  noticeDays: number | null;
}

const day = (iso: string) => iso.slice(0, 10);
const usd = (n: number) => `$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;

const per = (interval: 'month' | 'year') => (interval === 'year' ? 'a year' : 'a month');

/**
 * The notice as signed off on 2026-10-14. Only for a notice whose two prices
 * and interval are known (`priceNoticeSender` skips the rest).
 */
export function renderPriceNoticeEmail(
  f: PriceNoticeFacts & { interval: 'month' | 'year'; oldUsd: number; newUsd: number; billingUrl: string },
): RenderedEmail {
  const when = day(f.effectiveAt);
  const subject = f.kind === 'publish'
    ? `Your Convertlyft price changes on ${when}`
    : `Reminder: your Convertlyft price changes on ${when}`;
  const period = f.noticeDays === null ? 'the notice period' : `the ${f.noticeDays}-day notice period`;
  return renderW7Email({
    subject,
    palette: W7_LIGHT,
    preheader: `${f.planLabel}: ${usd(f.oldUsd)} ${per(f.interval)} now, ${usd(f.newUsd)} ${per(f.interval)} from ${when}.`,
    blocks: [
      { kind: 'heading', text: `Your ${f.planLabel} price changes on ${when}` },
      { kind: 'fact', label: 'Current price', value: `${usd(f.oldUsd)} ${per(f.interval)}` },
      { kind: 'fact', label: 'New price', value: `${usd(f.newUsd)} ${per(f.interval)}` },
      { kind: 'fact', label: 'Takes effect', value: `${when}, your first renewal after ${period}` },
      { kind: 'note', text: 'You can cancel or change plan on the Billing page before then.' },
      { kind: 'button', label: 'Cancel or change plan', href: f.billingUrl },
    ],
    footerNote: 'You get this because you own the Convertlyft account this plan is billed to.',
    unsubscribeUrl: null,
  });
}

/** What one held notice says, read from its move and the two versions. */
export async function noticeFacts(
  db: PriceBookStore,
  noticeId: string,
): Promise<(PriceNoticeFacts & { to: string | null; accountId: string; movePending: boolean }) | null> {
  const [n] = await db.query<{
    kind: 'publish' | 'reminder'; acct: string; from_version: number; to_version: number; from_plan: string | null;
    to_plan: string | null; to_visits: number | null; to_interval: string | null; effective_at: string; email: string | null;
    move_status: string;
  }>(
    `select n.kind, n.billing_account_id::text as acct, m.from_version, m.to_version, m.from_plan, m.to_plan, m.to_visits, m.to_interval, m.status as move_status,
            to_char(m.effective_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as effective_at,
            (select a.owner_email from public.cvl_price_book_accounts() a where a.id = n.billing_account_id) as email
       from public.price_book_notices n join public.price_book_moves m on m.id = n.move_id
      where n.id = $1`, [noticeId]);
  if (!n) return null;
  const [from, to] = await Promise.all([loadVersion(db, Number(n.from_version)), loadVersion(db, Number(n.to_version))]);
  const interval = isPlanInterval(n.to_interval) ? n.to_interval : null;
  const visits = n.to_visits === null ? null : Number(n.to_visits);
  return {
    kind: n.kind, accountId: n.acct, to: n.email, effectiveAt: n.effective_at, interval, movePending: n.move_status === 'pending',
    noticeDays: to?.noticeDays ?? null,
    planLabel: isPlanId(n.to_plan) ? PLANS[n.to_plan].label : 'your plan',
    oldUsd: from && n.from_plan && interval ? versionPriceUsd(from, n.from_plan, interval, n.from_plan === 'scale' ? visits : null) : null,
    newUsd: to && n.to_plan && interval ? versionPriceUsd(to, n.to_plan, interval, visits) : null,
  };
}

export type NoticeSend = (n: { noticeId: string; accountId: string; kind: 'publish' | 'reminder' }) =>
  Promise<{ ok: boolean; resendId?: string | null; error?: string; skipped?: string }>;

/**
 * The real sender: reads the notice's facts, renders the signed-off wording and
 * sends it on the transactional lane (§10a, widened 2026-10-14) to the billing
 * account's owner. The Billing link opens the account's oldest workspace.
 */
export function priceNoticeSender(
  db: PriceBookStore,
  { origin, sendTransactional }: { origin: string; sendTransactional: (m: TransactionalMessage) => Promise<TransactionalSendResult> },
): NoticeSend {
  const base = origin.replace(/\/$/, '');
  return async ({ noticeId }) => {
    const f = await noticeFacts(db, noticeId);
    if (!f) return { ok: false, skipped: 'notice not found' };
    if (!f.movePending) return { ok: false, skipped: 'the move is no longer pending' };
    if (f.to === null) return { ok: false, skipped: 'the account has no owner address' };
    if (f.interval === null || f.oldUsd === null || f.newUsd === null) return { ok: false, skipped: 'the old or new price could not be read' };
    if (f.oldUsd === f.newUsd) return { ok: false, skipped: 'the price does not change for this account' };
    const [ws] = await db.query<{ id: string }>(
      'select id::text from public.workspaces where billing_account_id = $1 order by created_at, id limit 1', [f.accountId]);
    const billingUrl = `${base}/app/#/billing${ws ? `?ws=${encodeURIComponent(ws.id)}` : ''}`;
    const mail = renderPriceNoticeEmail({ ...f, interval: f.interval, oldUsd: f.oldUsd, newUsd: f.newUsd, billingUrl });
    const r = await sendTransactional({
      to: f.to, subject: mail.subject, text: mail.text, html: mail.html,
      idempotencyKey: `price_notice:${noticeId}`,
      log: { lane: PRICE_NOTICE_LANE, workspaceId: ws?.id ?? null },
    });
    return r.ok ? { ok: true, resendId: r.id } : { ok: false, error: r.error };
  };
}

/**
 * Send the due notices. With `signedOff: false` this sends nothing and says how
 * many are held; `send` is never called.
 */
export async function sendDuePriceNotices(
  db: PriceBookStore,
  { now, send, signedOff = PRICE_NOTICE_SIGNED_OFF }: { now: Date; send: NoticeSend; signedOff?: boolean },
): Promise<{ sent: number; failed: number; skipped: number; held: number }> {
  const due = await db.query<{ id: string; acct: string; kind: 'publish' | 'reminder' }>(
    `select id::text, billing_account_id::text as acct, kind from public.price_book_notices
      where status = 'held' and due_at <= $1 order by due_at`, [now.toISOString()]);
  if (!signedOff) return { sent: 0, failed: 0, skipped: 0, held: due.length };
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const n of due) {
    const r = await send({ noticeId: n.id, accountId: n.acct, kind: n.kind });
    if (!r.ok && r.skipped) {
      await db.exec(`update public.price_book_notices set status = 'skipped', detail = $2 where id = $1`, [n.id, r.skipped.slice(0, 500)]);
      skipped += 1;
      continue;
    }
    await db.exec(`update public.price_book_notices set status = $2, sent_at = $3, email_log_resend_id = $4, detail = $5 where id = $1`,
      [n.id, r.ok ? 'sent' : 'failed', now.toISOString(), r.resendId ?? null, r.ok ? null : (r.error ?? 'send failed').slice(0, 500)]);
    if (r.ok) sent += 1;
    else failed += 1;
  }
  return { sent, failed, skipped, held: 0 };
}
