import { getDb } from '@convertlyft/db';
import { EVENT_COUNT_CAP } from '../../../../packages/db/src/onboarding';
import { replayStatus, type ReplayStatus } from '../../../../packages/db/src/replay-status';
import {
  INSTALL_NEVER, INSTALL_NEVER_DETAIL, INSTALL_OWN_VISITS, INSTALL_OWN_VISITS_DETAIL, INSTALL_SILENT, INSTALL_SILENT_DETAIL,
  installLine, tagStateOf, type TagState,
} from '../../../../packages/db/src/install-copy';

/**
 * CVL-188 — "is the tag actually working?", answered from our own ingest.
 *
 * THE ONE FAILURE THIS IS WRITTEN AGAINST. An agent installs the tag, sees no
 * numbers, and re-pastes it. The tag was never the problem: nobody opened the
 * site, or every visit so far was a crawler, or it went into one page template
 * instead of the shared head. A boolean cannot separate those, so this returns
 * a REASON and the counts it was derived from, and the reason is what the
 * prompts branch on.
 *
 * `installed` IS TRUE FOR A BOT-FILTERED SITE, and that is the whole
 * mitigation the ticket names. A `bot_filtered` event is the tracker reporting
 * its own drop: the script was fetched, parsed and executed, and it chose not
 * to count the visit. Answering `{installed: false}` there would tell an agent
 * to go and fix a tag that is working — and `installed` is the first field it
 * reads. So the boolean says the tag ran, `reason` says what is arriving, and
 * `detail` says it in words in the same payload rather than only in the
 * server's `instructions`, which clients truncate and compact away.
 *
 * WHY THE QUERY IS HERE AND NOT IN `packages/db`. That package's barrel is a
 * serialised shared file under this repo's lane contract and a new module there
 * needs it; this read exists for one MCP tool and nothing else calls it. There
 * is precedent for a scoped read living beside its caller (`digest-email.ts`
 * :384, and `app/api/operator/run/route.ts`'s `scheduledWorkspace`). If a
 * second caller ever appears, that is the moment it moves — recorded on
 * CVL-188 rather than left implied.
 */

export type InstallReason =
  | 'no_request_seen'
  | 'bot_filtered_only'
  | 'single_path_only'
  | 'events_arriving_normally';

/**
 * The two reasons the ticket lists that this build does NOT return, each with
 * the measurement that is missing rather than a promise to add it.
 *
 * These ship IN the payload. A list of six reasons where two are silently
 * absent reads to an agent as "the other four are exhaustive", and it will then
 * assert a diagnosis this tool never made.
 */
export const REASONS_NOT_DERIVABLE = [
  {
    reason: 'key_unknown',
    why:
      'A request carrying a key we cannot map is refused by ingest with a 401 before anything is written, and no rejected-request log exists. It is also unattributable in principle: an unknown key names no workspace, so even a log of refusals could not be joined to the workspace asking this question — only guessed at from the request Origin.',
  },
  {
    reason: 'duplicate_install',
    why:
      'A second copy of the tag on the same page is a full no-op — the tracker returns before it sends anything and warns in the browser console only. So there is nothing to double-count and no server-side evidence either way. The reason is undiagnosable rather than merely unlogged.',
  },
] as const;

export interface InstallVerdict {
  evidence: 'measured';
  workspace_id: string;
  /** The tag was fetched, parsed and executed on a real page load. NOT "the
   *  numbers look right" — a bot-filtered site is `true` here. */
  installed: boolean;
  reason: InstallReason;
  /** CVL-500: the dashboard's three states (tagState), from the same helper. own_visits_only = the tag
   *  works and only the owner's own visits have arrived so far. */
  state: TagState;
  detail: string;
  counts: {
    events_total: number;
    bot_filtered: number;
    /** Events that were not the bot sentinel. Until 2026-10-10 this number was
     *  published as `real_visits` (MCP/API backlog 73). */
    real_events: number;
    /* [removed when published: a note that named a real site or a private business detail] */
    events_capped: boolean;
    /** VISITS: distinct sessions among those events; "1,000+" past VISITS_CAP (CVL-623). */
    real_visits: number | string;
    /** 0, 1 or "2+" (CVL-623): the verdict needs no more. */
    distinct_paths: number | string;
    /** How many distinct people those visits came from. THE FACT THAT
     *  QUALIFIES `distinct_paths`: one path from one person is a site with one
     *  visit so far, one path from forty is a tag in the wrong place, and the
     *  reason word alone cannot tell them apart. Exact while real_visits is, else a floor: "N+" (CVL-623). */
    distinct_visitors: number | string;
    /** Of `real_visits` (sessions), how many came from the owner's own logged-in session
     *  on the site or from our hosted practice page. Reported rather than
     * [removed when published: a note that named a real site or a private business detail]
     *  blocker list asks for, so dropping it would break the happy path. */
    internal_visits: number;
  };
  last_event_at: string | null;
  /** Whether visits are being recorded (backlog 75). */
  replays?: ReplayStatus;
  /** Static, so present only under `verbose: true` (backlog 15). */
  reasons_not_derivable?: typeof REASONS_NOT_DERIVABLE;
}

interface InstallCounts {
  events_total: number;
  bot_filtered: number;
  real_events: number;
  events_capped: boolean;
  real_visits: number | string;
  distinct_paths: number | string;
  distinct_visitors: number | string;
  internal_visits: number;
  last_event_at: string | null;
  /** CVL-500: events not marked as the owner's own (bot reports included), ever and in the last day: 1 when any (CVL-623). */
  visitor_events: number;
  visitor_events_24h: number;
  /** CVL-500: the owner's own visits — internal PAGEVIEWS ON THE SITE'S OWN HOST (www. aside), ever and in
   *  the last day. Not sessions: a session-less event counts, as in the dashboard's query (core.ts). Not a
   *  /try practice visit: ingest marks those internal too, and they ran on our page, not the owner's site. */
  own_events: number;
  own_events_24h: number;
}

/** CVL-500: the event's page host is the workspace's site host or one of its subdomains, `www.` aside — the
 *  dashboard's rule (INSTALL_VERIFY_SQL, apps/web/live-sql.mjs). No address saved, no own visit. */
const SITE_HOST = `(SELECT regexp_replace(lower(substring(
       CASE WHEN btrim(site_url) ~* '^[a-z][a-z0-9+.-]*://' THEN btrim(site_url) ELSE 'https://' || btrim(site_url) END
       FROM '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:@]+)')), '^www[.]', '') FROM workspaces WHERE id = $1)`;
const OWN_SITE_PAGE = `right('.' || regexp_replace(lower(substring(properties->>'url' from '^[A-Za-z][A-Za-z0-9+.-]*://(?:[^/?#@]*@)?([^/?#:@]+)')), '^www[.]', ''),
  length(${SITE_HOST}) + 1) = '.' || ${SITE_HOST}`;
/** CVL-500: the last day as the dashboard reads it — occurred in it AND received in it (5 minutes of clock slack). */
const LAST_DAY = `occurred_at > now() - interval '24 hours' AND received_at > now() - interval '24 hours' - interval '5 minutes'`;

/** CVL-623 (owner, option (c), 2026-10-30): visits and visitors are counted up to this many, then read "1,000+". */
export const VISITS_CAP = 1000;
const CAPPED = '1,000+';

/**
 * CVL-623 (owner, option (c), 2026-10-30): one walk over every event of a site with three count(DISTINCT …) took up
 * [removed when published: a note that named a real site or a private business detail]
 * an index that lets it stop early:
 *   - bot_filtered stays exact (an index count); real_events counts up to EVENT_COUNT_CAP and events_total is their sum
 *     (CVL-863 C3: both floors past the cap, counts.events_capped);
 *   - real_visits: distinct sessions, walked one index probe each up to VISITS_CAP ((workspace_id, session_id)), then
 *     "1,000+" (exactly 1,000 reads "1,000+" too: 1,000 or more);
 *   - distinct_visitors: the people behind those visits — exact while the visits are, else a floor ("N+" or "1,000+");
 *   - distinct_paths: 0, 1 or "2+" (the lowest path, then whether any other exists: (workspace_id, path));
 *   - internal_visits stays exact (0517's (workspace_id, session_id) where is_internal);
 *   - last_event_at: the newest event received in the last 2 days, else the newest ever (exact unless an event's own
 *     clock ran 2 days ahead); the four CVL-500 flags are existence reads.
 * [removed when published: a note that named a real site or a private business detail]
 * pays that once a call. Add an (workspace_id, occurred_at) index if one shows up slow.
 */
export async function readInstallCounts(workspaceId: string): Promise<InstallCounts> {
  const db = (await getDb()).rawDriver();
  const [r] = await db.query<{
    real_seen: number; bot_filtered: number; visits: number; visitors: number; paths: number; internal_visits: number;
    last_event_at: string | null; visitors_ever: boolean; visitors_day: boolean; own_ever: boolean; own_day: boolean;
  }>(
    // The visits are walked one session id at a time, each the next one up in the (workspace_id, session_id) index
    // (a loose index scan): DISTINCT … LIMIT is planned as a hash over every event and never stops early.
    `WITH RECURSIVE walk AS (
       SELECT 1 AS n, (SELECT session_id FROM events_v2 WHERE workspace_id = $1 AND event_key <> 'bot_filtered'
                         AND session_id IS NOT NULL ORDER BY session_id LIMIT 1) AS session_id
       UNION ALL
       SELECT w.n + 1, (SELECT e.session_id FROM events_v2 e WHERE e.workspace_id = $1 AND e.event_key <> 'bot_filtered'
                          AND e.session_id > w.session_id ORDER BY e.session_id LIMIT 1)
         FROM walk w WHERE w.session_id IS NOT NULL AND w.n < ${VISITS_CAP}),
     sessions AS (SELECT session_id FROM walk WHERE session_id IS NOT NULL),
     first_path AS (
       SELECT min(path) AS path FROM events_v2 WHERE workspace_id = $1 AND event_key <> 'bot_filtered')
     SELECT (SELECT count(*) FROM (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND event_key <> 'bot_filtered'
               LIMIT ${EVENT_COUNT_CAP + 1}) r)::int AS real_seen,
            (SELECT count(*) FROM events_v2 WHERE workspace_id = $1 AND event_key = 'bot_filtered')::int AS bot_filtered,
            (SELECT count(*) FROM sessions)::int AS visits,
            (SELECT count(DISTINCT visitor_id) FROM events_v2
              WHERE workspace_id = $1 AND event_key <> 'bot_filtered' AND session_id IN (SELECT session_id FROM sessions))::int AS visitors,
            CASE WHEN (SELECT path FROM first_path) IS NULL THEN 0
                 WHEN EXISTS (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND event_key <> 'bot_filtered'
                               AND path > (SELECT path FROM first_path)) THEN 2 ELSE 1 END AS paths,
            (SELECT count(DISTINCT session_id) FROM events_v2
              WHERE workspace_id = $1 AND is_internal AND event_key <> 'bot_filtered')::int AS internal_visits,
            to_char(coalesce(
              (SELECT max(occurred_at) FROM events_v2 WHERE workspace_id = $1 AND received_at > now() - interval '2 days'),
              (SELECT max(occurred_at) FROM events_v2 WHERE workspace_id = $1)) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS last_event_at,
            EXISTS (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND NOT is_internal) AS visitors_ever,
            EXISTS (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND NOT is_internal AND ${LAST_DAY}) AS visitors_day,
            EXISTS (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND is_internal AND event_key = 'pageview' AND ${OWN_SITE_PAGE}) AS own_ever,
            EXISTS (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND is_internal AND event_key = 'pageview' AND ${OWN_SITE_PAGE}
                      AND ${LAST_DAY}) AS own_day`,
    [workspaceId],
  );
  const capped = (r?.visits ?? 0) >= VISITS_CAP;
  const visitors = r?.visitors ?? 0;
  // [removed when published: a note that named a real site or a private business detail]
  // the bot reports stay exact. Capped, events_total and real_events are floors, which the verdict's "is it 0" keeps.
  const real = Math.min(r?.real_seen ?? 0, EVENT_COUNT_CAP);
  return {
    events_total: real + (r?.bot_filtered ?? 0),
    bot_filtered: r?.bot_filtered ?? 0,
    real_events: real,
    events_capped: (r?.real_seen ?? 0) > EVENT_COUNT_CAP,
    real_visits: capped ? CAPPED : (r?.visits ?? 0),
    distinct_paths: r?.paths === 2 ? '2+' : (r?.paths ?? 0),
    distinct_visitors: visitors >= VISITS_CAP ? CAPPED : capped ? `${visitors}+` : visitors,
    internal_visits: r?.internal_visits ?? 0,
    last_event_at: r?.last_event_at ?? null,
    visitor_events: r?.visitors_ever ? 1 : 0,
    visitor_events_24h: r?.visitors_day ? 1 : 0,
    own_events: r?.own_ever ? 1 : 0,
    own_events_24h: r?.own_day ? 1 : 0,
  };
}

/**
 * The derivation, separated from the read so every branch is reachable from a
 * plain object in a test rather than only from a database in a given state.
 *
 * ALL-TIME, never windowed, matching `liveCheckState`: an install that was
 * confirmed once cannot become uninstalled because nobody visited this week.
 * "Nothing recently" is a traffic question and this tool does not answer it —
 * `last_event_at` is returned so the caller can ask it without us guessing.
 */
export function deriveInstallVerdict(
  workspaceId: string,
  counts: InstallCounts,
  opts: { verbose?: boolean; replays?: ReplayStatus } = {},
): InstallVerdict {
  const v = diagnose(workspaceId, counts, opts);
  // CVL-500 follow-up (#1661 review): `installed` and the words follow the state, so this door never says silent or
  // never beside `installed: true` and "Nothing to fix". Only a sending tag keeps the traffic diagnosis below; the
  // other three say what the dashboard says, from the same module.
  if (v.state === 'silent') return { ...v, installed: false, detail: installLine(INSTALL_SILENT, INSTALL_SILENT_DETAIL) };
  if (v.state === 'never') return { ...v, installed: false, detail: v.reason === 'no_request_seen' ? v.detail : installLine(INSTALL_NEVER, INSTALL_NEVER_DETAIL) };
  if (v.state === 'own_visits_only') return { ...v, installed: true, detail: installLine(INSTALL_OWN_VISITS, INSTALL_OWN_VISITS_DETAIL) };
  return v;
}

function diagnose(
  workspaceId: string,
  counts: InstallCounts,
  opts: { verbose?: boolean; replays?: ReplayStatus },
): InstallVerdict {
  // CVL-500: the dashboard's state, decided by events (visitors' and own-site pageviews), with the same
  // freshness rule — own_visits_only is the owner's own visit on the site in the last day.
  const state = tagStateOf({
    visitorsLastDay: (counts.visitor_events_24h ?? 0) > 0,
    visitorsEver: (counts.visitor_events ?? 0) > 0,
    ownLastDay: (counts.own_events_24h ?? 0) > 0,
    ownEver: (counts.own_events ?? 0) > 0,
  });
  const base = {
    evidence: 'measured' as const,
    workspace_id: workspaceId,
    state,
    counts: {
      events_total: counts.events_total,
      bot_filtered: counts.bot_filtered,
      real_events: counts.real_events,
      events_capped: counts.events_capped,
      real_visits: counts.real_visits,
      distinct_paths: counts.distinct_paths,
      distinct_visitors: counts.distinct_visitors,
      internal_visits: counts.internal_visits,
    },
    last_event_at: counts.last_event_at,
    ...(opts.replays ? { replays: opts.replays } : {}),
    ...(opts.verbose ? { reasons_not_derivable: REASONS_NOT_DERIVABLE } : {}),
  };

  /**
   * THE CAVEAT THAT QUALIFIES EVERY "IT IS WORKING" VERDICT, appended to the
   * detail rather than made a seventh reason — the six are the ticket's
   * vocabulary and this is not a seventh failure.
   *
   * `is_internal` is set for the owner's own logged-in session on their site
   * AND for our hosted practice page (`ingest/route.ts:244`). The first is the
   * blocker list's own first instruction, so it must count as proof the tag
   * ran. The second means the tag ran on OUR page with their key, which proves
   * nothing about their site. From here the two are one flag, so the number is
   * reported with the fact that qualifies it instead of a claim that picks one.
   */
  const internalOnly =
    typeof counts.real_visits === 'number' && counts.real_visits > 0 && counts.internal_visits === counts.real_visits
      ? ' Every visit counted so far was internal — your own logged-in visits to the site, or our practice page — so the tag has certainly run, but nobody else’s visit has been seen yet.'
      : '';

  if (counts.events_total === 0) {
    return {
      ...base,
      installed: false,
      reason: 'no_request_seen',
      // CVL-104 IS NOT CLOSED BY THIS, and this sentence is the criterion that
      // says so. A site whose Content-Security-Policy refuses our script sends
      // nothing, and a site where the tag was never pasted sends nothing. From
      // the ingest side those are one observation. Naming CSP here as the cause
      // would be a diagnosis we did not make.
      detail:
        'No request carrying this workspace’s key has ever reached us. That is all we can see from here: a tag that was never added, a tag on a page nobody has opened yet, and a tag your site’s security policy (CSP) refuses all arrive as the same silence. We cannot tell them apart from ingest — read the install-blockers resource and walk it in order.',
    };
  }

  if (counts.real_events === 0) {
    return {
      ...base,
      // TRUE. The tracker sent this event, which means it was fetched, parsed
      // and executed on the page.
      installed: true,
      reason: 'bot_filtered_only',
      detail:
        'The tag is installed and it ran — every one of these events was sent BY the tag, reporting that it recognised the visitor as a crawler or an automated browser and deliberately did not count the visit. Nothing is broken. No human visit has been seen yet: open the site in a normal browser tab and it will be counted.',
    };
  }

  if (counts.distinct_paths === 1) {
    return {
      ...base,
      installed: true,
      reason: 'single_path_only',
      detail:
        `The tag is installed and reporting, and every event so far came from one page path — ${counts.distinct_visitors} ${counts.distinct_visitors === 1 ? 'visitor' : 'visitors'} in total. Usually one path means the tag went into one page or one template rather than the shared <head>, because a tag on one page measures one page. With few visitors it can equally mean this site has simply had visits on one page so far. Check where the tag actually sits before telling the owner it is misplaced.` +
        internalOnly,
    };
  }

  return {
    ...base,
    installed: true,
    reason: 'events_arriving_normally',
    detail:
      (counts.distinct_paths === 0
        ? 'The tag is installed and events are arriving. None of them carried a page path — server-sent events do not have one — so nothing is known here about which pages are covered.'
        : 'The tag is installed and events are arriving normally across more than one page path. Nothing to fix.') + internalOnly,
  };
}

export async function verifyInstall(workspaceId: string, verbose = false): Promise<InstallVerdict> {
  const replays = await replayStatus((await getDb()).rawDriver(), workspaceId);
  return deriveInstallVerdict(workspaceId, await readInstallCounts(workspaceId), { verbose, replays });
}
