/**
 * CVL-519 S7c — the site review emails (design-v3 §3, G4, G13), sent from the lifecycle-email sweep every five minutes:
 *   - a MONTHLY review that is ready → every member with "Site reviews" on (on by default, G13);
 *   - a review a member asked for (your dates) that is ready, or that could not be made → that member only (G4);
 *   - a WEEKLY review → no email of its own: it is a block in the Monday report (G9, monday-blocks).
 * Each is sent once: the row is claimed by stamping `emailed_at` before the send, and the stamp is cleared again if
 * nobody could be reached, so the next sweep tries again. Every email links to the Site reviews page (the member is
 * checked there), never to the file. Off unless the runtime flag `site_reviews_email` is on, or the site's own
 * [removed when published: a note that named a real site or a private business detail]
 * 20 hours ago is never emailed, so switching it on does not send a backlog, and every retry stays inside the
 * provider's 24-hour key window (a retry after it lapsed, with a payload that changed, could be a second copy).
 */
import type { PgDriver } from './driver';
import { unsubscribeUrl } from './digest-unsubscribe';
import { isUnmailableAddress } from './digest-email-store';
import { emailRecipients } from './email-prefs';
import { REVIEWS } from './owner-words';
import { isFlagOn } from './runtime-flags';
import { siteLabel } from './site-label';
import { renderW7Email, W7_LIGHT, type RenderedEmail } from './w7-email';

export const REVIEW_EMAIL_FLAG = 'site_reviews_email';
/** Q83 (owner, 2 Nov): one site first. On for every site, or for this one by its own flag (the replay_signed_ws_* pattern).
 *  Every send asks it: the monthly and asked-for emails here, and the Monday report's review block and its wait. */
export async function reviewEmailOn(db: PgDriver, ws: string): Promise<boolean> {
  return (await isFlagOn(db, REVIEW_EMAIL_FLAG)) || isFlagOn(db, `${REVIEW_EMAIL_FLAG}_ws_${ws.replaceAll('-', '')}`);
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const fill = (t: string, v: Record<string, string>): string => t.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? `{${k}}`);

export interface ReviewEmailDeps {
  origin: string;
  sendEmail(message: {
    to: string;
    subject: string;
    text: string;
    html: string;
    unsubscribeUrl: string;
    idempotencyKey?: string;
    log?: { lane?: string; workspaceId?: string | null; userId?: string | null; category?: string | null };
  }): Promise<{ ok: boolean }>;
}

interface Due {
  id: string;
  workspace_id: string;
  kind: 'monthly' | 'custom';
  status: 'ready' | 'failed';
  from: string;
  to: string;
  created_by: string | null;
  reason: string | null;
  site: string;
  site_url: string | null;
}

const DUE_SQL = `
  select r.id, r.workspace_id, r.kind, r.status, r.period_from::text as "from", r.period_to::text as "to", r.created_by::text as created_by,
         r.reason, w.name as site, w.site_url
    from site_reviews r join workspaces w on w.id = r.workspace_id
   where r.emailed_at is null
     and not w.site_reviews_off -- our test and internal sites (0503)
     and r.finished_at > now() - interval '20 hours'
     and ((r.kind = 'monthly' and r.status = 'ready') or (r.kind = 'custom' and r.status in ('ready', 'failed')))
   order by r.finished_at`;

/** The email for one review, in the one template every Convertlyft email uses. */
export function reviewEmail(d: Due, href: string, unsub: string): RenderedEmail {
  const site = siteLabel({ name: d.site, site_url: d.site_url });
  const month = MONTHS[Number(d.from.slice(5, 7)) - 1]!;
  const W = REVIEWS.email;
  const [subject, heading, lead, note] = d.kind === 'monthly'
    ? [fill(W.monthlySubject, { month }), fill(W.monthlyHeading, { month }), fill(W.monthlyLead, { month }), W.noteMonthly]
    : d.status === 'failed'
      ? [fill(W.failedSubject, { from: d.from, to: d.to }), W.failedHeading, fill(W.failedLead, { reason: d.reason ?? REVIEWS.reasons.ourSide }), W.noteAsked]
      : [fill(W.customSubject, { from: d.from, to: d.to }), W.customHeading, fill(W.customLead, { from: d.from, to: d.to }), W.noteAsked];
  return renderW7Email({
    subject,
    site,
    palette: W7_LIGHT,
    blocks: [
      { kind: 'heading', text: heading },
      { kind: 'lead', text: lead },
      { kind: 'button', label: W.button, href },
      { kind: 'note', text: note },
    ],
    footerNote: fill(W.footer, { site }),
    unsubscribeUrl: unsub,
  });
}

export async function sendReviewEmails(db: PgDriver, deps: ReviewEmailDeps): Promise<{ sent: number; off: boolean }> {
  const every = await isFlagOn(db, REVIEW_EMAIL_FLAG);
  const origin = deps.origin.replace(/\/$/, '');
  let sent = 0;
  let on = every;
  for (const d of await db.query<Due>(DUE_SQL)) {
    // Q83: with the switch for every site off, only a site whose own switch is on; another's review stays unclaimed.
    if (!every && !(await reviewEmailOn(db, d.workspace_id))) continue;
    on = true;
    const everyone = (await emailRecipients(db, d.workspace_id, 'site_reviews')).filter((p) => !isUnmailableAddress(p.email));
    const people = d.kind === 'monthly' ? everyone : everyone.filter((p) => p.user_id === d.created_by);
    // Nobody to tell (everyone switched it off, or the asker did): claimed so it is never looked at again.
    const claimed = await db.query('update site_reviews set emailed_at = now() where id = $1 and emailed_at is null returning id', [d.id]);
    if (claimed.length === 0 || people.length === 0) continue;
    const href = `${origin}/app#/reviews?ws=${d.workspace_id}`;
    let delivered = 0;
    for (const p of people) {
      const unsub = unsubscribeUrl(origin, d.workspace_id, p.user_id, 'site_reviews');
      const r = await deps.sendEmail({
        to: p.email,
        ...reviewEmail(d, href, unsub),
        unsubscribeUrl: unsub,
        // One key per review and person: a send the provider took but answered badly (a timeout, ok:false) is
        // retried by the next sweep with the same key, and the provider does not send it twice. Resend keeps a
        // key 24 hours; the sweep runs every five minutes, so the retry lands well inside that window.
        idempotencyKey: `site-review/${d.id}/${p.user_id}`,
        log: { lane: 'reviews', workspaceId: d.workspace_id, userId: p.user_id, category: 'site_reviews' },
      }).catch((e: unknown) => {
        // A send that throws is a send that did not deliver: the claim must still go back below, or it never sends.
        console.error(`review-emails: ${d.id}: send threw: ${e instanceof Error ? e.message : String(e)}`);
        return { ok: false };
      });
      if (r.ok) delivered += 1;
    }
    if (delivered === 0) {
      // Reached nobody: the claim goes back and the next sweep tries again.
      await db.exec('update site_reviews set emailed_at = null where id = $1', [d.id]);
      continue;
    }
    if (delivered < people.length) console.error(`review-emails: ${d.id}: ${people.length - delivered} of ${people.length} not delivered`);
    sent += 1;
  }
  return { sent, off: !on };
}
