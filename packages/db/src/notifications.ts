/**
 * THE BELL'S STORE (#7, app touch-ups 2026-10-11; migration 0272).
 *
 * One item per person per finished job. The item is the in-app half; email and Telegram go through
 * the workspace's existing Destinations (apps/connect-server/lib/notify-deliver.ts) and settle on the
 * same row. Nothing here sends anything.
 *
 * ONCE-ONLY lives in the table, not in the callers: (recipient_id, dedupe_key) is unique and every
 * write is `on conflict do nothing`, so a sweep that dies after writing the item and before marking
 * its job never writes a second one.
 *
 * A PERSON'S ITEMS, AND ONLY THE SITES THEY ARE STILL ON. Every read takes the recipient from the
 * verified account and the workspace ids from their live memberships; an item for a site they have
 * left stops showing without being deleted.
 */

export interface NotifyStore {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
}

/** What finished. A failure keeps its kind and sets `failed`. `funnel` (0319, Page types PT9) is a
 *  notice, not a job: a page a saved funnel uses changed type. In the app only, never sent out. `limit`
 *  (0418, CVL-388 S39) is the same kind of notice: 80% or 100% of a plan limit; its email is the sweep's own. */
export const NOTIFY_KINDS = ['brief', 'crawl', 'rank', 'backlinks', 'broken_findings', 'funnel', 'limit'] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];

/** The rows of the "What to send where" grid, in order. */
export const NOTIFY_EVENTS = ['brief_ready', 'crawl_done', 'rank_done', 'backlinks_done', 'broken_findings', 'job_failed'] as const;
export type NotifyEvent = (typeof NOTIFY_EVENTS)[number];

export const NOTIFY_CHANNELS = ['in_app', 'email', 'telegram'] as const;
export type NotifyChannel = (typeof NOTIFY_CHANNELS)[number];
/** The channels that leave the app, through the Destinations of the same kind. */
export const OUTBOUND_CHANNELS = ['email', 'telegram'] as const;
export type OutboundChannel = (typeof OUTBOUND_CHANNELS)[number];

export const RETENTION_DAYS = 90;
export const MAX_PAGE = 50;

const EVENT_OF: Readonly<Record<Exclude<NotifyKind, 'funnel' | 'limit'>, NotifyEvent>> = {
  brief: 'brief_ready',
  crawl: 'crawl_done',
  rank: 'rank_done',
  backlinks: 'backlinks_done',
  broken_findings: 'broken_findings',
};

/** The prefs row an item is routed by: any job that did not finish is "Job failed". A notice has none. */
export function eventFor(kind: Exclude<NotifyKind, 'funnel' | 'limit'>, failed: boolean): NotifyEvent;
export function eventFor(kind: NotifyKind, failed: boolean): NotifyEvent | null;
export function eventFor(kind: NotifyKind, failed: boolean): NotifyEvent | null {
  if (kind === 'funnel' || kind === 'limit') return null;
  return failed ? 'job_failed' : EVENT_OF[kind];
}

export interface NewNotification {
  workspaceId: string;
  recipientId: string;
  kind: NotifyKind;
  title: string;
  detail: string | null;
  link: string | null;
  failed: boolean;
  dedupeKey: string;
}

/** The new item's id, or null when this person already has one under this key. */
export async function createNotification(db: NotifyStore, n: NewNotification): Promise<string | null> {
  const rows = await db.query<{ id: string }>(
    `insert into notifications (workspace_id, recipient_id, kind, title, detail, link, failed, dedupe_key)
     values ($1, $2, $3, $4, $5, $6, $7, $8)
     on conflict (recipient_id, dedupe_key) do nothing
     returning id`,
    [n.workspaceId, n.recipientId, n.kind, n.title, n.detail, n.link, n.failed, n.dedupeKey],
  );
  return rows[0]?.id ?? null;
}

export type NotifyFilter = 'all' | 'unread' | 'failed';

export interface NotificationItem {
  id: string;
  workspaceId: string;
  workspaceName: string | null;
  kind: NotifyKind;
  title: string;
  detail: string | null;
  link: string | null;
  status: 'unread' | 'read';
  failed: boolean;
  createdAt: string;
}

const iso = (v: unknown): string => new Date(v as string).toISOString();

/** Newest first; `next` is the created_at to pass as `before` for the page after, or null. */
export async function listNotifications(
  db: NotifyStore,
  o: { recipientId: string; workspaceIds: readonly string[]; filter: NotifyFilter; limit: number; before?: string | null },
): Promise<{ items: NotificationItem[]; next: string | null }> {
  if (o.workspaceIds.length === 0) return { items: [], next: null };
  const limit = Math.max(1, Math.min(MAX_PAGE, Math.floor(o.limit) || 20));
  const before = o.before && Number.isFinite(Date.parse(o.before)) ? new Date(o.before).toISOString() : null;
  const rows = await db.query<{
    id: string; workspace_id: string; name: string | null; kind: NotifyKind; title: string; detail: string | null;
    link: string | null; status: 'unread' | 'read'; failed: boolean; created_at: unknown;
  }>(
    `select n.id, n.workspace_id, w.name, n.kind, n.title, n.detail, n.link, n.status, n.failed, n.created_at
       from notifications n join workspaces w on w.id = n.workspace_id
      where n.recipient_id = $1 and n.workspace_id = any($2::uuid[]) and n.status <> 'dismissed'
        and ($3 <> 'unread' or n.status = 'unread')
        and ($3 <> 'failed' or n.failed)
        and ($4::timestamptz is null or n.created_at < $4::timestamptz)
      order by n.created_at desc, n.id desc
      limit $5`,
    [o.recipientId, [...o.workspaceIds], o.filter, before, limit + 1],
  );
  const kept = rows.slice(0, limit);
  return {
    items: kept.map((r) => ({
      id: r.id, workspaceId: r.workspace_id, workspaceName: r.name, kind: r.kind, title: r.title, detail: r.detail,
      link: r.link, status: r.status, failed: r.failed, createdAt: iso(r.created_at),
    })),
    next: rows.length > limit ? iso(kept[kept.length - 1]!.created_at) : null,
  };
}

export async function unreadCount(db: NotifyStore, recipientId: string, workspaceIds: readonly string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  const [row] = await db.query<{ n: number }>(
    `select count(*)::int as n from notifications where recipient_id = $1 and workspace_id = any($2::uuid[]) and status = 'unread'`,
    [recipientId, [...workspaceIds]],
  );
  return Number(row?.n ?? 0);
}

/** The person's own items only; answers how many changed. */
export async function setNotificationStatus(
  db: NotifyStore,
  recipientId: string,
  ids: readonly string[],
  status: 'read' | 'unread' | 'dismissed',
  /** When given, only items on these workspaces move (the bell passes the ones the caller may write to). */
  workspaceIds?: readonly string[],
): Promise<number> {
  if (ids.length === 0) return 0;
  const rows = await db.query<{ id: string }>(
    `update notifications set status = $3, read_at = case when $3 = 'unread' then null else coalesce(read_at, now()) end
      where recipient_id = $1 and id = any($2::uuid[]) and ($4::uuid[] is null or workspace_id = any($4::uuid[])) returning id`,
    [recipientId, [...ids], status, workspaceIds ? [...workspaceIds] : null],
  );
  return rows.length;
}

export async function markAllRead(db: NotifyStore, recipientId: string, workspaceIds: readonly string[]): Promise<number> {
  if (workspaceIds.length === 0) return 0;
  const rows = await db.query<{ id: string }>(
    `update notifications set status = 'read', read_at = now()
      where recipient_id = $1 and workspace_id = any($2::uuid[]) and status = 'unread' returning id`,
    [recipientId, [...workspaceIds]],
  );
  return rows.length;
}

export type PrefGrid = Record<NotifyEvent, Record<NotifyChannel, boolean>>;

/** Every event, every channel: in-app always on, the rest off unless the person turned it on. */
export async function readPrefs(db: NotifyStore, workspaceId: string, userId: string): Promise<PrefGrid> {
  const grid = Object.fromEntries(
    NOTIFY_EVENTS.map((e) => [e, { in_app: true, email: false, telegram: false }]),
  ) as PrefGrid;
  const rows = await db.query<{ event: NotifyEvent; channel: NotifyChannel; enabled: boolean }>(
    `select event, channel, enabled from notification_prefs where workspace_id = $1 and user_id = $2`,
    [workspaceId, userId],
  );
  for (const r of rows) if (grid[r.event] && r.channel !== 'in_app') grid[r.event][r.channel] = r.enabled;
  return grid;
}

/** Throws on in-app off: the table's own check refuses it. */
export async function setPref(
  db: NotifyStore,
  workspaceId: string,
  userId: string,
  event: NotifyEvent,
  channel: NotifyChannel,
  enabled: boolean,
): Promise<void> {
  await db.exec(
    `insert into notification_prefs (workspace_id, user_id, event, channel, enabled) values ($1, $2, $3, $4, $5)
     on conflict (workspace_id, user_id, event, channel) do update set enabled = excluded.enabled, updated_at = now()`,
    [workspaceId, userId, event, channel, enabled],
  );
}

/** The outbound channels this person turned on for this event on this site. */
export async function outboundChannels(
  db: NotifyStore,
  workspaceId: string,
  userId: string,
  event: NotifyEvent,
): Promise<OutboundChannel[]> {
  const rows = await db.query<{ channel: OutboundChannel }>(
    `select channel from notification_prefs
      where workspace_id = $1 and user_id = $2 and event = $3 and enabled and channel in ('email', 'telegram')
      order by channel`,
    [workspaceId, userId, event],
  );
  return rows.map((r) => r.channel);
}

/**
 * Who hears about a run nobody pressed for (a schedule): the site's current members who turned this
 * event on for email or Telegram. Nobody by default — the adversarial review's "notify only for jobs a
 * person started" — so a schedule never floods a bell somebody did not ask to fill.
 */
export async function scheduledRecipients(db: NotifyStore, workspaceId: string, event: NotifyEvent): Promise<string[]> {
  const rows = await db.query<{ user_id: string }>(
    `select distinct p.user_id from notification_prefs p
       join workspace_members m on m.workspace_id = p.workspace_id and m.user_id = p.user_id and m.removed_at is null
      where p.workspace_id = $1 and p.event = $2 and p.enabled and p.channel in ('email', 'telegram')
      order by p.user_id`,
    [workspaceId, event],
  );
  return rows.map((r) => r.user_id);
}

/** Retention: 90 days. Answers how many went. */
export async function pruneNotifications(db: NotifyStore): Promise<number> {
  const rows = await db.query<{ id: string }>(
    `delete from notifications where created_at < now() - interval '${RETENTION_DAYS} days' returning id`,
  );
  return rows.length;
}
