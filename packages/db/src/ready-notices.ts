import type { PgDriver } from './driver';
import { unsubscribeUrl } from './digest-unsubscribe';
import { isUnmailableAddress } from './digest-email-store';
import { emailRecipients } from './email-prefs';
import { claimNotice, logWouldSend, noticesLive, releaseNotice } from './notice-sends';
import { renderW7Email, W7_LIGHT, type RenderedEmail } from './w7-email';
import { siteLabel, withSite } from './site-label';

/**
 * CVL-388 S23 (owner Q15b): Ready for you. Something the person asked for is ready, or a fix they made
 * is confirmed. At most one per site per day (notice-sends.ts), to the people with Ready for you on;
 * the oldest waiting thing goes first and the rest wait for tomorrow.
 *
 *   brief          a content brief the person asked for, still unread in the bell 30 minutes later
 *                  (they may see it in the app first; a read one is not emailed)
 *   fix            a to-do the owner marked fixed that the next check confirmed, in the last 24 hours
 *   asked          a brief the person ticked "Email me when it's done" for (0414): sent as soon as its bell
 *                  item exists, to that person, and the day's cap does not hold it back (it still counts)
 *   away           the person has not been active for 14 days (last sign-in or session refresh) and
 *                  something is ready for them since: one email listing it, once per absence and at
 *                  most twice per person per site (Orchestrator 2026-10-19). Never an empty nudge.
 *                  2026-10-20 (Orchestrator): only to someone away 14–60 days (nobody gone for months
 *                  gets a surprise), and at most one away email per person in 30 days, across sites.
 *
 * Run every 5 minutes inside the lifecycle-email sweep. Nobody to tell spends no budget.
 */

export interface ReadyDeps {
  origin: string;
  sendEmail(message: {
    to: string;
    subject: string;
    text: string;
    html: string;
    unsubscribeUrl: string;
    log?: { lane?: string; workspaceId?: string | null; userId?: string | null; category?: string | null };
  }): Promise<{ ok: boolean }>;
}

interface Candidate {
  workspace_id: string;
  site: string;
  site_url: string | null;
  subject: string;
  /** Null: everyone on the site with the switch on; else that one person (the bell item's). */
  person: string | null;
  title: string;
  detail: string | null;
  link: string;
  at: string;
}

const candidatesSql = `
  select n.workspace_id, w.name site, w.site_url, 'brief:' || n.id subject, n.recipient_id::text person, n.title,
         n.detail, coalesce(n.link, '#/seo?ws=' || n.workspace_id) link, n.created_at::text at
    from notifications n join workspaces w on w.id = n.workspace_id
   where n.kind = 'brief' and not n.failed and n.status = 'unread'
     and n.created_at between now() - interval '24 hours' and now() - interval '30 minutes'
  union all
  select t.workspace_id, w.name, w.site_url, 'fix:' || t.id, null, t.title, t.claim_note,
         '#/insights?ws=' || t.workspace_id || '&focus=' || t.id, t.verified_at::text
    from todos t join workspaces w on w.id = t.workspace_id
   where t.status = 'confirmed_fixed' and t.verified_at > now() - interval '24 hours'
   order by at`;

// The bell item of a brief whose maker ticked "Email me" (notify-jobs.ts writes dedupe_key brief:<id>:…).
const askedSql = `
  select n.workspace_id, w.name site, w.site_url, 'brief:' || n.id subject, n.recipient_id::text person, n.title,
         n.detail, coalesce(n.link, '#/seo?ws=' || n.workspace_id) link, n.created_at::text at, n.failed
    from notifications n join workspaces w on w.id = n.workspace_id
    join seo_briefs b on b.workspace_id = n.workspace_id and b.id::text = split_part(n.dedupe_key, ':', 2)
   where n.kind = 'brief' and n.created_at > now() - interval '24 hours' and n.recipient_id = any(b.notify_email_requested_by)
   order by n.created_at`;

function render(c: Candidate, href: string, unsub: string, asked?: { failed: boolean }): RenderedEmail {
  if (asked) {
    const site = siteLabel({ name: c.site, site_url: c.site_url });
    return renderW7Email({
      subject: c.title,
      site,
      palette: W7_LIGHT,
      blocks: [
        { kind: 'heading', text: asked.failed ? "Your brief didn't finish" : 'Your brief is ready' },
        { kind: 'lead', text: c.detail ?? 'It is ready to read.' },
        { kind: 'button', label: 'Open it', href },
        { kind: 'note', text: "You asked us to email you when this brief was done." },
      ],
      footerNote: `About ${site}.`,
      unsubscribeUrl: unsub,
    });
  }
  const fix = c.subject.startsWith('fix:');
  const site = siteLabel({ name: c.site, site_url: c.site_url });
  return renderW7Email({
    subject: fix ? `Confirmed fixed: ${c.title}` : c.title,
    site,
    palette: W7_LIGHT,
    blocks: [
      { kind: 'heading', text: fix ? 'Your fix is confirmed' : 'Ready for you' },
      fix
        ? { kind: 'finding', tone: 'lift', headline: c.title, detail: [`The next check no longer finds it.${c.detail ? ` What you did: ${c.detail}` : ''}`] }
        : { kind: 'lead', text: c.detail ?? 'It is ready to read.' },
      { kind: 'button', label: fix ? 'See it in What to do' : 'Open it', href },
      { kind: 'note', text: 'Ready for you emails come at most once a day for this site.' },
    ],
    footerNote: `About ${site}.`,
    unsubscribeUrl: unsub,
  });
}

export async function sendReadyForYou(db: PgDriver, deps: ReadyDeps): Promise<{ sent: number; waiting: number }> {
  const out = { sent: 0, waiting: 0 };
  const origin = deps.origin.replace(/\/$/, '');
  const done = new Set<string>();
  const live = noticesLive();
  for (const c of await db.query<Candidate & { failed: boolean }>(askedSql)) {
    const p = (await emailRecipients(db, c.workspace_id, 'ready_for_you')).find((r) => r.user_id === c.person && !isUnmailableAddress(r.email));
    if (!p) continue;
    if (!live) {
      logWouldSend(c.workspace_id, 'ready_for_you', 1, withSite(siteLabel({ name: c.site, site_url: c.site_url }), c.title));
      continue;
    }
    if (!(await claimNotice(db, c.workspace_id, 'ready_for_you', c.subject, { capped: false }))) continue;
    const unsub = unsubscribeUrl(origin, c.workspace_id, p.user_id, 'ready_for_you');
    const r = await deps.sendEmail({
      to: p.email,
      ...render(c, `${origin}/app${c.link.startsWith('#') ? c.link : `#${c.link}`}`, unsub, { failed: c.failed }),
      unsubscribeUrl: unsub,
      log: { lane: 'ready', workspaceId: c.workspace_id, userId: p.user_id, category: 'ready_for_you' },
    });
    if (!r.ok) {
      console.error(`ready-notices: asked ${c.subject} on ${c.workspace_id} not delivered`);
      await releaseNotice(db, c.workspace_id, 'ready_for_you', c.subject);
      continue;
    }
    done.add(c.workspace_id);
    out.sent += 1;
  }
  for (const c of await db.query<Candidate>(candidatesSql)) {
    if (done.has(c.workspace_id)) {
      out.waiting += 1;
      continue;
    }
    const people = (await emailRecipients(db, c.workspace_id, 'ready_for_you')).filter(
      (p) => !isUnmailableAddress(p.email) && (c.person === null || p.user_id === c.person),
    );
    if (people.length === 0) continue;
    if (!live) {
      logWouldSend(c.workspace_id, 'ready_for_you', people.length, withSite(siteLabel({ name: c.site, site_url: c.site_url }), c.subject.startsWith('fix:') ? `Confirmed fixed: ${c.title}` : c.title));
      done.add(c.workspace_id);
      continue;
    }
    if (!(await claimNotice(db, c.workspace_id, 'ready_for_you', c.subject))) {
      // Already sent, or today's one went: either way, not now.
      continue;
    }
    const href = `${origin}/app${c.link.startsWith('#') ? c.link : `#${c.link}`}`;
    let delivered = 0;
    for (const p of people) {
      const unsub = unsubscribeUrl(origin, c.workspace_id, p.user_id, 'ready_for_you');
      const r = await deps.sendEmail({
        to: p.email,
        ...render(c, href, unsub),
        unsubscribeUrl: unsub,
        log: { lane: 'ready', workspaceId: c.workspace_id, userId: p.user_id, category: 'ready_for_you' },
      });
      if (r.ok) delivered += 1;
    }
    if (delivered < people.length) console.error(`ready-notices: ${c.subject} on ${c.workspace_id}: ${people.length - delivered} of ${people.length} not delivered`);
    // Reached nobody: the claim goes back and the next sweep tries again (Pane 5 PRE-PASS).
    if (delivered === 0) {
      await releaseNotice(db, c.workspace_id, 'ready_for_you', c.subject);
      continue;
    }
    done.add(c.workspace_id);
    out.sent += 1;
  }

  // While you were away: for the sites today's one has not gone to yet.
  const sites = await db.query<{ id: string; name: string; site_url: string | null }>('select id, name, site_url from workspaces order by created_at');
  for (const site of sites) {
    if (done.has(site.id)) continue;
    const on = new Set((await emailRecipients(db, site.id, 'ready_for_you')).map((p) => p.user_id));
    const members = await db.query<{ user_id: string; email: string; last_active: string | null }>(
      `select user_id, email, last_active::text from email_member_last_active($1)
        where last_active < now() - interval '${AWAY_DAYS} days' and last_active > now() - interval '${AWAY_MAX_DAYS} days'`,
      [site.id],
    );
    for (const m of members) {
      if (!on.has(m.user_id) || isUnmailableAddress(m.email) || done.has(site.id)) continue;
      const [told] = await db.query<{ n: number; this_absence: number }>(
        `select count(*)::int n, count(*) filter (where sent_at > $3::timestamptz)::int this_absence
           from notice_sends where workspace_id = $1 and kind = 'ready_for_you' and subject like 'away:' || $2 || ':%'`,
        [site.id, m.user_id, m.last_active],
      );
      if ((told?.n ?? 0) >= AWAY_MAX || (told?.this_absence ?? 0) > 0) continue;
      const [recent] = await db.query<{ n: number }>(
        `select count(*)::int n from notice_sends where kind = 'ready_for_you' and subject like 'away:' || $1 || ':%'
            and sent_at > now() - interval '${AWAY_GAP_DAYS} days'`,
        [m.user_id],
      );
      if ((recent?.n ?? 0) > 0) continue;
      const items = await db.query<{ title: string; link: string }>(
        `select title, link from (
           select n.title, coalesce(n.link, '#/seo?ws=' || n.workspace_id) link, n.created_at at
             from notifications n
            where n.workspace_id = $1 and n.recipient_id = $2 and n.kind = 'brief' and not n.failed
              and n.status = 'unread' and n.created_at > $3::timestamptz
           union all
           select 'Confirmed fixed: ' || coalesce(t.title, 'a to-do'), '#/insights?ws=' || t.workspace_id || '&focus=' || t.id, t.verified_at
             from todos t
            where t.workspace_id = $1 and t.status = 'confirmed_fixed' and t.verified_at > $3::timestamptz
         ) ready order by at limit 5`,
        [site.id, m.user_id, m.last_active],
      );
      if (items.length === 0) continue;
      if (!live) {
        logWouldSend(site.id, 'ready_for_you', 1, withSite(siteLabel(site), 'Ready for you while you were away'));
        done.add(site.id);
        continue;
      }
      if (!(await claimNotice(db, site.id, 'ready_for_you', `away:${m.user_id}:${(told?.n ?? 0) + 1}`))) continue;
      const away = `away:${m.user_id}:${(told?.n ?? 0) + 1}`;
      const unsub = unsubscribeUrl(origin, site.id, m.user_id, 'ready_for_you');
      const r = await deps.sendEmail({
        to: m.email,
        ...renderAway(siteLabel(site), items.map((i) => ({ title: i.title, href: `${origin}/app${i.link.startsWith('#') ? i.link : `#${i.link}`}` })), unsub),
        unsubscribeUrl: unsub,
        log: { lane: 'ready', workspaceId: site.id, userId: m.user_id, category: 'ready_for_you' },
      });
      if (!r.ok) {
        console.error(`ready-notices: ${away} on ${site.id} not delivered`);
        await releaseNotice(db, site.id, 'ready_for_you', away);
        continue;
      }
      done.add(site.id);
      out.sent += 1;
    }
  }
  return out;
}

export const AWAY_DAYS = 14;
export const AWAY_MAX = 2;
/** Away longer than this: no away email (2026-10-20). */
export const AWAY_MAX_DAYS = 60;
/** At most one away email per person in this many days, whichever site (2026-10-20). */
export const AWAY_GAP_DAYS = 30;

function renderAway(site: string, items: { title: string; href: string }[], unsub: string): RenderedEmail {
  return renderW7Email({
    subject: 'Ready for you while you were away',
    site,
    palette: W7_LIGHT,
    blocks: [
      { kind: 'heading', text: `Ready for you on ${site}` },
      { kind: 'lead', text: 'You have not opened Convertlyft for two weeks. This is what is ready since:' },
      ...items.map((i) => ({ kind: 'link' as const, label: i.title, href: i.href })),
      { kind: 'note', text: 'We send this at most twice, and only when something is ready.' },
    ],
    footerNote: `About ${site}.`,
    unsubscribeUrl: unsub,
  });
}
