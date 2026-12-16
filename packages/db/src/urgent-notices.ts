import type { PgDriver } from './driver';
import { unsubscribeUrl } from './digest-unsubscribe';
import { isUnmailableAddress } from './digest-email-store';
import { emailRecipients } from './email-prefs';
import { claimNotice, logWouldSend, markTelegramDelivered, noticesLive, releaseNotice } from './notice-sends';
import { zoneParts } from './workspace-timezone';
import { renderW7Email, W7_LIGHT, type RenderedEmail } from './w7-email';
import { siteLabel, withSite } from './site-label';

/**
 * CVL-388 S23 (owner Q15): the urgent alert. Something on the site broke — an open to-do from a watch
 * trip of severity 1 (the tag went quiet, checkout dropped) — and the owner hears at once: an email to
 * the people with Urgent alerts on, and the site's Telegram chats. Both together are ONE notice, and
 * at most 2 go per site per 24 hours (notice-sends.ts); the rest wait in What to do. When one we
 * alerted on clears, "Back to normal" follows, once.
 *
 * Run by the watch sweep right after it syncs the site's to-dos, so it reads what the sweep just saw.
 * Nobody to tell (no one with the switch on, no chat) spends no budget.
 */

export interface UrgentDeps {
  origin: string;
  sendEmail(message: {
    to: string;
    subject: string;
    text: string;
    html: string;
    unsubscribeUrl: string;
    log?: { lane?: string; workspaceId?: string | null; userId?: string | null; category?: string | null };
  }): Promise<{ ok: boolean }>;
  hasTelegram(workspaceId: string): Promise<boolean>;
  sendTelegram(workspaceId: string, text: string): Promise<boolean>;
}

interface Opened {
  id: string;
  title: string;
  round: string;
  since: string;
}

/** A to-do's alert round: it can break, clear and break again, and each time is its own notice. */
const subjectOf = (id: string, round: string) => `todo:${id}:${round}`;

const openSql = `
  select t.id, coalesce(t.title, w.what) title, extract(epoch from t.status_changed_at)::bigint::text round,
         w.first_seen_at::text since
    from todos t
    join todo_sources s on s.todo_id = t.id and s.engine = 'watch'
    join watch_trips w on w.workspace_id = t.workspace_id and w.trip_key = s.ref and w.cleared_at is null
   where t.workspace_id = $1 and t.area = 'urgent' and t.status in ('to_do', 'came_back') and w.severity = 1
     -- Held alerts never flood out as old news (2026-10-16 containment): only what began in the last
     -- 2 hours is sent; older ones are in What to do.
     and greatest(w.first_seen_at, t.status_changed_at) > now() - interval '2 hours'
   order by w.first_seen_at`;

/** Alerted, and now cleared: the to-do went (gone) or its fix was confirmed. */
const clearedSql = `
  select t.id, coalesce(t.title, '') title, split_part(n.subject, ':', 3) round, t.status_changed_at::text since
    from notice_sends n
    join todos t on t.workspace_id = n.workspace_id and t.id::text = split_part(n.subject, ':', 2)
   where n.workspace_id = $1 and n.kind = 'urgent' and n.subject like 'todo:%'
     and t.status in ('gone', 'confirmed_fixed') and t.status_changed_at > n.sent_at
     and not exists (select 1 from notice_sends b where b.workspace_id = n.workspace_id and b.kind = 'back_to_normal' and b.subject = n.subject)`;

function at(iso: string, zone: string): string {
  const p = zoneParts(iso, zone);
  return `${p.date} ${p.hhmm}`;
}

function render(kind: 'urgent' | 'back_to_normal', site: string, item: Opened, link: string, zone: string, unsub: string): RenderedEmail {
  const urgent = kind === 'urgent';
  return renderW7Email({
    subject: urgent ? item.title : `Back to normal: ${item.title}`,
    site,
    palette: W7_LIGHT,
    blocks: [
      { kind: 'heading', text: urgent ? 'Something on your site needs you now' : 'Back to normal' },
      {
        kind: 'finding',
        tone: urgent ? 'broken' : 'lift',
        headline: item.title,
        detail: [urgent ? `Since ${at(item.since, zone)}, your site’s time.` : `It stopped at ${at(item.since, zone)}, your site’s time.`],
      },
      { kind: 'button', label: 'Open it in What to do', href: link },
      { kind: 'note', text: 'Urgent alerts come at most twice a day for this site. Anything else waits for the Monday report.' },
    ],
    footerNote: `About ${site}.`,
    unsubscribeUrl: unsub,
  });
}

export async function sendUrgentNotices(
  db: PgDriver,
  ws: { id: string; name: string },
  deps: UrgentDeps,
): Promise<{ urgent: number; backToNormal: number; capped: number }> {
  const out = { urgent: 0, backToNormal: 0, capped: 0 };
  const [zoneRow] = await db.query<{ z: string; site_url: string | null }>('select report_timezone z, site_url from workspaces where id = $1', [ws.id]);
  const zone = zoneRow?.z ?? 'UTC';
  const site = siteLabel({ name: ws.name, site_url: zoneRow?.site_url ?? null });
  const people = (await emailRecipients(db, ws.id, 'urgent_alerts')).filter((p) => !isUnmailableAddress(p.email));
  const chat = await deps.hasTelegram(ws.id);
  if (people.length === 0 && !chat) return out;

  // True when at least one channel delivered. Each send answers rather than throws; a refusal is logged.
  const send = async (kind: 'urgent' | 'back_to_normal', item: Opened): Promise<boolean> => {
    let delivered = 0;
    let refused = 0;
    const link = `${deps.origin.replace(/\/$/, '')}/app#/insights?ws=${ws.id}&focus=${item.id}`;
    for (const p of people) {
      const unsub = unsubscribeUrl(deps.origin, ws.id, p.user_id, 'urgent_alerts');
      const email = render(kind, site, item, link, zone, unsub);
      const r = await deps.sendEmail({
        to: p.email,
        ...email,
        unsubscribeUrl: unsub,
        log: { lane: 'urgent', workspaceId: ws.id, userId: p.user_id, category: 'urgent_alerts' },
      });
      if (r.ok) delivered += 1;
      else refused += 1;
    }
    if (chat) {
      const head = withSite(site, kind === 'urgent' ? item.title : `Back to normal: ${item.title}`);
      if (await deps.sendTelegram(ws.id, `${head}\n\n${link}`)) {
        delivered += 1;
        await markTelegramDelivered(db, ws.id, kind, subjectOf(item.id, item.round));
      } else refused += 1;
    }
    if (refused > 0) console.error(`urgent-notices: ${kind} ${item.id} on ${ws.id}: ${refused} of ${delivered + refused} not delivered`);
    return delivered > 0;
  };

  const live = noticesLive();
  for (const item of await db.query<Opened>(openSql, [ws.id])) {
    if (!live) { logWouldSend(ws.id, 'urgent', people.length, withSite(site, item.title), chat); continue; }
    if (!(await claimNotice(db, ws.id, 'urgent', subjectOf(item.id, item.round)))) {
      // Already told (same round), or over the day's budget: either way it is in What to do.
      const [told] = await db.query<{ n: number }>(
        `select count(*)::int n from notice_sends where workspace_id = $1 and kind = 'urgent' and subject = $2`,
        [ws.id, subjectOf(item.id, item.round)],
      );
      if ((told?.n ?? 0) === 0) out.capped += 1;
      continue;
    }
    if (await send('urgent', item)) out.urgent += 1;
    else await releaseNotice(db, ws.id, 'urgent', subjectOf(item.id, item.round));
  }

  for (const item of await db.query<Opened>(clearedSql, [ws.id])) {
    if (!live) { logWouldSend(ws.id, 'back_to_normal', people.length, withSite(site, `Back to normal: ${item.title}`), chat); continue; }
    if (!(await claimNotice(db, ws.id, 'back_to_normal', subjectOf(item.id, item.round)))) continue;
    if (await send('back_to_normal', item)) out.backToNormal += 1;
    else await releaseNotice(db, ws.id, 'back_to_normal', subjectOf(item.id, item.round));
  }
  return out;
}
