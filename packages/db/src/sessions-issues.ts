import { APP_MAKER_SQL, MONEY_TYPES } from './error-lane';
import { createHash } from 'node:crypto';
import type { PgDriver } from './driver';
import { SESSION_CHANNEL } from './sessions-search';
import { SET_ASIDE_OWNERS } from './error-owner';
import { publicOwnerSource } from './public-names';
import { notBotOnlyGroups, notBotVisit } from './error-bots';

/**
 * Sessionize incrementally at ingest (docs/STORAGE.md slice 1). First event
 * seeds started_at/entry_path/entry_channel; later events advance last_at,
 * exit_path, counts, engagement, and the converted/crashed flags. Idempotency
 * is the caller's job — only call for a newly-inserted (non-duplicate) event.
 */
export const SESSION_UTM_KEYS = [
  'utm_source',
  'utm_medium',
  'utm_campaign',
  'utm_term',
  'utm_content',
] as const;
/**
 * CVL-340 Q1: events that never make a session a visit on their own. A blocklist, so a new event
 * key counts by default. Owner decision 2026-10-17 (docs/EPIC-attribution-module.md §3).
 */
export const BACKGROUND_EVENT_KEYS: ReadonlySet<string> = new Set([
  'exception', 'resource_error', 'web_vitals', 'pageleave', 'bot_filtered', 'cvl_ingest_canary', 'identify', 'signup_seen',
]);

/** The same list as a SQL tuple literal — fixed strings, never user input. */
export const BACKGROUND_KEYS_SQL = `(${[...BACKGROUND_EVENT_KEYS].map((k) => `'${k}'`).join(', ')})`;

/**
 * Owner ruling 2026-10-17 (CVL-340): an error whose breadcrumbs show the tag fired the pageview is a
 * visit — the person landed and only the pageview was lost (4,353 of 5,215 background-only sessions
 * on prod). One rule, three spellings that must agree: this predicate, its SQL twin, and ingest.
 */
export function eventMakesVisit(eventKey: string, properties: Record<string, unknown> | null | undefined): boolean {
  if (!BACKGROUND_EVENT_KEYS.has(eventKey)) return true;
  const crumbs = eventKey === 'exception' ? properties?.breadcrumbs : null;
  return Array.isArray(crumbs) && crumbs.some((c) => !!c && typeof c === 'object' && (c as { k?: unknown }).k === 'pageview');
}

/** eventMakesVisit as SQL over an events_v2 alias. */
export const visitEventSql = (a: string): string =>
  `(${a}.event_key NOT IN ${BACKGROUND_KEYS_SQL} OR (${a}.event_key = 'exception' AND jsonb_typeof(${a}.properties->'breadcrumbs') = 'array' AND ${a}.properties->'breadcrumbs' @> '[{"k":"pageview"}]'::jsonb))`;

export type SessionUtm = Partial<Record<(typeof SESSION_UTM_KEYS)[number], string>>;

/** CVL-1057 (0617): the coarse families the tag's deviceContext sends (packages/tracker/src/tracker.ts), and the only values
 *  sessions.entry_browser / entry_os hold (0617's CHECK). */
export const BROWSER_FAMILIES = ['chrome', 'safari', 'edge', 'firefox', 'opera', 'ios_webview', 'other'] as const;
export const OS_FAMILIES = ['windows', 'macos', 'ios', 'android', 'linux', 'other'] as const;
const family = (list: readonly string[]) => (v: unknown): string | null =>
  typeof v === 'string' && v ? (list.includes(v) ? v : 'other') : null;
/** The tag's value is untrusted text: a family as sent, anything else 'other', no value null. */
export const browserFamily = family(BROWSER_FAMILIES);
export const osFamily = family(OS_FAMILIES);

/** A session's entry attribution: what ingest copies onto the session's sparse events. */
export interface SessionEntry {
  entry_channel: string | null;
  entry_device: string | null;
  entry_utm_source: string | null;
  entry_utm_medium: string | null;
  entry_utm_campaign: string | null;
  entry_utm_term: string | null;
  entry_utm_content: string | null;
  /** CVL-507: the session's internal flag as stored, so an owner's later error never files a customer issue. */
  is_internal?: boolean;
  /** CVL-1016: the visit's first event time as stored (ISO), so ingest's in-request copy of the entry fills only what
   *  the upsert would (an entry field comes only from an event at or before it). */
  started_at?: string | null;
}

/**
 * CVL-1016: an entry field is the visit's first event's. It is filled once (COALESCE), and only by a write whose entry
 * event ($31, `entryAt`) is at or before the visit's stored first event: a later event (a return from a payment page, a
 * tagged internal link) never fills one, while an earlier event that arrived late still does (a conversion queued before
 * its landing page view — the repair pass's case).
 */
const ENTRY_FIRST = (cols: readonly string[]) =>
  cols.map((c) => `${c} = COALESCE(sessions.${c}, CASE WHEN $31::timestamptz <= sessions.started_at THEN EXCLUDED.${c} END)`)
    .join(',\n         ');

export async function upsertSession(
  driver: PgDriver,
  input: {
    workspaceId: string;
    sessionId: string;
    visitorRowId: string;
    at: string;
    path: string | null;
    engagedMs: number;
    channel: string | null;
    device: string | null;
    /** CVL-1057 (0617): the event's browser and OS family as the tag sent them; stored through browserFamily / osFamily,
     *  filled like entry_device (ENTRY_FIRST). */
    browser?: unknown;
    os?: unknown;
    utm?: SessionUtm;
    /** Entry click id (CVL-89): latched write-once like entry_utm_* — the
     *  first non-null id+kind pair a session's events carry sticks. */
    clickId?: string | null;
    clickIdKind?: string | null;
    /** Last-non-direct inheritance (mig 0044): the entry channel/UTMs came
     *  from the visitor's PRIOR non-direct session because this visit arrived
     *  with referrer/UTMs stripped (Safari ITP, in-app browsers). OR-latched
     *  so the flag survives later events of the same session. */
    inherited?: boolean;
    /** Session-level mirror of events_v2.is_internal — OR-latched like
     *  converted/crashed: one internal event marks the whole session. */
    isInternal?: boolean;
    converted: boolean;
    crashed: boolean;
    /** CVL-340 S1/Q3: the REAL entry label (paid_search, …, direct), platform and referring host — latched first non-null. */
    channelDetail?: string | null;
    platform?: string | null;
    referringDomain?: string | null;
    /** CVL-340 Q1: this event is not on the background list — OR-latched. */
    isVisit?: boolean;
    /** B5: how many events this write stands for (one request's events of the session, folded). */
    eventCount?: number;
    /** B5: the UTM of the event that first seeded the session, when a folded write carries
     *  later events' UTM too; the repair pass back-fills only what that seed back-filled. */
    repairUtm?: SessionUtm;
    /** CVL-388 S6: the edge's geo of this event; the session keeps the first non-null of each. */
    country?: string | null;
    city?: string | null;
    /** CVL-1016: when the event this write's entry fields come from happened (a folded write's earliest event);
     *  default `at`. An entry field is filled only if this is at or before the visit's stored first event. */
    entryAt?: string;
    /** CVL-388 S5: this event's server-scored bot signals reached LIKELY_BOT_SCORE — OR-latched, and cleared for good
     *  once the visit has converted (CVL-1016: a visit that bought is never a likely bot). */
    likelyBot?: boolean;
    /** CVL-388 QA-098 (0397): this event is a non-internal exception (handled or not) — OR-latched. Recordings' "had an
     *  error" facet reads it instead of every exception event of the window. */
    hadException?: boolean;
    /** CVL-388 QA-122 (0407): this event is a non-internal page view whose path has a "/" — OR-latched. Recordings'
     *  "visited a page" filter answers "/" (every path) from it. */
    hadPageview?: boolean;
    /** CVL-388 QA-122 (0407): the non-empty paths of this write's non-internal page views (several when folded, B5),
     *  stored once per visit and path in session_paths — the rows Recordings' "visited a page" filter reads. */
    pagePaths?: string[];
  },
): Promise<{ created: boolean; entry: SessionEntry }> {
  const utm = input.utm ?? {};
  const repair = input.repairUtm ?? utm;
  const hasUtm = SESSION_UTM_KEYS.some((k) => typeof repair[k] === 'string');
  return driver.transaction(async (tx) => {
    // Seed-transition detection for the S1 repair pass: the row is locked so
    // a concurrent event of the same session can't race the NULL->value read.
    const before = await tx.query<{ started_at: string; entry_utm_source: string | null; entry_utm_medium: string | null; entry_utm_campaign: string | null; entry_utm_term: string | null; entry_utm_content: string | null }>(
      `SELECT to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS started_at, entry_utm_source, entry_utm_medium, entry_utm_campaign, entry_utm_term, entry_utm_content
       FROM sessions WHERE workspace_id = $1 AND session_id = $2 FOR UPDATE`,
      [input.workspaceId, input.sessionId],
    );
    // CVL-1016: this write's entry event is at or before the visit's first event (or opens the visit). Only then may it
    // fill an entry field, so only then may it seed the repair pass below. The upsert's ENTRY_FIRST is the same test.
    const entryAt = input.entryAt ?? input.at;
    const early = before.length === 0 || Date.parse(entryAt) <= Date.parse(before[0]!.started_at);
    const hadUtm = before.length > 0 && SESSION_UTM_KEYS.some((k) => before[0]![`entry_${k}` as keyof (typeof before)[0]] !== null);
    // RETURNING the entry attribution as it stands after this write, so ingest
    // can reuse it for the session's next event instead of reading it again (B4).
    // QA-122: the page paths go in with the visit's own write (p, a data-modifying CTE that runs unreferenced), so
    // they cost no round trip and, like the rest of sessionization, a failure never loses the event (ingest catches).
    const [entry] = await tx.query<SessionEntry>(
      `WITH p AS (INSERT INTO session_paths (workspace_id, session_id, path)
         SELECT $1, $2, x FROM unnest($30::text[]) x ON CONFLICT DO NOTHING)
       INSERT INTO sessions
         (workspace_id, session_id, visitor_id, started_at, last_at, entry_path, exit_path, entry_channel, entry_device,
          entry_utm_source, entry_utm_medium, entry_utm_campaign, entry_utm_term, entry_utm_content,
          entry_click_id, entry_click_id_kind, is_internal,
          event_count, engaged_ms, converted, crashed, entry_inherited,
          entry_channel_detail, entry_platform, entry_referring_domain, is_visit, country, city, likely_bot, had_exception, had_pageview,
          entry_browser, entry_os)
       VALUES ($1, $2, $3, $4, $4, $5, $5, $6, $7, $8, $9, $10, $11, $12, $16, $17, $18, $20, $13, $14, $15, $19,
               $21, $22, $23, $24, $25, $26, $27 AND NOT $14, $28, $29, $32, $33)
       ON CONFLICT (workspace_id, session_id) DO UPDATE SET
         last_at     = GREATEST(sessions.last_at, EXCLUDED.last_at),
         exit_path   = EXCLUDED.exit_path,
         ${ENTRY_FIRST(['entry_channel', 'entry_device', 'entry_browser', 'entry_os', ...SESSION_UTM_KEYS.map((k) => `entry_${k}`), 'entry_click_id', 'entry_click_id_kind'])},
         is_internal = sessions.is_internal OR EXCLUDED.is_internal,
         entry_inherited = sessions.entry_inherited OR (EXCLUDED.entry_inherited AND $31::timestamptz <= sessions.started_at),
         event_count = sessions.event_count + EXCLUDED.event_count,
         engaged_ms  = GREATEST(sessions.engaged_ms, EXCLUDED.engaged_ms),
         converted   = sessions.converted OR EXCLUDED.converted,
         crashed     = sessions.crashed OR EXCLUDED.crashed,
         entry_path  = CASE WHEN NOT sessions.is_visit AND EXCLUDED.is_visit THEN COALESCE(EXCLUDED.entry_path, sessions.entry_path) ELSE sessions.entry_path END,
         ${ENTRY_FIRST(['entry_channel_detail', 'entry_platform', 'entry_referring_domain'])},
         is_visit    = sessions.is_visit OR EXCLUDED.is_visit,
         country     = COALESCE(sessions.country, EXCLUDED.country),
         city        = COALESCE(sessions.city, EXCLUDED.city),
         -- CVL-1016 (owner 2026-11-25, "Paid visit always counts"): a visit that bought is never a likely bot.
         -- converted is set only by a purchase-stage event and latched above, so from the purchase's write on the
         -- visit stays un-flagged, whatever later events carry; the writer re-derives its day (DIRTY_DAYS_SQL).
         likely_bot  = (sessions.likely_bot OR EXCLUDED.likely_bot) AND NOT (sessions.converted OR EXCLUDED.converted),
         had_exception = sessions.had_exception OR EXCLUDED.had_exception,
         had_pageview = sessions.had_pageview OR EXCLUDED.had_pageview
       RETURNING entry_channel, entry_device,
                 entry_utm_source, entry_utm_medium, entry_utm_campaign, entry_utm_term, entry_utm_content, is_internal,
                 to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS started_at`,
      [
        input.workspaceId,
        input.sessionId,
        input.visitorRowId,
        input.at,
        input.path,
        input.channel,
        input.device,
        utm.utm_source ?? null,
        utm.utm_medium ?? null,
        utm.utm_campaign ?? null,
        utm.utm_term ?? null,
        utm.utm_content ?? null,
        Math.max(0, Math.round(input.engagedMs) || 0),
        input.converted,
        input.crashed,
        input.clickId ?? null,
        input.clickIdKind ?? null,
        input.isInternal ?? false,
        input.inherited ?? false,
        input.eventCount ?? 1,
        input.channelDetail ?? null,
        input.platform ?? null,
        input.referringDomain ?? null,
        input.isVisit ?? true,
        input.country ?? null,
        input.city ?? null,
        input.likelyBot ?? false,
        input.hadException ?? false,
        input.hadPageview ?? false,
        input.pagePaths ?? [],
        entryAt,
        browserFamily(input.browser),
        osFamily(input.os),
      ],
    );
    // Repair pass: the FIRST seed of entry UTM re-attributes the session's
    // already-stored UTM-sparse events in the same transaction, so a queued
    // conversion that arrived before its landing pageview is not permanently
    // sparse (PRD: arrival order and seed durability).
    if (!hadUtm && hasUtm && early) {
      await tx.exec(
        `UPDATE events_v2 SET
           utm_source   = COALESCE(utm_source,   $3),
           utm_medium   = COALESCE(utm_medium,   $4),
           utm_campaign = COALESCE(utm_campaign, $5),
           utm_term     = COALESCE(utm_term,     $6),
           utm_content  = COALESCE(utm_content,  $7)
         WHERE workspace_id = $1 AND session_id = $2
           AND (utm_source IS NULL OR utm_medium IS NULL OR utm_campaign IS NULL OR utm_term IS NULL OR utm_content IS NULL)`,
        [
          input.workspaceId,
          input.sessionId,
          repair.utm_source ?? null,
          repair.utm_medium ?? null,
          repair.utm_campaign ?? null,
          repair.utm_term ?? null,
          repair.utm_content ?? null,
        ],
      );
    }
    // The locked read above found no row: this event opened the session. Free
    // to report, and the once-per-session signal `tag-installed.ts` hangs on.
    return { created: before.length === 0, entry: entry! };
  });
}

/** A session row (read side / tests). */
export async function getSession(
  driver: PgDriver,
  workspaceId: string,
  sessionId: string,
): Promise<{
  event_count: number; engaged_ms: number; converted: boolean; crashed: boolean;
  entry_path: string | null; exit_path: string | null; entry_channel: string | null;
  entry_device: string | null;
  entry_utm_source: string | null; entry_utm_medium: string | null;
  entry_utm_campaign: string | null; entry_utm_term: string | null;
  entry_utm_content: string | null; is_internal: boolean; started_at: string;
} | null> {
  const rows = await driver.query<{
    event_count: number; engaged_ms: number; converted: boolean; crashed: boolean;
    entry_path: string | null; exit_path: string | null; entry_channel: string | null;
    entry_device: string | null;
    entry_utm_source: string | null; entry_utm_medium: string | null;
    entry_utm_campaign: string | null; entry_utm_term: string | null;
    entry_utm_content: string | null; is_internal: boolean; started_at: string;
  }>(
    `SELECT event_count, engaged_ms, converted, crashed, entry_path, exit_path, entry_channel, entry_device,
            entry_utm_source, entry_utm_medium, entry_utm_campaign, entry_utm_term, entry_utm_content, is_internal,
            to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS started_at
     FROM sessions WHERE workspace_id = $1 AND session_id = $2`,
    [workspaceId, sessionId],
  );
  return rows[0] ?? null;
}

/**
 * The visitor's most recent PRIOR session whose entry channel is non-direct
 * (mig 0044 — last-non-direct attribution inheritance).
 *
 * Safari ITP and in-app browsers strip referrer + UTMs on RETURN visits, so a
 * visitor acquired through a paid click re-enters days later looking
 * "direct". When a NEW session's first event carries no observed attribution,
 * ingest inherits THIS row's entry channel/UTMs/click id instead (90-day
 * window — GA4/Shopify parity). entry_device rides along in the row for
 * completeness but is NOT inherited: device is per-visit (a visitor may come
 * back on a different one), unlike the acquisition channel.
 */
export async function getLastNonDirectSessionEntry(
  driver: PgDriver,
  workspaceId: string,
  visitorRowId: string,
  beforeSessionId: string,
): Promise<{
  entry_channel: string; entry_device: string | null;
  entry_utm_source: string | null; entry_utm_medium: string | null;
  entry_utm_campaign: string | null; entry_utm_term: string | null;
  entry_utm_content: string | null;
  entry_click_id: string | null; entry_click_id_kind: string | null;
} | null> {
  const rows = await driver.query<{
    entry_channel: string; entry_device: string | null;
    entry_utm_source: string | null; entry_utm_medium: string | null;
    entry_utm_campaign: string | null; entry_utm_term: string | null;
    entry_utm_content: string | null;
    entry_click_id: string | null; entry_click_id_kind: string | null;
  }>(
    `SELECT entry_channel, entry_device,
            entry_utm_source, entry_utm_medium, entry_utm_campaign, entry_utm_term, entry_utm_content,
            entry_click_id, entry_click_id_kind
     FROM sessions
     WHERE workspace_id = $1 AND visitor_id = $2 AND session_id <> $3
       AND entry_channel IS NOT NULL AND entry_channel <> 'direct'
       AND started_at > now() - interval '90 days'
     ORDER BY started_at DESC
     LIMIT 1`,
    [workspaceId, visitorRowId, beforeSessionId],
  );
  return rows[0] ?? null;
}

/**
 * The three components the v1 issue fingerprint is built from. Ingest v2
 * (error-fingerprint.ts) replaced it and nothing regroups at read time any
 * more; the daily digest's new-issue detector still hashes with it.
 */
export interface IssueFingerprintParts {
  /** exception.type, defaulted. */
  type: string;
  /** exception.value with hex and digit runs collapsed, capped at 200 chars. */
  normalizedMessage: string;
  /** "fn (file:line)" of the top in-app frame, or null when there are none. */
  culprit: string | null;
}

/** The v1 fingerprint itself (see IssueFingerprintParts). */
export function issueFingerprint(parts: IssueFingerprintParts): string {
  return createHash('sha1')
    .update(`${parts.type}|${parts.normalizedMessage}|${parts.culprit || ''}`)
    .digest('hex')
    .slice(0, 16);
}

/**
 * Errors room (Ruling R9): a group that is NOT one of the site's problems is set aside — a set-aside
 * owner (`SET_ASIDE_OWNERS`) or status `ignored` (the classifier's or an owner's rule) — or merged into
 * another group, whose events count there instead. Own visits never reach `issue_groups` (Ruling R1).
 */
const SET_ASIDE = `(owner IN (${SET_ASIDE_OWNERS.map((o) => `'${o}'`).join(', ')}) OR status = 'ignored')`;
const NOT_THE_SITES = `(${SET_ASIDE} OR merged_into IS NOT NULL)`;

/**
 * Issues for a workspace, most-recent first (read side / issues list RPC), with the classifier's
 * `kind` and `owner` and the lifecycle `status` (Ruling R9), and who placed the owner — `owner_source`,
 * 'estimate' being our estimate (final review, item 7). `resolved` is kept for its readers but read off
 * the lifecycle `status` — nothing maintains the legacy column any more (item 10). `sitesProblemsOnly` leaves out every
 * group `NOT_THE_SITES` names; without it, every stored group is listed, as it always was.
 * `notYoursLast` (Q6-A, backlog 56) orders the platform's and apps' groups after the site's own, so
 * a reader paging through can list them as their own section.
 */
export async function listIssues(
  driver: PgDriver,
  workspaceId: string,
  limit = 50,
  opts: {
    sitesProblemsOnly?: boolean; offset?: number; seenFrom?: string | null; seenTo?: string | null; notYoursLast?: boolean;
  } = {},
): Promise<Array<{
  fingerprint: string; title: string; culprit: string | null; level: string | null;
  first_seen: string; last_seen: string; event_count: number; resolved: boolean;
  kind: string; owner: string; owner_source: string; status: string; has_stack: boolean | null;
}>> {
  // MCP/API backlog 7 / 56: an offset to page with, and an optional window —
  // a group counts in it when it was seen at any point inside it.
  // CVL-516 (flag on): a group only likely bots hit is left out, as the room leaves it (error-bots.ts; off, the old statement).
  const bots = notBotOnlyGroups('issue_groups');
  const rows = await driver.query<{
    fingerprint: string; title: string; culprit: string | null; level: string | null;
    first_seen: string; last_seen: string; event_count: number; resolved: boolean;
    kind: string; owner: string; owner_source: string; status: string; has_stack: boolean | null;
  }>(
    `${bots.with}SELECT fingerprint, title, culprit, level,
            to_char(first_seen AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS first_seen,
            to_char(last_seen  AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_seen,
            event_count, (status = 'resolved') AS resolved, kind, owner, owner_source, status, has_stack
     FROM issue_groups${bots.join} WHERE workspace_id = $1${opts.sitesProblemsOnly ? ` AND NOT ${NOT_THE_SITES}` : ''}
       AND ($4::timestamptz IS NULL OR last_seen >= $4::timestamptz)
       AND ($5::timestamptz IS NULL OR first_seen <= $5::timestamptz)${bots.where}
     ORDER BY ${opts.notYoursLast ? `${APP_MAKER_SQL}, ` : ''}last_seen DESC, fingerprint ASC
     LIMIT $2 OFFSET $3`,
    [workspaceId, limit, opts.offset ?? 0, opts.seenFrom ?? null, opts.seenTo ?? null],
  );
  // The stored value is internal (owner ruling 2026-10-14): every reader of this list is outside.
  return rows.map((r) => ({ ...r, owner_source: publicOwnerSource(r.owner_source) }));
}

/**
 * How many people (distinct visitors) hit each listed group, all time — a merged-away group counts into the
 * group it was merged into, one hop, as ingest counts it; internal traffic and own visits never count (an own
 * visit is stamped 'own:' || fingerprint and joins no group). MCP usability story 11: the skills say pick an
 * error by the people it hits, and the list carried no such number.
 */
/**
 * What each group cost, all time (internal traffic left out): people (distinct visitors), visits (distinct sessions)
 * and buying_page_visits, visits in which it fired on a page where people buy or get in touch (error-lane.ts
 * MONEY_TYPES, a trusted page type, or a cart/checkout path: the room's "N on a buying page", CVL-388 S20-2).
 */
export async function issueImpact(
  driver: PgDriver, workspaceId: string, fingerprints: readonly string[],
): Promise<Map<string, { people: number; visits: number; buying_page_visits: number }>> {
  if (fingerprints.length === 0) return new Map();
  // CVL-516: likely-bot visits left out, as the room counts (error-bots.ts; off, the old statement).
  const bots = notBotVisit('e');
  const rows = await driver.query<{ fingerprint: string; people: number; visits: number; buying: number }>(
    // [removed when published: a note that named a real site or a private business detail]
    // error events, 11.3 s → see the PR). The events are reduced to distinct (group, visitor, visit, path) first.
    `WITH ev AS MATERIALIZED (
       SELECT DISTINCT coalesce(g.merged_into, g.fingerprint) AS fp, e.visitor_id, e.session_id, e.path
         FROM issue_groups g
         JOIN events_v2 e ON e.workspace_id = g.workspace_id AND e.issue_fingerprint = g.fingerprint AND NOT e.is_internal${bots.join}
        WHERE g.workspace_id = $1 AND (g.fingerprint = ANY($2::text[]) OR g.merged_into = ANY($2::text[]))${bots.where}),
     money AS (
       SELECT p.path FROM (SELECT DISTINCT path FROM ev WHERE path IS NOT NULL) p
         LEFT JOIN page_types pt ON pt.workspace_id = $1 AND pt.path_key = cvl_page_path_key(p.path)
        WHERE (CASE WHEN pt.status = 'confirmed' OR (pt.status = 'estimated' AND pt.platform_certain IS TRUE) THEN pt.type END)
                IN (${MONEY_TYPES.map((t) => `'${t}'`).join(', ')})
           OR p.path ~ '(^|/)(cart|checkouts?)(/|$)')
     SELECT ev.fp AS fingerprint, count(DISTINCT ev.visitor_id)::int AS people, count(DISTINCT ev.session_id)::int AS visits,
            count(DISTINCT ev.session_id) FILTER (WHERE m.path IS NOT NULL)::int AS buying
       FROM ev LEFT JOIN (SELECT DISTINCT path FROM money) m ON m.path = ev.path
      GROUP BY 1`,
    [workspaceId, fingerprints],
  );
  return new Map(rows.map((r) => [r.fingerprint, { people: r.people, visits: r.visits, buying_page_visits: r.buying }]));
}

/** How many stored groups standing on their own are set aside — said beside a list that leaves them out. */
export async function countSetAsideIssues(driver: PgDriver, workspaceId: string): Promise<number> {
  const rows = await driver.query<{ n: number }>(
    // CVL-513(b): our own tag's failures are not the site's, set aside or not.
    `SELECT count(*)::int AS n FROM issue_groups WHERE workspace_id = $1 AND merged_into IS NULL AND ${SET_ASIDE} AND owner <> 'ours'`,
    [workspaceId],
  );
  return rows[0]?.n ?? 0;
}

/**
 * Session rollup for the read RPC (docs/STORAGE.md slice 4): totals,
 * conversion, crash-free rate, engagement, and a per-channel breakdown.
 * Computed on demand (fine at current volume; promote to a materialized
 * view / scheduled rollup for scale).
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * A RATE OVER ZERO SESSIONS IS NULL, NOT ONE. AN AVERAGE OVER NO ROWS IS NULL,
 * NOT ZERO.
 * ─────────────────────────────────────────────────────────────────────────────
 * Both of these used to be a constant. `crash_free_rate` fell through a ternary
 * to the literal `1`, and `avg_engaged_ms` to a `COALESCE(..., 0)` — so a
 * workspace whose tag was never installed, or whose tag stopped sending, was
 * published to the owner's agent as `{"sessions":0,"crash_free_rate":1}`:
 * *"100% of your sessions are crash-free"*, measured, about a site we have
 * never heard from.
 *
 * `engaged_ms` is `integer not null default 0` (0010_sessions.sql), so
 * `avg(engaged_ms)` is NULL in exactly one circumstance — there are no rows.
 * The COALESCE therefore converted only the missing case into a reading, which
 * is the whole of §6.4's "missing is not zero" in one function call.
 *
 * The narration of the nulls belongs to the caller, in the same breath as the
 * number (`apps/mcp-server/lib/tools/data.ts`). This function's job is to
 * refuse to invent one.
 */
export async function sessionSummary(
  driver: PgDriver,
  workspaceId: string,
  window: { from: string | null; to: string | null } = { from: null, to: null },
): Promise<{
  sessions: number; converted: number; crashed: number; crash_free_rate: number | null;
  avg_engaged_ms: number | null; engaged_ms_median: number | null;
  by_channel: Array<{ channel: string; sessions: number; converted: number }>;
  not_a_visit_sessions: number;
}> {
  // MCP/API backlog 101 / 73 (2026-10-10): an optional window on started_at, so
  // the channel split can be read for a chosen range; internal traffic left out
  // like every other report; and the MEDIAN engaged time beside the mean — the
  // statistic cvl_kpi publishes — over sessions that reported any (engaged_ms
  // defaults to 0, which is no reading).
  // CVL-340: visits only; background-only sessions are counted apart (not_a_visit_sessions).
  // CVL-388 S5 (R-S5-B01): and not likely bots — Home's visit (HOME_VISIT), the visits the sources rows count.
  const window_ = `workspace_id = $1 AND NOT is_internal
       AND ($2::timestamptz IS NULL OR started_at >= $2::timestamptz)
       AND ($3::timestamptz IS NULL OR started_at <= $3::timestamptz)`;
  const scope = `${window_} AND is_visit AND NOT likely_bot`;
  const params = [workspaceId, window.from, window.to];
  const totals = (
    await driver.query<{ sessions: number; converted: number; crashed: number; avg_engaged_ms: number | null; engaged_ms_median: number | null }>(
      `SELECT count(*)::int AS sessions,
              count(*) FILTER (WHERE converted)::int AS converted,
              count(*) FILTER (WHERE crashed)::int AS crashed,
              round(avg(engaged_ms))::int AS avg_engaged_ms,
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY engaged_ms) FILTER (WHERE engaged_ms > 0))::int AS engaged_ms_median
       FROM sessions WHERE ${scope}`,
      params,
    )
  )[0]!;
  const by_channel = await driver.query<{ channel: string; sessions: number; converted: number }>(
    `SELECT COALESCE(${SESSION_CHANNEL}, 'unknown') AS channel,
            count(*)::int AS sessions,
            count(*) FILTER (WHERE converted)::int AS converted
     FROM sessions WHERE ${scope}
     GROUP BY 1 ORDER BY 2 DESC, 1 ASC`,
    params,
  );
  const crash_free_rate =
    totals.sessions === 0
      ? null
      : Math.round(((totals.sessions - totals.crashed) / totals.sessions) * 1000) / 1000;
  const notVisit = await driver.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM sessions WHERE ${window_} AND NOT is_visit`,
    params,
  );
  return { ...totals, crash_free_rate, by_channel, not_a_visit_sessions: notVisit[0]?.n ?? 0 };
}
