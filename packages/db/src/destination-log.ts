/**
 * WHAT WAS SENT — the Destinations page's log (app audit 2026-09-30,
 * 06-follow-up/destinations).
 *
 * The old log was the newest 50 rows, one per attempt. At the projected scale the
 * daily limit writes a skipped row for nearly every message, so 50 rows covered
 * between 13 minutes and 5 hours, all of them the same skip. This read keeps each
 * DELIVERY and each TEST on its own line, and folds everything else into ONE LINE
 * PER PLACE, RESULT, REASON AND DAY, with the reason said once:
 *
 *   one    a delivery or a test, with the title as it was sent
 *   group  failed or skipped messages for one place on one day in the viewer's zone,
 *          counted per MESSAGE (a retried message is one), with the newest ten
 *
 * It pages back SEVEN DAYS AT A TIME, from a midnight in the viewer's zone, so a
 * day's group is never split across two pages. `tzOffsetMinutes` is the viewer's
 * offset (east of UTC is positive), clamped to the real range.
 *
 * THE TITLE IS THE ONE THAT WAS SENT. An error change is keyed
 * `error:<fingerprint>:<state>:<row id>` (error-notify.ts), and its message title is
 * the state word and the issue's title, so the same two are joined back here. A
 * finding's is its `insights.title`. Nothing is stored twice to make this work.
 */

import type { DestinationKind, DestinationStore } from './destination-store';
import { DAILY_CEILING } from './destination-rules';

/** The Errors room's names for the states that are news (error-notify.ts uses these too). */
export const STATE_WORD: Readonly<Record<string, string>> = {
  // CVL-388 S20-3: the glossary's ERROR_STATES words, the same the room says.
  new: 'New',
  escalating: 'Getting worse',
  regressed: 'Came back',
  stayed_fixed: 'Confirmed fixed',
};

const ERROR_KEY = /^error:(.+):(new|escalating|regressed|stayed_fixed):[0-9a-f-]{36}$/i;
/** #7 (0272): a bell item sent on to a place (apps/connect-server/lib/notify-deliver.ts). */
const NOTIFY_KEY = /^notify:([0-9a-f-]{36})$/i;
const DAY_MS = 86_400_000;
const PAGE_DAYS = 7;
/** A page holds at most this many lines; a week of normal traffic is far below it. */
const MAX_ENTRIES = 300;
/** The newest messages a folded line can show when opened. */
const GROUP_ITEMS = 10;

/** Said once for a whole held-back line, by the server: the rule's own sentence names
 *  one message, and repeating it 53 times is the log the redesign replaces. */
export function heldBackSentence(label: string, count: number): string {
  return count === 1
    ? `${label} had already had ${DAILY_CEILING} in the past 24 hours, the most we send. This was not sent here, and it will not be sent later. It is still in Convertlyft.`
    : `${label} had already had ${DAILY_CEILING} in the past 24 hours, the most we send. These were not sent here, and they will not be sent later. They are all still in Convertlyft.`;
}

export interface SentItem {
  at: string;
  title: string | null;
  fingerprint: string | null;
  stable_key: string | null;
  finding_id: string | null;
}

export interface SentEntry extends SentItem {
  kind: 'one' | 'group';
  key: string;
  destination_id: string;
  destination_label: string;
  destination_kind: DestinationKind;
  reason: string;
  outcome: 'delivered' | 'failed' | 'skipped';
  skip_code: string | null;
  because: string;
  /** Messages, not attempts. */
  count: number;
  first_at: string;
  last_at: string;
  /** A group's newest messages, newest first. Empty on a single line. */
  items: SentItem[];
}

export interface SentPage {
  from: string;
  to: string | null;
  has_older: boolean;
  truncated: boolean;
}

const iso = (value: unknown): string => new Date(value as string).toISOString();

/** Midnight in the viewer's zone, as a UTC instant. */
function localMidnight(ms: number, offsetMinutes: number): number {
  const shift = offsetMinutes * 60_000;
  return Math.floor((ms + shift) / DAY_MS) * DAY_MS - shift;
}

export function clampOffset(raw: unknown): number {
  const n = Number(raw);
  return Number.isInteger(n) && n >= -840 && n <= 840 ? n : 0;
}

/** The seven local days a page covers: up to now, or up to `before` (the last page's `from`). */
export function sentWindow(opts: { tzOffsetMinutes?: number; before?: string | null } = {}): {
  from: string;
  to: string | null;
  offset: number;
} {
  const offset = clampOffset(opts.tzOffsetMinutes ?? 0);
  const beforeMs = opts.before ? Date.parse(opts.before) : NaN;
  const to = Number.isFinite(beforeMs) ? new Date(beforeMs).toISOString() : null;
  const from = new Date(
    to === null ? localMidnight(Date.now(), offset) - (PAGE_DAYS - 1) * DAY_MS : beforeMs - PAGE_DAYS * DAY_MS,
  ).toISOString();
  return { from, to, offset };
}

export async function sentLog(
  db: DestinationStore,
  workspaceId: string,
  opts: { tzOffsetMinutes?: number; before?: string | null } = {},
): Promise<{ entries: SentEntry[]; page: SentPage }> {
  const { from, to, offset } = sentWindow(opts);

  const rows = await db.query<{
    kind: 'one' | 'group';
    key: string;
    destination_id: string;
    destination_label: string;
    destination_kind: DestinationKind;
    reason: string;
    outcome: 'delivered' | 'failed' | 'skipped';
    skip_code: string | null;
    because: string;
    count: string | number;
    first_at: unknown;
    last_at: unknown;
    keys: (string | null)[];
    findings: (string | null)[];
    ats: unknown[];
  }>(
    `with r as (
       select d.id, d.destination_id, dest.label, dest.kind, d.reason, d.outcome, d.skip_code, d.because,
              d.stable_key, d.finding_id, d.attempted_at,
              floor((extract(epoch from d.attempted_at) + $4::int * 60) / 86400)::bigint as day
         from destination_deliveries d
         join destinations dest on dest.id = d.destination_id
        where d.workspace_id = $1 and d.attempted_at >= $2::timestamptz
          and ($3::timestamptz is null or d.attempted_at < $3::timestamptz)
     )
     select 'one' as kind, r.id::text as key, r.destination_id, r.label as destination_label,
            r.kind as destination_kind, r.reason, r.outcome, r.skip_code, r.because, 1 as count,
            r.attempted_at as first_at, r.attempted_at as last_at,
            array[r.stable_key] as keys, array[r.finding_id::text] as findings, array[r.attempted_at] as ats
       from r where r.outcome = 'delivered' or r.reason = 'test'
     union all
     select 'group', r.destination_id::text || '|' || r.outcome || '|' || coalesce(r.skip_code, '') || '|' || r.day,
            r.destination_id, min(r.label), min(r.kind), 'finding', r.outcome, r.skip_code,
            (array_agg(r.because order by r.attempted_at desc, r.id desc))[1],
            count(distinct coalesce(r.stable_key, r.id::text)),
            min(r.attempted_at), max(r.attempted_at),
            (array_agg(r.stable_key order by r.attempted_at desc, r.id desc))[1:50],
            (array_agg(r.finding_id::text order by r.attempted_at desc, r.id desc))[1:50],
            (array_agg(r.attempted_at order by r.attempted_at desc, r.id desc))[1:50]
       from r where not (r.outcome = 'delivered' or r.reason = 'test')
      group by r.destination_id, r.outcome, r.skip_code, r.day
      order by last_at desc, key desc
      limit ${MAX_ENTRIES + 1}`,
    [workspaceId, from, to, offset],
  );
  const older = await db.query<{ one: number }>(
    'select 1 as one from destination_deliveries where workspace_id = $1 and attempted_at < $2::timestamptz limit 1',
    [workspaceId, from],
  );

  const truncated = rows.length > MAX_ENTRIES;
  const kept = rows.slice(0, MAX_ENTRIES);
  const titles = await titlesFor(db, workspaceId, kept.flatMap((r) => r.keys), kept.flatMap((r) => r.findings));

  const entries = kept.map((r): SentEntry => {
    const seen = new Set<string>();
    const items: SentItem[] = [];
    r.keys.forEach((key, i) => {
      const id = key ?? `${i}`;
      if (seen.has(id) || items.length >= GROUP_ITEMS) return;
      seen.add(id);
      items.push({ at: iso(r.ats[i]), ...titles(key, r.findings[i] ?? null) });
    });
    const head = items[0] ?? { title: null, fingerprint: null, stable_key: r.keys[0] ?? null, finding_id: r.findings[0] ?? null };
    const count = Number(r.count);
    return {
      kind: r.kind,
      key: r.key,
      destination_id: r.destination_id,
      destination_label: r.destination_label,
      destination_kind: r.destination_kind,
      reason: r.reason,
      outcome: r.outcome,
      skip_code: r.skip_code,
      because: r.skip_code === 'daily_limit' ? heldBackSentence(r.destination_label, count) : r.because,
      count,
      first_at: iso(r.first_at),
      last_at: iso(r.last_at),
      at: iso(r.last_at),
      title: r.reason === 'test' ? null : head.title,
      fingerprint: head.fingerprint,
      stable_key: head.stable_key,
      finding_id: head.finding_id,
      items: r.kind === 'group' ? items : [],
    };
  });
  return { entries, page: { from, to, has_older: older.length > 0, truncated } };
}

/** One read per table for every title on the page, joined back in memory. */
async function titlesFor(
  db: DestinationStore,
  workspaceId: string,
  keys: (string | null)[],
  findingIds: (string | null)[],
): Promise<(key: string | null, findingId: string | null) => Omit<SentItem, 'at'>> {
  const fingerprints = new Set<string>();
  const findingKeys = new Set<string>();
  const notifyIds = new Set<string>();
  for (const key of keys) {
    if (!key) continue;
    const m = ERROR_KEY.exec(key);
    const n = NOTIFY_KEY.exec(key);
    if (m) fingerprints.add(m[1]!);
    else if (n) notifyIds.add(n[1]!);
    else findingKeys.add(key);
  }
  const notified = notifyIds.size
    ? await db.query<{ id: string; title: string }>(
        'select id::text as id, title from notifications where workspace_id = $1 and id = any($2::uuid[])',
        [workspaceId, [...notifyIds]],
      )
    : [];
  const notifyTitle = new Map(notified.map((n) => [n.id, n.title]));
  const ids = [...new Set(findingIds.filter((id): id is string => Boolean(id)))];
  const issues = fingerprints.size
    ? await db.query<{ fingerprint: string; title: string }>(
        'select fingerprint, title from issue_groups where workspace_id = $1 and fingerprint = any($2::text[])',
        [workspaceId, [...fingerprints]],
      )
    : [];
  const insights = findingKeys.size || ids.length
    ? await db.query<{ id: string; stable_key: string; title: string }>(
        `select id::text as id, stable_key, title from insights
          where workspace_id = $1 and (stable_key = any($2::text[]) or id::text = any($3::text[]))`,
        [workspaceId, [...findingKeys], ids],
      )
    : [];
  const issueTitle = new Map(issues.map((i) => [i.fingerprint, i.title]));
  const byKey = new Map(insights.map((i) => [i.stable_key, i]));
  const byId = new Map(insights.map((i) => [i.id, i]));

  return (key, findingId) => {
    const m = key ? ERROR_KEY.exec(key) : null;
    if (m) {
      const title = issueTitle.get(m[1]!);
      return { title: title ? `${STATE_WORD[m[2]!]}: ${title}` : null, fingerprint: m[1]!, stable_key: key, finding_id: null };
    }
    const n = key ? NOTIFY_KEY.exec(key) : null;
    if (n) return { title: notifyTitle.get(n[1]!) ?? null, fingerprint: null, stable_key: key, finding_id: null };
    const insight = (findingId ? byId.get(findingId) : undefined) ?? (key ? byKey.get(key) : undefined);
    return { title: insight?.title ?? null, fingerprint: null, stable_key: key, finding_id: findingId };
  };
}
