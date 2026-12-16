import type { PgDriver } from './driver';
import { NEW_ISSUE_WINDOW_HOURS, type NewIssueFinding } from './digest';
import { notBotVisit } from './error-bots';

/**
 * Review of #1864 r3 (CVL-516, flag on): an error a bot found first is mailed as new on the day a PERSON first hits it,
 * if that is within this many days of its first sighting.
 */
const NEW_FOR_PEOPLE_LOOKBACK_DAYS = 7;

/**
 * CVL-74 / S11 — errors that are new this morning.
 *
 * One of the detectors `digest-detectors.ts` runs. Read-only and
 * side-effect free like the rest of them.
 */

/**
 * Issue groups first seen inside the last `NEW_ISSUE_WINDOW_HOURS`.
 *
 * `issue_groups` is the authoritative, untruncated list — the selection is
 * made there, never from a capped array of rendered issues. The per-issue
 * people/events counts are then read from the error EVENTS of the SAME window
 * that carry the SAME fingerprint ingest stored on them (`issue_fingerprint`),
 * so the count can never describe a different population from the selection.
 * An issue with nothing to count reports null rather than zero.
 *
 * ONLY THE SITE'S OWN PROBLEMS (Errors room, Ruling R9): an issue the
 * classifier placed in the owner's own code, not set aside, not merged into
 * another. And only the people it hit: an own visit is stamped
 * 'own:' || fingerprint (Ruling R1) and never matches, nor does an internal
 * event.
 *
 * Resolved groups are excluded: an issue the owner fixed and closed during its
 * own 24 hours would otherwise come back on the next run still telling them to
 * mark it resolved.
 *
 * `asOf` is the window's END, and it is NOT always the instant the job ran —
 * `computeDigest` hands a backfill the end of the day it reports on, so a
 * `--date=` run cannot file errors first seen weeks after that morning.
 */
export async function newIssues(
  db: PgDriver,
  workspaceId: string,
  asOf: string,
): Promise<NewIssueFinding[]> {
  const since = new Date(Date.parse(asOf) - NEW_ISSUE_WINDOW_HOURS * 3_600_000).toISOString();
  // CVL-516: likely-bot visits left out, as the room counts (error-bots.ts; off, the old statements).
  const bots = notBotVisit('e', { startedFrom: "$2::timestamptz - interval '1 day'" });
  const groups = bots.join ? await newForPeople(db, workspaceId, since, asOf, bots.join) : await db.query<{ fingerprint: string; title: string }>(
    `SELECT fingerprint, title
     FROM issue_groups
     WHERE workspace_id = $1 AND first_seen > $2::timestamptz AND first_seen <= $3::timestamptz
       AND owner = 'yours' AND status NOT IN ('ignored', 'resolved') AND merged_into IS NULL
     ORDER BY first_seen DESC, fingerprint ASC`,
    [workspaceId, since, asOf],
  );
  if (groups.length === 0) return [];

  const occurrences = await db.query<{
    fingerprint: string;
    path: string | null;
    people: number;
    events: number;
  }>(
    `SELECT e.issue_fingerprint AS fingerprint,
            mode() WITHIN GROUP (ORDER BY e.path) AS path,
            COUNT(DISTINCT e.visitor_id)::int AS people,
            COUNT(*)::int AS events
     FROM events_v2 e${bots.join}
     WHERE e.workspace_id = $1
       AND e.issue_fingerprint = ANY($4::text[])
       AND e.is_internal = false
       AND e.received_at > $2::timestamptz AND e.received_at <= $3::timestamptz${bots.where}
     GROUP BY 1`,
    [workspaceId, since, asOf, groups.map((g) => g.fingerprint)],
  );
  const counted = new Map(occurrences.map((row) => [row.fingerprint, row]));
  return groups.map((group) => {
    const seen = counted.get(group.fingerprint);
    return {
      type: 'new_issue',
      fingerprint: group.fingerprint,
      title: group.title,
      path: seen?.path ?? null,
      people: seen ? seen.people : null,
      events: seen ? seen.events : null,
      window_end: asOf,
    };
  });
}

/**
 * CVL-516 (flag on; reviews of #1864 r2 and r3): the new groups as a person first met them. A group first seen in the
 * last NEW_FOR_PEOPLE_LOOKBACK_DAYS is new when the first occurrence from a visit that is not a likely bot was received
 * in (since, asOf]: one only bots hit is not mailed or alerted, and one a bot found first is new on a person's first hit.
 * A group with no stored occurrence in that span is judged by its own first_seen, as with the flag off.
 */
async function newForPeople(
  db: PgDriver, workspaceId: string, since: string, asOf: string, join: string,
): Promise<Array<{ fingerprint: string; title: string }>> {
  const from = new Date(Date.parse(asOf) - NEW_FOR_PEOPLE_LOOKBACK_DAYS * 86_400_000).toISOString();
  const candidates = await db.query<{ fingerprint: string; title: string; first_seen: number }>(
    `SELECT fingerprint, title, extract(epoch FROM first_seen)::float8 AS first_seen
     FROM issue_groups
     WHERE workspace_id = $1 AND first_seen > $2::timestamptz AND first_seen <= $3::timestamptz
       AND owner = 'yours' AND status NOT IN ('ignored', 'resolved') AND merged_into IS NULL
     ORDER BY first_seen DESC, fingerprint ASC`,
    [workspaceId, from, asOf],
  );
  if (candidates.length === 0) return [];
  const seen = new Map((await db.query<{ fingerprint: string; first_person: number | null }>(
    `SELECT e.issue_fingerprint AS fingerprint,
            extract(epoch FROM min(e.received_at) FILTER (WHERE NOT coalesce(bs.likely_bot, false)))::float8 AS first_person
     FROM events_v2 e${join}
     WHERE e.workspace_id = $1 AND e.issue_fingerprint = ANY($4::text[]) AND e.is_internal = false
       AND e.received_at > $2::timestamptz AND e.received_at <= $3::timestamptz
     GROUP BY 1`,
    [workspaceId, from, asOf, candidates.map((g) => g.fingerprint)],
  )).map((row) => [row.fingerprint, row.first_person]));
  const after = Date.parse(since) / 1000;
  return candidates
    .filter((g) => (seen.has(g.fingerprint) ? (seen.get(g.fingerprint) ?? -Infinity) > after : g.first_seen > after))
    .map(({ fingerprint, title }) => ({ fingerprint, title }));
}
