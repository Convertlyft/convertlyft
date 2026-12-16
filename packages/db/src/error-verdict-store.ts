/**
 * The "stayed fixed" verdict against the database (docs/design/errors-room-2026-09-25.md §7.3–7.4, Q5,
 * Q6; Task 10). `error-verdict.ts` decides; this counts. `markErrorFixed` (error-triage.ts) stores the
 * baseline; the 5-minute sweep (error-lifecycle-store.ts) runs the closes first, before escalation, and
 * returns each one as a `StateChange` (Ruling R5).
 *
 *  - Stayed fixed → `resolved` / `stayed_fixed`, returned as `to: 'stayed_fixed'`. It is `resolved_at`
 *    its MARKER, so ingest's came-back rule reopens it on any later event from a session begun after the
 *    fix, however late that event arrives — a delayed event is never left behind a "stayed fixed".
 *  - Came back → `regressed`, and the marker is spent (cleared) so the next fix starts its own clock.
 *  - Quiet and "seen after the merge" move nothing: they are readings (`fixVerdicts`).
 *
 * ONE DECIDER PER EVENT. Ingest owns `resolved` → `regressed` (error-ingest.ts, which spends the marker
 * the same way and reads the event's session the same way); the verdict owns an OPEN issue's close. The
 * verdict never reads a resolved issue, and ingest never moves an open one — so no event both "came
 * back" and reads "seen after the merge".
 *
 * DENOMINATORS (C3/C4, §5.3). An exception's page is the path of its `properties.url`, and it counts
 * once per occurrence. A resource or request carries no page, so its page is its session's last page
 * load at or before it, and it counts once per PAGE LOAD it hit: the tracker dedupes those only by
 * exact url|status, and the group is wider (a path pattern), so one page load can carry several of one
 * group's events. The baseline is those counts per page load of the same pages over the 14 days before
 * the marker. Exposure is page loads of the same pages in sessions that BEGAN after the marker — a tab
 * opened before the fix still runs the old code — and so are the events since. An event whose session
 * was never recorded counts: a gap in our data is never a reason to call something fixed.
 *
 * NEVER THE OWNER'S OWN. Own visits' events ('own:' prefix, Ruling R1) and internal events never count.
 * Neither do the owner's own page loads, in the baseline or in exposure: an internal one, one in a
 * session that holds any own visit's event, or one on a preview host (preview-host.ts — the same
 * `isPreviewHost` ingest asks, with ingest's own `errorContextFor` facts, run here over each distinct
 * page address, `PAGE_URL_KEY`). And the numerator drops what the denominator drops (final review,
 * item 8): no hit in a session holding an own visit's event, and no resource or request hit whose page
 * load is on a preview host — in the baseline and since the marker alike. A merged group's events
 * count into its target, as the sweep counts them.
 */
import type { PgDriver } from './driver';
import type { StateChange } from './error-lifecycle';
import { errorContextFor, type ErrorContext } from './error-ingest';
import type { ErrorKind, ErrorOwner } from './error-owner';
import {
  BASELINE_DAYS,
  STAYED_FIXED_EXPECTED,
  baselineUnit,
  fixVerdict,
  readBaseline,
  type FixBaseline,
  type FixVerdictInput,
  type Verdict,
} from './error-verdict';
import { isPreviewHost } from './preview-host';

const HOUR_MS = 3_600_000;

/**
 * A fix on the clock: marked, the issue open, and not merged into a group that still exists (the
 * sweep's own UNMERGED). Set aside and resolved are not the verdict's.
 */
const ON_THE_CLOCK = `g.fix_marked_at is not null and g.status in ('new', 'ongoing', 'escalating', 'regressed')
  and not exists (select 1 from issue_groups t where t.workspace_id = $1 and t.fingerprint = g.merged_into)`;

/** $2 and every group merged into it. */
const SOURCES = `(select g.fingerprint from issue_groups g where g.workspace_id = $1 and (g.fingerprint = $2 or g.merged_into = $2))`;

/**
 * The baseline keeps at most this many pages, the most-hit first. Its rate and the exposure it is
 * multiplied by are both over exactly these pages, so the cap bounds the stored list (an error on every
 * product page) without skewing the close.
 */
const MAX_BASELINE_PAGES = 100;

/**
 * Page load `pv`'s address, reduced to exactly what `isPreviewHost` reads, so the preview check runs in
 * JS over a few grouped rows rather than as a copy in SQL. An ordinary address — http(s), a host that
 * starts with a letter or digit, no whitespace or control character (URL parsing strips some), no
 * `preview_theme_id` anywhere, no `%` in its query (a key can be percent-encoded) — becomes its scheme
 * and authority plus '/': the same host, and no query to hold the preview parameter. Any other address
 * is kept whole. Null when the page load carries none.
 */
const PAGE_URL_KEY = `case when pv.properties->>'url' ~* '^https?://[[:alnum:]]'
    and pv.properties->>'url' !~ '[[:space:][:cntrl:]]'
    and strpos(pv.properties->>'url', 'preview_theme_id') = 0
    and (strpos(pv.properties->>'url', '?') = 0
      or strpos(substr(pv.properties->>'url', strpos(pv.properties->>'url', '?')), '%') = 0)
  then substring(pv.properties->>'url' from '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*') || '/'
  else pv.properties->>'url' end`;

/**
 * `lp`: error event `e`'s session's last page load at or before it — joined for a resource or request
 * only — with its address as `PAGE_URL_KEY` reduces it, so a hit on a preview page is dropped by the
 * same JS check that drops the page load itself (final review, item 8).
 */
const LAST_PAGE_LOAD = `left join lateral (select pv.id, pv.path, ${PAGE_URL_KEY} as page_url from events_v2 pv
    where pv.workspace_id = e.workspace_id and pv.session_id = e.session_id and pv.event_key = 'pageview'
      and pv.occurred_at <= e.occurred_at
    order by pv.occurred_at desc limit 1) lp on e.event_key <> 'exception'`;

/** The page error event `e` happened on (C3/C4), or null when it cannot be named. Needs `LAST_PAGE_LOAD`. */
const PAGE_OF = `case when e.event_key = 'exception'
    then case when e.properties->>'url' ~ '^[A-Za-z][A-Za-z0-9+.-]*://'
      then coalesce(nullif(substring(e.properties->>'url' from '^[A-Za-z][A-Za-z0-9+.-]*://[^/?#]*([^?#]*)'), ''), '/') end
    else lp.path end`;

/**
 * What error event `e` counts as (§5.3): an exception, its own occurrence; a resource or request, the
 * page load it hit — or, with none to name, itself. Counted DISTINCT. Needs `LAST_PAGE_LOAD`.
 */
const HIT_OF = `case when e.event_key = 'exception' then e.id::text else coalesce(lp.id::text, e.id::text) end`;

/** Sessions holding any own visit's event, from `since` on: the owner's own page loads. Needs `$1`. */
const ownSessions = (since: string): string => `select distinct o.session_id from events_v2 o
    where o.workspace_id = $1 and o.issue_fingerprint like 'own:%' and o.session_id is not null
      and o.received_at >= ${since} - interval '5 minutes'`;

/** Error event `e` is not in a session holding an own visit's event (`own`) — as its page loads are not. */
const NOT_OWN_SESSION = `(e.session_id is null or e.session_id not in (select session_id from own))`;

/**
 * $1 workspace, $2 the group, $3 the marker, $4 days: the group's hits over the $4 days that END at the
 * marker, per page and page address (the address of the page load a resource or request hit; null for an
 * exception, whose preview visits ingest already stored as own). Never in an own visit's session. The
 * `received_at` bounds drop no row — ingest clamps `occurred_at` to at most 5 minutes after
 * `received_at` — and prune old partitions. `fixBaseline` drops the preview rows and caps the pages.
 */
const BASELINE_HITS_SQL = `with win as (select $3::timestamptz - $4::int * interval '1 day' as since),
  own as (${ownSessions('(select since from win)')}),
  hits as (select ${PAGE_OF} as page, lp.page_url, ${HIT_OF} as hit
    from events_v2 e cross join win
    ${LAST_PAGE_LOAD}
    where e.workspace_id = $1 and e.issue_fingerprint in ${SOURCES} and not e.is_internal
      and e.occurred_at >= win.since and e.occurred_at < $3::timestamptz
      and e.received_at >= win.since - interval '5 minutes'
      and ${NOT_OWN_SESSION}),
  per as (select page, page_url, count(distinct hit)::int as n from hits where page is not null group by 1, 2)
select (select kind from issue_groups where workspace_id = $1 and fingerprint = $2) as kind,
  coalesce((select json_agg(json_build_object('page', page, 'page_url', page_url, 'n', n)) from per), '[]'::json) as hits`;

/** $1 workspace, $2 the pages, $3 the marker, $4 days: their page loads over the same days, by page address. */
const BASELINE_LOADS_SQL = `with win as (select $3::timestamptz - $4::int * interval '1 day' as since),
  own as (${ownSessions('(select since from win)')})
select ${PAGE_URL_KEY} as page_url, count(*)::int as n
from events_v2 pv cross join win
where pv.workspace_id = $1 and pv.event_key = 'pageview' and not pv.is_internal
  and pv.path = any($2::text[])
  and pv.occurred_at >= win.since and pv.occurred_at < $3::timestamptz
  and pv.received_at >= win.since - interval '5 minutes'
  and (pv.session_id is null or pv.session_id not in (select session_id from own))
group by 1`;

/**
 * The group's ($2) hits from the marker ($3) to now ($4), never in a session that began before the
 * marker, nor in an own visit's session — by the address of the page load hit, for the preview check.
 */
const EVENTS_SINCE_MARKER_SQL = `with own as (${ownSessions('$3::timestamptz')})
select lp.page_url, count(distinct ${HIT_OF})::int as n
from events_v2 e
left join sessions s on s.workspace_id = $1 and s.session_id = e.session_id
${LAST_PAGE_LOAD}
where e.workspace_id = $1 and e.issue_fingerprint in ${SOURCES} and not e.is_internal
  and e.occurred_at >= $3::timestamptz and e.occurred_at <= $4::timestamptz
  and e.received_at >= $3::timestamptz - interval '5 minutes'
  and (s.started_at is null or s.started_at >= $3::timestamptz)
  and ${NOT_OWN_SESSION}
group by 1`;

/**
 * EVERY measured fix's exposure in one query: $2 fingerprints, $3 markers, $4 pages — one row per fix and
 * page. Page loads of each fix's pages from its own marker to now ($6), in sessions that began after that
 * marker, by page address. $5 is the earliest marker: the one `received_at` bound, which prunes every
 * older partition.
 */
const EXPOSURE_SQL = `with want as (select * from unnest($2::text[], $3::timestamptz[], $4::text[]) as w(fp, marked_at, page)),
  own as (${ownSessions('$5::timestamptz')})
select w.fp, ${PAGE_URL_KEY} as page_url, count(*)::int as n, count(distinct pv.session_id)::int as visits
from events_v2 pv
join want w on w.page = pv.path and pv.occurred_at >= w.marked_at
join sessions s on s.workspace_id = pv.workspace_id and s.session_id = pv.session_id and s.started_at >= w.marked_at
where pv.workspace_id = $1 and pv.event_key = 'pageview' and not pv.is_internal
  and pv.occurred_at <= $6::timestamptz and pv.received_at >= $5::timestamptz - interval '5 minutes'
  and pv.session_id not in (select session_id from own)
group by 1, 2`;

type SiteFacts = Pick<ErrorContext, 'siteHosts' | 'siteLive'>;
/** Is page address `url` on one of the owner's preview hosts — ingest's own question, `siteLive` included. */
const onPreview = (url: string | null, ctx: SiteFacts): boolean => isPreviewHost(url, ctx.siteHosts, { siteLive: ctx.siteLive });

/** The page loads — or the hits, by the page load they hit — that are not on one of the owner's preview hosts. */
const visitorLoads = (rows: Array<{ page_url: string | null; n: number }>, ctx: SiteFacts): number =>
  rows.reduce((sum, r) => sum + (onPreview(r.page_url, ctx) ? 0 : r.n), 0);

/**
 * The group's hits over the BASELINE_DAYS that end at `at`, on its most-hit pages (≤ MAX_BASELINE_PAGES), preview
 * pages left out. The fix baseline reads its page loads raw (below); the quiet close (error-quiet-close.ts, CVL-388
 * S20-4) reads them from the rollups.
 */
export async function baselineHits(
  driver: PgDriver, workspaceId: string, fingerprint: string, at: string,
): Promise<{ kind: ErrorKind; pages: string[]; events: number; ctx: SiteFacts }> {
  const [r] = await driver.query<{ kind: ErrorKind; hits: Array<{ page: string; page_url: string | null; n: number }> }>(
    BASELINE_HITS_SQL,
    [workspaceId, fingerprint, at, BASELINE_DAYS],
  );
  const ctx = await errorContextFor(driver, workspaceId);
  // Final review, item 8: a hit on a preview page is the owner's, as its page load is. The most-hit
  // pages first (ties by page), capped — the same pages the rate and the exposure are both over.
  const perPage = new Map<string, number>();
  for (const h of r!.hits) if (!onPreview(h.page_url, ctx)) perPage.set(h.page, (perPage.get(h.page) ?? 0) + h.n);
  const kept = [...perPage]
    .sort(([pa, na], [pb, nb]) => nb - na || (pa < pb ? -1 : pa > pb ? 1 : 0))
    .slice(0, MAX_BASELINE_PAGES);
  return { kind: r!.kind, pages: kept.map(([page]) => page), events: kept.reduce((sum, [, n]) => sum + n, 0), ctx };
}

/** `issue_groups.fix_baseline` for a fix marked at `markedAt` (§7.3) — `markErrorFixed` writes it. */
export async function fixBaseline(driver: PgDriver, workspaceId: string, fingerprint: string, markedAt: string): Promise<FixBaseline> {
  const { kind, pages, events, ctx } = await baselineHits(driver, workspaceId, fingerprint, markedAt);
  const loads = pages.length === 0
    ? []
    : await driver.query<{ page_url: string | null; n: number }>(BASELINE_LOADS_SQL, [workspaceId, pages, markedAt, BASELINE_DAYS]);
  const pageLoads = visitorLoads(loads, ctx);
  return { rate: pageLoads > 0 ? events / pageLoads : 0, unit: baselineUnit(kind), pages, events, pageLoads };
}

interface MarkedRow {
  fingerprint: string; status: string; owner: ErrorOwner; kind: ErrorKind; event_count: number;
  fix_marked_at: Date | string; fix_marker_source: FixVerdictInput['markerSource']; fix_baseline: unknown;
}
/** One open issue's fix on the clock: what was counted, and what it reads now. */
export interface FixReading {
  fingerprint: string; status: string; markedAt: string; input: FixVerdictInput; verdict: Verdict;
  /** New visits to its pages since the marker (sessions begun after it); null when the fix has no rate to measure. */
  visits: number | null;
}
/** A close the sweep is due to make: the row as it was read, and its reading. */
export interface FixClose { row: MarkedRow; reading: FixReading }

/**
 * Exposure for each fix that has a rate, in ONE query (`EXPOSURE_SQL`). A fix with no rate is never
 * measured: 0 events expected at any exposure can never close as stayed fixed.
 */
async function exposureOf(
  driver: PgDriver, workspaceId: string, measured: Array<{ fingerprint: string; markedAt: string; pages: string[] }>, until: string,
  ctx: SiteFacts,
): Promise<Map<string, { loads: number; visits: number }>> {
  const out = new Map<string, { loads: number; visits: number }>();
  if (measured.length === 0) return out;
  const fps: string[] = [];
  const marks: string[] = [];
  const pages: string[] = [];
  for (const m of measured) {
    for (const page of m.pages) { fps.push(m.fingerprint); marks.push(m.markedAt); pages.push(page); }
  }
  const earliest = marks.reduce((a, b) => (a < b ? a : b));
  const rows = await driver.query<{ fp: string; page_url: string | null; n: number; visits: number }>(
    EXPOSURE_SQL,
    [workspaceId, fps, marks, pages, earliest, until],
  );
  // CVL-388 S20-3: visits too, for "Watching · 0 of N". A page address is reduced to its origin (PAGE_URL_KEY), so
  // a visit is one row per origin and counts once across its pages; the rate itself stays per page load.
  for (const r of rows) {
    const was = out.get(r.fp) ?? { loads: 0, visits: 0 };
    out.set(r.fp, { loads: was.loads + visitorLoads([r], ctx), visits: was.visits + visitorLoads([{ page_url: r.page_url, n: r.visits }], ctx) });
  }
  return out;
}

/** `only`: one issue's fix (the detail page, Task 19); null reads every fix on the clock. */
async function readFixes(driver: PgDriver, workspaceId: string, now: Date, only: string | null = null): Promise<FixClose[]> {
  const rows = await driver.query<MarkedRow>(
    `select g.fingerprint, g.status, g.owner, g.kind, g.event_count, g.fix_marked_at, g.fix_marker_source, g.fix_baseline
       from issue_groups g
      where g.workspace_id = $1 and ${ON_THE_CLOCK} and ($2::text is null or g.fingerprint = $2)
      order by g.fingerprint`,
    [workspaceId, only],
  );
  if (rows.length === 0) return [];
  const until = now.toISOString();
  const ctx = await errorContextFor(driver, workspaceId);
  const marked = rows.map((row) => ({ row, markedAt: new Date(row.fix_marked_at).toISOString(), baseline: readBaseline(row.fix_baseline) }));
  const exposure = await exposureOf(driver, workspaceId, marked
    .filter(({ baseline }) => baseline !== null && baseline.rate > 0 && baseline.pages.length > 0)
    .map(({ row, markedAt, baseline }) => ({ fingerprint: row.fingerprint, markedAt, pages: baseline!.pages })), until, ctx);
  const out: FixClose[] = [];
  for (const { row, markedAt, baseline } of marked) {
    const hits = await driver.query<{ page_url: string | null; n: number }>(EVENTS_SINCE_MARKER_SQL, [workspaceId, row.fingerprint, markedAt, until]);
    const input: FixVerdictInput = {
      baselineRate: baseline?.rate ?? 0,
      exposureSinceMarker: exposure.get(row.fingerprint)?.loads ?? 0,
      // Final review, item 8: a hit on a preview page is the owner's, as its page load is.
      eventsSinceMarker: visitorLoads(hits, ctx),
      markerSource: row.fix_marker_source,
      hoursSinceMarker: (now.getTime() - Date.parse(markedAt)) / HOUR_MS,
    };
    const visits = exposure.get(row.fingerprint)?.visits ?? (baseline !== null && baseline.rate > 0 && baseline.pages.length > 0 ? 0 : null);
    out.push({ row, reading: { fingerprint: row.fingerprint, status: row.status, markedAt, input, verdict: fixVerdict(input), visits } });
  }
  return out;
}

/** Every open issue's fix on the clock and what it reads now — the room's verdict line (§7.3–7.4). */
export async function fixVerdicts(driver: PgDriver, workspaceId: string, now: Date): Promise<FixReading[]> {
  return (await readFixes(driver, workspaceId, now)).map((f) => f.reading);
}

/**
 * One issue's verdict line, as the detail page shows it (Task 19; §7.3–7.4, §9.2). `expected` is the
 * events the page loads since the marker would have shown at the old rate — MODELLED, so the room says
 * "estimated" beside it — to one decimal, and only while quiet with a rate to measure against. A quiet
 * rate of 0 never closes (see the file header), so `noRate` names why instead: nothing was seen on a page we
 * could name in the 14 days before the marker (`no_events`, which a missing or malformed baseline also
 * reads as), or those pages had no visits of anyone's but the owner's (`no_visits`). Null with no fix on
 * the clock — resolved, set aside and merged-away issues included, as `fixVerdicts` reads them.
 */
export interface IssueVerdict {
  state: Verdict['state'];
  markedAt: string;
  markerSource: FixVerdictInput['markerSource'];
  expected: number | null;
  needed: number;
  noRate: 'no_events' | 'no_visits' | null;
  /** CVL-388 S20-3: new visits to its pages since the fix (null when there is no rate to measure), and how many
   *  times it was seen since — "Watching · 0 of N new visits to its pages hit it". */
  visits: number | null;
  seen: number;
}

export async function fixVerdictFor(driver: PgDriver, workspaceId: string, fingerprint: string, now: Date): Promise<IssueVerdict | null> {
  const [fix] = await readFixes(driver, workspaceId, now, fingerprint);
  if (!fix) return null;
  const { verdict, input, markedAt, visits } = fix.reading;
  const stored = fix.row.fix_baseline as Record<string, unknown> | null;
  const visitless = input.baselineRate === 0 && typeof stored?.events === 'number' && stored.events > 0 && stored.pageLoads === 0;
  const noRate = verdict.state !== 'quiet' || input.baselineRate > 0 ? null : visitless ? 'no_visits' : 'no_events';
  return {
    state: verdict.state,
    markedAt,
    markerSource: input.markerSource,
    expected: verdict.state === 'quiet' && noRate === null ? Math.round(verdict.expected * 10) / 10 : null,
    needed: STAYED_FIXED_EXPECTED,
    noRate,
    visits,
    seen: input.eventsSinceMarker,
  };
}

/** The fixes due to close now: stayed fixed or came back. Reads only; `applyFixClose` writes. */
export async function fixCloses(driver: PgDriver, workspaceId: string, now: Date): Promise<FixClose[]> {
  return (await readFixes(driver, workspaceId, now))
    .filter(({ reading }) => reading.verdict.state === 'stayed_fixed' || reading.verdict.state === 'came_back');
}

/**
 * One close and its state row, in one transaction, returned as its `StateChange` — or null, if the row
 * moved under us: another status, another marker, or, for stayed fixed, an event counted since it was
 * read (ingest bumps `event_count` on every event it groups).
 */
export async function applyFixClose(driver: PgDriver, workspaceId: string, { row, reading }: FixClose, at: string): Promise<StateChange | null> {
  const stayed = reading.verdict.state === 'stayed_fixed';
  const guard = `WHERE workspace_id = $1 AND fingerprint = $2 AND status = $3
    AND date_trunc('milliseconds', fix_marked_at) = $4::timestamptz`;
  const params = [workspaceId, row.fingerprint, row.status, reading.markedAt];
  const moved = await driver.transaction(async (tx) => {
    const updated = stayed
      ? await tx.query(
        `UPDATE issue_groups SET status = 'resolved', substatus = 'stayed_fixed', resolved_at = fix_marked_at
          ${guard} AND event_count = $5 RETURNING fingerprint`,
        [...params, row.event_count],
      )
      : await tx.query(
        `UPDATE issue_groups SET status = 'regressed', substatus = NULL, resolved_at = NULL,
           fix_marked_at = NULL, fix_marker_source = NULL, fix_baseline = NULL
          ${guard} RETURNING fingerprint`,
        params,
      );
    if (updated.length !== 1) return false;
    await tx.exec(
      `INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
       VALUES ($1, $2, $3, 'system', 'state', $4, $5, $6)`,
      [workspaceId, row.fingerprint, at, row.status, stayed ? 'resolved' : 'regressed',
        JSON.stringify({ verdict: reading.verdict.state, markedAt: reading.markedAt, ...reading.input })],
    );
    return true;
  });
  if (!moved) return null;
  return { fingerprint: row.fingerprint, from: row.status, to: stayed ? 'stayed_fixed' : 'regressed', owner: row.owner, kind: row.kind, at };
}
