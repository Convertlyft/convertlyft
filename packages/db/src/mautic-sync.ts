import { isUnmailableAddress } from './digest-email-store';
import type { PgDriver } from './driver';
import {
  NO_WORKSPACE,
  getMauticClient,
  type CvlLifecycle,
  type MauticClient,
  type MauticContactInput,
} from './mautic';

/**
 * Convertlyft's people, pushed into Mautic.
 *
 * ONE DIRECTION, ALWAYS. Postgres is the source of truth for who exists and
 * which workspace they belong to; Mautic is the source of truth for campaign
 * state and consent. Nothing here reads a contact back and writes it into our
 * tables — a two-way sync between two systems that both believe they own the
 * person is how you get a Tuesday spent working out which one is lying.
 *
 * NO SYNC STATE. Mautic dedupes contacts on email, so pushing the same person
 * twice updates rather than duplicates (verified against the live instance
 * 2026-08-23). That removes the "last synced" table this would otherwise need,
 * and with it the failure where the table says done and Mautic never got it.
 * The run is a full upsert of a small set; revisit when the set is large
 * enough that the wall-clock matters, not before.
 *
 * MEMBERS COME FROM `digest_recipient_emails`, the same SECURITY DEFINER
 * function the digest uses (CVL-223). Two reasons, both load-bearing: the cron
 * connects as `cvl_cron`, which deliberately has no USAGE on schema `auth`
 * and would throw on a direct join; and the function already filters out the
 * legacy 0007-era email-only `workspace_members` rows, which grant access to
 * nothing and must not become marketable contacts.
 *
 * UNMAILABLE ADDRESSES ARE SKIPPED, not pushed and suppressed later. The
 * estate carries fixture accounts on reserved domains (`.internal`,
 * `.example`); a CRM full of contacts that can never receive anything makes
 * every funnel number wrong and every "why is delivery 60%" a false alarm.
 */

export interface MauticSyncSummary {
  /** Rows we found worth pushing, after filtering. */
  candidates: number;
  upserted: number;
  failed: number;
  /** Addresses on reserved domains — fixtures, not customers. */
  skipped_unmailable: number;
  /** CVL-385 / CVL-388 S0: addresses whose local part (before @) is over 64 characters, the RFC 5321 limit mail
   *  systems reject, so Mautic would hold a contact nothing can reach. Skipped and counted, never pushed. */
  skipped_long_local_part: number;
  /** Custom fields this run had to create (empty on every run but the first). */
  fields_created: string[];
  errors: string[];
}

/** RFC 5321 §4.5.3.1.1: a local part (before the last @) of at most 64 octets. */
export const MAX_LOCAL_PART = 64;
export function localPartTooLong(email: string): boolean {
  const at = email.lastIndexOf('@');
  return at > 0 && Buffer.byteLength(email.slice(0, at), 'utf8') > MAX_LOCAL_PART;
}

export interface MemberRow {
  email: string;
  workspace_id: string;
  workspace_name: string | null;
  role: string | null;
  joined_at: string | null;
  digest_subscribed: boolean;
  getting_started: boolean;
  last_event_at: string | null;
}

interface WaitlistRow {
  email: string;
  created_at: string | null;
}

/**
 * One row per (member, workspace).
 *
 * LATERAL over the function rather than a loop per workspace: the same read,
 * one round trip, and the tenant scoping still comes from the function itself
 * rather than from anything this query could get wrong.
 */
export async function memberRows(db: PgDriver): Promise<MemberRow[]> {
  return db.query<MemberRow>(
    `SELECT lower(r.email)          AS email,
            w.id::text              AS workspace_id,
            w.name                  AS workspace_name,
            m.role                  AS role,
            m.created_at            AS joined_at,
            (p.unsubscribed_at IS NULL) AS digest_subscribed,
            coalesce(g.enabled, true) AS getting_started,
            s.last_event_at         AS last_event_at
       FROM workspaces w
       CROSS JOIN LATERAL email_members(w.id) r
       LEFT JOIN workspace_members m
              ON m.workspace_id = w.id AND m.user_id = r.user_id
       LEFT JOIN digest_email_prefs p
              ON p.workspace_id = w.id AND p.user_id = r.user_id
       LEFT JOIN email_prefs g
              ON g.workspace_id = w.id AND g.user_id = r.user_id AND g.category = 'getting_started'
       LEFT JOIN LATERAL (
              SELECT max(last_at) AS last_event_at FROM sessions WHERE workspace_id = w.id
            ) s ON true
      ORDER BY email, m.created_at NULLS LAST, w.id`,
  );
}

export async function waitlistRows(db: PgDriver): Promise<WaitlistRow[]> {
  return db.query<WaitlistRow>(
    'SELECT lower(email) AS email, created_at FROM waitlist ORDER BY created_at',
  );
}

/**
 * Collapse the rows into one contact per address.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * the earliest-joined workspace as the primary for copy. Mautic has one
 * contact per email whether we like it or not, so the alternative to
 * collapsing here is letting whichever row happens to be written last decide
 * what the other two looked like.
 *
 * MEMBERSHIP BEATS WAITLIST. Someone who signed the waitlist and later joined
 * a workspace is a member; the waitlist row is where they came from, not where
 * they are. Exported so the ordering is testable rather than implied by the
 * order of two loops.
 */
export function collapseContacts(
  members: MemberRow[],
  waitlist: WaitlistRow[],
): MauticContactInput[] {
  const byEmail = new Map<string, MauticContactInput>();

  for (const row of waitlist) {
    if (!row.email) continue;
    byEmail.set(row.email, {
      email: row.email,
      tenant: { workspaceId: NO_WORKSPACE, workspaceName: null },
      lifecycle: 'waitlist' satisfies CvlLifecycle,
      joinedAt: row.created_at,
      allWorkspaceIds: [],
    });
  }

  for (const row of members) {
    if (!row.email) continue;
    const existing = byEmail.get(row.email);
    // Rows arrive earliest-joined first, so the first membership seen for an
    // address is the primary one and later ones only add their tag.
    if (existing && existing.lifecycle === 'member') {
      existing.allWorkspaceIds = [...(existing.allWorkspaceIds ?? []), row.workspace_id];
      // One workspace still wanting the digest is enough to call them subscribed.
      existing.digestSubscribed = existing.digestSubscribed || row.digest_subscribed;
      existing.gettingStarted = existing.gettingStarted || row.getting_started;
      // Newest wins: one live site is enough to say we have heard from them.
      if (row.last_event_at && (!existing.lastEventAt || row.last_event_at > existing.lastEventAt)) {
        existing.lastEventAt = row.last_event_at;
      }
      continue;
    }
    byEmail.set(row.email, {
      email: row.email,
      tenant: { workspaceId: row.workspace_id, workspaceName: row.workspace_name },
      lifecycle: 'member' satisfies CvlLifecycle,
      role: row.role,
      joinedAt: row.joined_at,
      digestSubscribed: row.digest_subscribed,
      gettingStarted: row.getting_started,
      lastEventAt: row.last_event_at,
      allWorkspaceIds: [row.workspace_id],
    });
  }

  return [...byEmail.values()];
}

export async function runMauticSync(
  db: PgDriver,
  opts: { client?: MauticClient } = {},
): Promise<MauticSyncSummary> {
  const summary: MauticSyncSummary = {
    candidates: 0,
    upserted: 0,
    failed: 0,
    skipped_unmailable: 0,
    skipped_long_local_part: 0,
    fields_created: [],
    errors: [],
  };

  const client = opts.client ?? getMauticClient();
  if (!client) {
    summary.errors.push('Mautic is not configured (MAUTIC_URL / MAUTIC_ADMIN_USER / MAUTIC_ADMIN_PASSWORD)');
    return summary;
  }

  // Before the first contact, not after a hundred: a contact written against a
  // field that does not exist is accepted by Mautic and silently loses the
  // value, which is the one failure this sync could not detect afterwards.
  const fields = await client.ensureFields();
  if (!fields.ok) {
    summary.errors.push(fields.error);
    return summary;
  }
  summary.fields_created = fields.value.created;

  const contacts = collapseContacts(await memberRows(db), await waitlistRows(db));
  for (const contact of contacts) {
    if (isUnmailableAddress(contact.email)) {
      summary.skipped_unmailable += 1;
      continue;
    }
    if (localPartTooLong(contact.email)) {
      summary.skipped_long_local_part += 1;
      continue;
    }
    summary.candidates += 1;
    const res = await client.upsertContact(contact);
    if (res.ok) {
      summary.upserted += 1;
    } else {
      summary.failed += 1;
      summary.errors.push(`${contact.email}: ${res.error}`);
    }
  }

  return summary;
}
