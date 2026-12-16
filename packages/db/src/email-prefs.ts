import type { PgDriver } from './driver';
import { REVIEWS } from './owner-words';

/**
 * CVL-388 S22 (owner Q15): one switch per kind of email, per person per site (0391).
 *
 * No row means the kind's default. Account and billing emails are not here: they are always
 * sent. digest_email_prefs (0029) is kept in step until it is dropped — stamped unsubscribed
 * when both the Monday report and the daily email are off — so a code rollback keeps every
 * choice.
 */

/** The Monday report's send time, on each site's own clock (monday-report.ts). */
export const MONDAY_REPORT_AT = '07:30';

// `shown`: a switch on Email updates (every kind has a sender since S23).
export const EMAIL_KINDS = [
  { key: 'weekly_report', name: 'Monday report', what: 'Monday at 07:30: what your site’s week showed and what to do first', on: true, shown: true, phrase: 'the Monday report' },
  { key: 'urgent_alerts', name: 'Urgent alerts', what: 'When something on the site breaks, at most twice a day (and the alerts you set, the morning after one goes off)', on: true, shown: true, phrase: 'urgent alerts' },
  { key: 'ready_for_you', name: 'Ready for you', what: 'A brief you asked for, a fix confirmed, or what is ready after two weeks away; at most once a day', on: true, shown: true, phrase: 'Ready for you emails' },
  { key: 'daily_brief', name: 'Daily email', what: 'Mornings when something changed on your site: what changed over the last day', on: false, shown: true, phrase: 'the daily email' },
  { key: 'getting_started', name: 'Getting started', what: 'A few emails while your site starts sending data', on: true, shown: true, phrase: 'getting-started emails' },
  // CVL-519 G13: the monthly review to every member and the reviews a member asks for (to that member, G4); on by
  // default. Shown since go-live (owner sign-off 29 Oct): the email and its unsubscribe page point members to it.
  { key: 'site_reviews', name: REVIEWS.email.switchName, what: REVIEWS.email.switchWhat, on: true, shown: true, phrase: REVIEWS.email.switchPhrase },
] as const;

export type EmailCategory = (typeof EMAIL_KINDS)[number]['key'];

export const isEmailCategory = (value: unknown): value is EmailCategory => EMAIL_KINDS.some((k) => k.key === value);

export type EmailPrefs = Record<EmailCategory, boolean>;

export interface EmailRecipient {
  user_id: string;
  email: string;
}

/**
 * The members of a site who get this kind of email, with an address. Through email_recipients
 * (0391, SECURITY DEFINER): the senders run as cvl_cron, which has no USAGE on schema auth.
 */
export function emailRecipients(db: PgDriver, workspaceId: string, category: EmailCategory): Promise<EmailRecipient[]> {
  return db.query<EmailRecipient>('select user_id, email from email_recipients($1, $2)', [workspaceId, category]);
}

/** One person's switches on one site, defaults filled in. */
export async function readEmailPrefs(db: Pick<PgDriver, 'query'>, workspaceId: string, userId: string): Promise<EmailPrefs> {
  const rows = await db.query<{ category: string; enabled: boolean }>(
    'select category, enabled from email_prefs where workspace_id = $1 and user_id = $2',
    [workspaceId, userId],
  );
  const set = new Map(rows.map((r) => [r.category, r.enabled]));
  return Object.fromEntries(EMAIL_KINDS.map((k) => [k.key, set.get(k.key) ?? k.on])) as EmailPrefs;
}

/** Turn kinds on or off for one person on one site; idempotent. Answers the switches after. */
export async function setEmailPrefs(
  db: Pick<PgDriver, 'query' | 'exec'>,
  workspaceId: string,
  userId: string,
  changes: Partial<EmailPrefs>,
): Promise<EmailPrefs> {
  for (const [category, enabled] of Object.entries(changes)) {
    if (!isEmailCategory(category) || typeof enabled !== 'boolean') continue;
    await db.exec(
      `insert into email_prefs (workspace_id, user_id, category, enabled, source) values ($1, $2, $3, $4, 'switch')
       on conflict (workspace_id, user_id, category) do update set enabled = excluded.enabled, updated_at = now(), source = 'switch'`,
      [workspaceId, userId, category, enabled],
    );
  }
  const after = await readEmailPrefs(db, workspaceId, userId);
  // Kept in step for a rollback: the old flag meant "neither the daily nor the weekly".
  const stopped = !after.weekly_report && !after.daily_brief;
  await db.exec(
    `insert into digest_email_prefs (workspace_id, user_id, unsubscribed_at) values ($1, $2, case when $3::boolean then now() end)
     on conflict (workspace_id, user_id) do update
       set unsubscribed_at = case when $3::boolean then coalesce(digest_email_prefs.unsubscribed_at, now()) end`,
    [workspaceId, userId, stopped],
  );
  return after;
}
