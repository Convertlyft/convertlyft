import type { PgDriver } from './driver';
import { STORED_CHANNEL } from '../../../apps/web/channel-sql.mjs';

/**
 * CVL-182 — a sessions search that takes parameters.
 *
 * `GET /api/sessions-summary` takes none at all: it returns one rollup of every
 * session a workspace has ever had. So an agent asked "which sessions on the
 * pricing page crashed last week" had a totals endpoint, a per-session timeline
 * keyed by an id it had no way to learn, and nothing in between. The id was the
 * gap — the same missing-producer shape `cvl_funnels_list` closed for funnels.
 *
 * THE FILTERS ARE A CLOSED SET, and that is the point rather than a limitation.
 * An unsupported argument is REFUSED by name (`cvl_sessions_search`'s own
 * criterion), which cannot be done against an open filter language: a caller
 * that misspells `chanel` must be told, not quietly served every session.
 *
 * IT CAPS AND DOES NOT PAGINATE, like every other collection on this door, so
 * `total` and `truncated` are the only way to tell a cut list from a whole one.
 * `total` is the count of everything that MATCHED, taken in the same statement
 * as the page, so the two can never describe different filters.
 */

/**
 * CVL-484 (owner decision 2026-10-26, "Only this visit"; CVL_CHANNEL_THIS_VISIT): a visit's channel as Home and
 * Traffic count it (apps/web/channel-sql.mjs STORED_CHANNEL; the bare column when the flag is off).
 */
export const SESSION_CHANNEL: string = STORED_CHANNEL;

export const SESSION_SEARCH_FILTERS = [
  'path',
  'channel',
  'device',
  'converted',
  'crashed',
  'from',
  'to',
  'limit',
] as const;

export type SessionSearchFilter = (typeof SESSION_SEARCH_FILTERS)[number];

export interface SessionSearchInput {
  /** Substring of the entry OR exit path. Case-insensitive. */
  path?: string;
  /** Exact `entry_channel` — 'paid', 'organic_search', 'direct', … */
  channel?: string;
  /** Exact `entry_device`. */
  device?: string;
  converted?: boolean;
  crashed?: boolean;
  /** ISO timestamps against `started_at`. `to` defaults to now, not unbounded. */
  from?: string;
  to?: string;
  limit?: number;
}

export interface SessionSearchRow {
  session_id: string;
  started_at: string;
  last_at: string | null;
  entry_path: string | null;
  exit_path: string | null;
  entry_channel: string | null;
  entry_device: string | null;
  event_count: number;
  engaged_ms: number;
  converted: boolean;
  crashed: boolean;
}

/** The cap. Named, because `truncated` is meaningless without it. */
export const SESSION_SEARCH_LIMIT = 50;

export interface SessionSearchResult {
  sessions: SessionSearchRow[];
  /** Every session that matched, not just the ones returned. */
  total: number;
  truncated: boolean;
  limit: number;
}

export async function searchSessions(
  driver: PgDriver,
  workspaceId: string,
  input: SessionSearchInput = {},
): Promise<SessionSearchResult> {
  const where: string[] = ['workspace_id = $1', 'is_internal = false'];
  // CVL-503: with CVL_RECORDINGS_HOME_VISIT on (apps/web/rollup-flag.mjs), the visits Home and Recordings count
  // (sessions-sql.mjs WINDOW), so the totals agree.
  if (process.env.CVL_RECORDINGS_HOME_VISIT === '1') where.push('is_visit', 'NOT likely_bot');
  const params: unknown[] = [workspaceId];
  const bind = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };

  if (input.path) {
    // Entry OR exit: "sessions that touched /pricing" is the question, and a
    // visitor who landed elsewhere and left from there touched it.
    const p = bind(`%${input.path}%`);
    where.push(`(entry_path ILIKE ${p} OR exit_path ILIKE ${p})`);
  }
  if (input.channel) where.push(`${SESSION_CHANNEL} = ${bind(input.channel)}`);
  if (input.device) where.push(`entry_device = ${bind(input.device)}`);
  if (input.converted !== undefined) where.push(`converted = ${bind(input.converted)}`);
  if (input.crashed !== undefined) where.push(`crashed = ${bind(input.crashed)}`);
  if (input.from) where.push(`started_at >= ${bind(input.from)}::timestamptz`);
  // The window ends at now unless the caller says otherwise. HERE, not in the
  // routes: both doors read this one implementation, so an omitted `to` cannot
  // mean "now" on one and "unbounded" on the other — ingest's skew clamp admits
  // sessions up to five minutes ahead, and only a bounded default keeps the two
  // doors giving one answer about them.
  where.push(`started_at <= ${bind(input.to ?? new Date().toISOString())}::timestamptz`);

  const limit = Math.max(1, Math.min(input.limit ?? SESSION_SEARCH_LIMIT, SESSION_SEARCH_LIMIT));
  const clause = where.join(' AND ');

  // ONE statement, so `total` and the page cannot describe different filters —
  // two round trips would let a session arrive between them and make a count
  // disagree with the rows under it.
  const rows = await driver.query<SessionSearchRow & { total: string }>(
    `SELECT session_id, started_at, last_at, entry_path, exit_path, ${SESSION_CHANNEL} AS entry_channel, entry_device,
            event_count, engaged_ms, converted, crashed,
            count(*) OVER ()::text AS total
       FROM sessions
      WHERE ${clause}
      ORDER BY started_at DESC
      LIMIT ${limit}`,
    params,
  );

  const total = rows.length > 0 ? Number(rows[0]!.total) : 0;
  return {
    sessions: rows.map(({ total: _total, ...row }) => row),
    total,
    truncated: total > rows.length,
    limit,
  };
}
