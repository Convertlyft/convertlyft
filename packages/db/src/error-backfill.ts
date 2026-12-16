/**
 * The Errors room backfill (docs/design/errors-room-2026-09-25.md §4.7, §9.5; Task 6) — the logic
 * `scripts/errors-backfill.ts` drives, one workspace at a time.
 *
 * FIX ROUND 1 (controller ruling, binding). Every run is a FULL re-classification: every stored
 * `exception`/`resource_error` event (not only ones never classified) is re-run through the same pure
 * classifier — `errorFacts` → `prepareError` → `matchOwnerRule` (`error-ingest.ts`, Task 4) — with the
 * CURRENT rules, and `events_v2.issue_fingerprint` is re-stamped every time (an own visit gets
 * `'own:' || fp`, Ruling R1, and is excluded from every group). `issue_groups` is then rebuilt by
 * `GROUP BY fingerprint` over the non-own events — `event_count = COUNT(*)`,
 * `first_seen = MIN(occurred_at)`, `last_seen = MAX(occurred_at)` — NEVER by `+= 1`. That is what makes
 * a re-run safe: an incremental replay (what round 1 called `upsertErrorIssue` for) would double every
 * count on a second pass; a full aggregate recompute lands on the same true numbers every time, whether
 * this is the workspace's first backfill, its tenth, or a repair after a rules change moved events
 * between owners. NOTHING here calls a self-transacting function from `error-ingest.ts` (the group
 * upsert below is a single SQL statement), so there is no nested-transaction question this file has to
 * answer — every write for a workspace, including the `error_backfill_runs` row, is one transaction,
 * and `--dry-run` rolls the whole thing back.
 *
 * GROUP UPSERT. A fingerprint with no existing row is CREATED: `title`/`level`/`kind`/`status`/
 * `substatus`/`rule_id` come from the group's FIRST event — exactly what live ingest's own
 * `INSERT … ON CONFLICT (workspace_id, fingerprint) DO NOTHING` freezes forever, since the INSERT only
 * ever runs once, on the fingerprint's true first occurrence. `owner`/`owner_reason`/`rules_version`
 * come from the LATEST event instead — the three fields `error-ingest.ts`'s `ADVANCE` re-places on
 * EVERY later event while `owner_source` stays `'rule'`, so their final state after a run mirrors
 * whichever event was processed last (`kind`/`owner` themselves are provably identical across every
 * member of one fingerprint group regardless of which event supplies them — both are baked into the
 * hash — so this split only actually matters for `title`/`level`/`owner_reason`/`rule_id`,
 * where two events sharing a fingerprint can legally disagree on the display text). `culprit` is the FIRST
 * member's that names one (CVL-516: live ingest fills an empty culprit from any later event, never replaces one). Status is by age
 * unless the classifier set the owner aside (`ignored`/`forever`, `rule_id` forced null even if an
 * owner rule's text also happens to match — a `forever` row does not get to also claim a rule caused
 * it) or a live owner rule matched (`ignored`/`by_rule`, with that rule's `rule_id`) —
 * `NEW_ISSUE_WINDOW_MS` (`errors.ts`) is the same 7 days the room's own "New" chip reads, `asOf` (the
 * group's FIRST event) against the reference time. A creation writes one `error_owner_predictions` row
 * (source `rule`) and one `issue_activity` `state` row, from that same first event — exactly as
 * `upsertErrorIssue` does when ITS insert branch runs (also only ever once, on a true first event). An
 * EXISTING row's `DO UPDATE SET` touches ONLY `first_seen`/`last_seen`/`event_count` unconditionally and
 * `owner`/`owner_reason`/`rules_version` while `owner_source = 'rule'` — the exact field list
 * `error-ingest.ts`'s `ADVANCE` constant updates, no more — plus `culprit` only where the row has none (CVL-516,
 * as ingest's advance). `title`/`level`/`kind`/`status`/`substatus`/`rule_id`/`resolved_at`/`merged_into`/
 * `fix_*` are never in the `SET` clause at all: their absence IS the freeze, not a conditional that could be gotten wrong.
 *
 * LEGACY VS. ORPHANED. `rules_version IS NULL` is what marks a pre-epic (v1) row — the column did not
 * exist before migration 0174, so every row that predates this epic has it NULL and every row this (or
 * any) backfill creates has it set. A legacy row is dropped UNLESS its pre-epic `resolved` flag is true,
 * in which case it is moved into the new vocabulary (`status = 'resolved'`, `resolved_at = last_seen`)
 * and kept — counted `preserved`, excluded from `after`'s buckets (it is not one of the workspace's
 * current problems, it is a closed one from before this epic). A v2 row (`rules_version` already set)
 * that no event CURRENTLY maps to — checked live against `events_v2` at delete time, never a snapshot
 * this run took earlier, so a concurrent live-ingest write landing mid-transaction is never swept up
 * (see the orphan-delete query's own comment) — is dropped UNLESS a person touched it: `owner_source =
 * 'owner'` or `'judged'` (our team's grade, CVL-779 item 2), or any `issue_activity` row on it with `actor = 'owner'` —
 * in which case it is kept and
 * counted `preserved` too.
 *
 * "BEFORE". On a workspace's FIRST run ever (no prior `error_backfill_runs` row — every row that exists
 * came from an apply, since dry-run always rolls its own insert back, so counting rows IS counting
 * applied runs), `before` reproduces the OLD room's headline: ErrorsGrid.jsx:241's `inApp !== false`,
 * over every OPEN (not resolved) LEGACY group (`rules_version IS NULL`) — never a v2 row — all time,
 * matched to its events by the retired `ERRORS_SQL`'s own normalised-title join (`apps/web/explore-
 * sql.mjs`, commit aaf0b5db — since replaced by `apps/web/errors-sql.mjs`, Task 7). Live ingest has no
 * killswitch, so by the time this ever runs for real a workspace can already hold real v2 groups
 * (resource/request kinds, or an exception group a rule already resolved) — counting them here would
 * both inflate the headline (a v2 resource/request group matches no exception title at all, so it reads
 * as "no matched event" and would count) and read a v2 `status = 'resolved'` group as still open (v2
 * rows never touch the legacy `resolved` boolean this query's `NOT iss.resolved` reads). On every LATER
 * run, `before` is the stored model's OWN counts — the exact same shape `after` reports, read before
 * this run's re-classification touches anything — never the old headline again; a later run has no "old
 * room" left to measure.
 *
 * "AFTER" is always the model's own counts, post-run: `by_owner`/`by_owner_kind` are raw tallies of the
 * `owner`/`kind` columns; `set_aside` and `unknown` mirror the room's own lane split exactly
 * (`apps/web/errors-sql.mjs`'s `case when owner in ('ours','browser','network') or status = 'ignored'
 * then 'setAside' else owner end`) rather than reading `owner` alone, since a live owner rule can set
 * `status = 'ignored'` on a group the classifier itself called `unknown`.
 */
import type { PgDriver } from './driver';
import {
  errorContextFor,
  errorFacts,
  matchOwnerRule,
  prepareError,
  type ErrorFacts,
  type PreparedError,
} from './error-ingest';
import { isSetAside, OWNER_RULES_VERSION, SET_ASIDE_OWNERS, type ErrorOwner } from './error-owner';
import { NEW_ISSUE_WINDOW_MS } from './errors';
import { isPreviewHost } from './preview-host';
import { requestRebuild } from './rollup-rebuild';

class DryRunRollback extends Error {}

function levelOf(properties: Record<string, unknown>): string | null {
  return typeof properties.level === 'string' ? properties.level : null;
}

// -------------------------------------------------------------------- "before" (first run) ---

export interface LegacyBefore {
  /** Every row issue_groups held for the workspace before this run — legacy and (if any) v2 alike. */
  total_groups: number;
  /** The old room's headline (ErrorsGrid.jsx:241, the retired ERRORS_SQL): open groups (not resolved)
   *  where inApp !== false. */
  old_headline: number;
  definition: string;
}

const LEGACY_BEFORE_DEFINITION =
  "the old room's headline (ErrorsGrid.jsx:241, the retired ERRORS_SQL — apps/web/explore-sql.mjs " +
  "commit aaf0b5db, since replaced by apps/web/errors-sql.mjs): an OPEN group (not resolved) counts " +
  "when it has no exception event matched to it by normalised title (type + value, hex/digit runs " +
  "collapsed — ERRORS_SQL's own join), OR at least one matched event carried a frame with in_app " +
  "literally true — i.e. inApp !== false. Computed over every LEGACY issue_groups row (rules_version IS " +
  "NULL — live ingest has no killswitch, so a real v2 group can exist by the time this first run happens, " +
  "and must never inflate a number that claims to be the pre-epic room's own headline) and every non-internal " +
  "exception event, all time — the room itself applies a date window; this does not. Read as the exact " +
  "string 'true'; the old room's `(frame->>'in_app')::bool` cast also accepted 'yes'/'1'/'t' as true and " +
  "would have counted those historical rows too — this measurement does not, so it can never crash on a " +
  "hostile payload but may undercount a frame that used one of those spellings.";

/** Reproduces `ERRORS_SQL`'s title match, all-time, its own date window ($2/$3) dropped, and its
 *  in_app read simplified per the ruling above (see `LEGACY_BEFORE_DEFINITION`). */
async function legacyBefore(tx: PgDriver, workspaceId: string): Promise<LegacyBefore> {
  const [row] = await tx.query<{ total_groups: number; old_headline: number }>(
    `WITH iss AS (
       SELECT fingerprint, title, resolved FROM issue_groups WHERE workspace_id = $1 AND rules_version IS NULL
     ),
     exc AS (
       SELECT e.properties,
         regexp_replace(regexp_replace(
           left(coalesce(nullif(left(trim(regexp_replace(coalesce(e.properties->'exception'->>'type', ''), '\\s+', ' ', 'g')), 80), ''), 'Error')
             || ': ' || left(trim(regexp_replace(coalesce(e.properties->'exception'->>'value', ''), '\\s+', ' ', 'g')), 200), 280),
           '0x[0-9a-fA-F]+', 'H', 'g'), '[0-9]+', 'N', 'g') AS norm_title
       FROM events_v2 e
       WHERE e.workspace_id = $1 AND NOT e.is_internal AND e.event_key = 'exception'
     ),
     matched AS (
       SELECT i.fingerprint, e.properties
       FROM iss i
       JOIN exc e ON e.norm_title =
         regexp_replace(regexp_replace(i.title, '0x[0-9a-fA-F]+', 'H', 'g'), '[0-9]+', 'N', 'g')
     ),
     per AS (
       SELECT fingerprint,
         bool_or(EXISTS (
           SELECT 1 FROM jsonb_array_elements(COALESCE(properties #> '{exception,frames}', '[]'::jsonb)) f
           WHERE (f ->> 'in_app') = 'true'
         )) AS in_app
       FROM matched GROUP BY 1
     )
     SELECT
       (SELECT COUNT(*)::int FROM iss) AS total_groups,
       (SELECT COUNT(*)::int FROM iss LEFT JOIN per USING (fingerprint)
          WHERE (per.in_app IS DISTINCT FROM false) AND NOT iss.resolved) AS old_headline`,
    [workspaceId],
  );
  return { total_groups: row?.total_groups ?? 0, old_headline: row?.old_headline ?? 0, definition: LEGACY_BEFORE_DEFINITION };
}

// -------------------------------------------------------------------- the model's own counts ---

export interface ModelCounts {
  total_groups: number;
  by_owner: Record<string, number>;
  by_owner_kind: Record<string, Record<string, number>>;
  /** owner in ('ours', 'browser', 'network') OR status = 'ignored' — the same lane
   *  apps/web/errors-sql.mjs computes (a live owner rule can set status='ignored' on a group the
   *  classifier itself called 'unknown', so owner alone would undercount it). */
  set_aside: number;
  /** owner = 'unknown' AND NOT already counted in set_aside. */
  unknown: number;
}

const AFTER_DEFINITION =
  "the stored model's own counts. by_owner/by_owner_kind are raw tallies of the owner/kind columns. " +
  "set_aside = owner in ('ours','browser','network') OR status = 'ignored' — the same lane " +
  "apps/web/errors-sql.mjs computes for the room itself. unknown = owner = 'unknown' and not already " +
  "counted in set_aside. Excludes a legacy row preserved as a closed (resolved) issue — rules_version " +
  "IS NULL AND status = 'resolved' — since that is a pre-epic row kept for its history, not one of the " +
  "workspace's current problems.";

const LATER_BEFORE_DEFINITION =
  "the model's own counts, same shape and meaning as `after` (see its definition) — read at the START " +
  "of THIS run, before its re-classification touched anything. Not the old room's headline: that number " +
  "only exists once, on a workspace's first-ever backfill.";

/** The rows a legacy-resolved preservation leaves behind — excluded from every bucket below. */
const EXCLUDE_PRESERVED_LEGACY = `NOT (rules_version IS NULL AND status = 'resolved')`;

async function modelCounts(tx: PgDriver, workspaceId: string): Promise<ModelCounts> {
  const rows = await tx.query<{ owner: string; kind: string; status: string; n: number }>(
    `SELECT owner, kind, status, COUNT(*)::int AS n
       FROM issue_groups
      WHERE workspace_id = $1 AND ${EXCLUDE_PRESERVED_LEGACY}
      GROUP BY owner, kind, status`,
    [workspaceId],
  );
  const by_owner: Record<string, number> = {};
  const by_owner_kind: Record<string, Record<string, number>> = {};
  let total = 0;
  let setAside = 0;
  let unknown = 0;
  for (const { owner, kind, status, n } of rows) {
    total += n;
    by_owner[owner] = (by_owner[owner] ?? 0) + n;
    by_owner_kind[owner] = { ...(by_owner_kind[owner] ?? {}), [kind]: (by_owner_kind[owner]?.[kind] ?? 0) + n };
    const lane = SET_ASIDE_OWNERS.includes(owner as ErrorOwner) || status === 'ignored' ? 'setAside' : owner;
    if (lane === 'setAside') setAside += n;
    else if (owner === 'unknown') unknown += n;
  }
  return { total_groups: total, by_owner, by_owner_kind, set_aside: setAside, unknown };
}

// -------------------------------------------------------------------- status on creation ---

/** Also decides the STORED `rule_id`: null whenever the classifier itself set the owner aside, even if
 *  an owner rule's text also happens to match — a `substatus: 'forever'` row that also carried a rule_id
 *  would misreport ITS OWN reason as a rule match. Mirrors error-ingest.ts:205-209's `byRule ? ruleId :
 *  null`, computed there before the transaction ever starts rather than inside this status check, but
 *  landing on the same value. */
function initialStatus(
  owner: ErrorOwner,
  ruleId: string | null,
  firstSeen: string,
  asOf: string,
): { status: string; substatus: string | null; ruleId: string | null } {
  if (isSetAside(owner)) return { status: 'ignored', substatus: 'forever', ruleId: null };
  if (ruleId !== null) return { status: 'ignored', substatus: 'by_rule', ruleId };
  const age = Date.parse(asOf) - Date.parse(firstSeen);
  return age <= NEW_ISSUE_WINDOW_MS
    ? { status: 'new', substatus: null, ruleId: null }
    : { status: 'ongoing', substatus: null, ruleId: null };
}

// -------------------------------------------------------------------- replay ---

interface ErrorEventRow {
  event_id: string;
  event_key: string;
  properties: Record<string, unknown>;
  is_internal: boolean;
  issue_fingerprint: string | null;
  occurred_at: string;
}

/** Events re-stamped per statement. ponytail: one round trip per event held a 145k-event workspace's
 *  transaction open over an hour (2026-10-17, pinning prod's vacuum horizon); 5,000 keeps one statement small. */
const STAMP_BATCH = 5000;

/** Every stored error event of the workspace — ALL of them, every run (see the header for why this is
 *  safe). Chronological, so a group's earliest and latest member are `events[0]`/`events[last]` once
 *  grouped, with no separate sort needed. */
const ALL_ERROR_EVENTS_SQL = `
  SELECT event_id, event_key, properties, is_internal, issue_fingerprint,
         to_char(occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS occurred_at
    FROM events_v2
   WHERE workspace_id = $1
     AND event_key IN ('exception', 'resource_error')
   ORDER BY occurred_at, received_at, event_id`;

/** error-ingest.ts's `RULE_PLACES`, on this upsert's alias: the sweep's file check (also `owner_source
 *  = 'rule'`) is a fact about the file, and a re-run never puts it back to `unknown` (2026-10-17). */
const RULE_PLACES = `issue_groups.owner_source = 'rule'
  AND COALESCE(issue_groups.owner_reason, '') NOT IN ('resource_confirmed', 'resource_loads', 'resource_missing', 'resource_unanswered')`;

/** Groups upserted per statement — the same 2026-10-17 lesson as STAMP_BATCH: one round trip per
 *  group held a large workspace's issue_groups rows for minutes and live ingest waited on them. */
const GROUP_BATCH = 2000;

const UPSERT_GROUP_SQL = `
  INSERT INTO issue_groups
    (workspace_id, fingerprint, title, culprit, level, first_seen, last_seen, event_count,
     kind, owner, owner_reason, owner_source, rules_version, status, substatus, rule_id, has_stack)
  SELECT $1, u.fingerprint, u.title, u.culprit, u.level, u.first_seen, u.last_seen, u.event_count,
         u.kind, u.owner, u.owner_reason, 'rule', u.rules_version, u.status, u.substatus, u.rule_id, u.has_stack
    FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::timestamptz[], $7::timestamptz[], $8::int[],
                $9::text[], $10::text[], $11::text[], $12::text[], $13::text[], $14::text[], $15::uuid[], $16::boolean[])
      AS u(fingerprint, title, culprit, level, first_seen, last_seen, event_count,
           kind, owner, owner_reason, rules_version, status, substatus, rule_id, has_stack)
  ON CONFLICT (workspace_id, fingerprint) DO UPDATE SET
    first_seen    = EXCLUDED.first_seen,
    last_seen     = EXCLUDED.last_seen,
    event_count   = EXCLUDED.event_count,
    owner         = CASE WHEN ${RULE_PLACES} THEN EXCLUDED.owner         ELSE issue_groups.owner END,
    owner_reason  = CASE WHEN ${RULE_PLACES} THEN EXCLUDED.owner_reason  ELSE issue_groups.owner_reason END,
    rules_version = CASE WHEN ${RULE_PLACES} THEN EXCLUDED.rules_version ELSE issue_groups.rules_version END,
    -- CVL-388 S20 (0388): every event is re-read here, so whether any carried a stack is known exactly.
    has_stack     = EXCLUDED.has_stack,
    -- CVL-516: an empty culprit takes the first member's that names one; one already there is kept (ingest's advance).
    culprit       = COALESCE(issue_groups.culprit, EXCLUDED.culprit)
    -- title, level, kind, status, substatus, rule_id, resolved_at, merged_into, fix_*: exactly
    -- the fields error-ingest.ts's own ADVANCE never touches either — set once at creation from the
    -- group's first event (live ingest's real INSERT … ON CONFLICT DO NOTHING), frozen after.
  RETURNING fingerprint, (xmax = 0) AS created`;

export interface WorkspaceBackfillOutcome {
  workspace_id: string;
  applied: boolean;
  first_run: boolean;
  events_processed: number;
  own_visit_events: number;
  groups_created: number;
  groups_updated: number;
  groups_dropped: number;
  groups_preserved: number;
  rules_version: string;
  before: LegacyBefore | (ModelCounts & { definition: string });
  after: ModelCounts & { definition: string };
}

/**
 * One workspace's backfill, in one transaction. `apply = false` (the script's default) runs
 * everything for real — the only way to know the true "after" — then rolls it back; `apply = true`
 * commits it, including the `error_backfill_runs` row. `asOf` is the reference time "new" vs.
 * "ongoing" is measured against on group creation; defaults to now, overridable for tests.
 */
export async function backfillWorkspaceErrors(
  driver: PgDriver,
  workspaceId: string,
  apply: boolean,
  asOf: string = new Date().toISOString(),
  /** The clock the rebuild request reads (requestRebuild: -1 in 02–04 UTC, else pending). */
  now: Date = new Date(),
): Promise<WorkspaceBackfillOutcome> {
  let outcome: WorkspaceBackfillOutcome | undefined;
  try {
    await driver.transaction(async (tx) => {
      const priorRunsRows = await tx.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM error_backfill_runs WHERE workspace_id = $1`,
        [workspaceId],
      );
      const firstRun = priorRunsRows[0]!.n === 0;
      const before: WorkspaceBackfillOutcome['before'] = firstRun
        ? await legacyBefore(tx, workspaceId)
        : { ...(await modelCounts(tx, workspaceId)), definition: LATER_BEFORE_DEFINITION };

      const ctx = await errorContextFor(tx, workspaceId);
      const events = await tx.query<ErrorEventRow>(ALL_ERROR_EVENTS_SQL, [workspaceId]);

      interface Classified { event: ErrorEventRow; prepared: PreparedError; ruleId: string | null; isOwn: boolean; fingerprint: string }

      const classified: Classified[] = [];
      let ownVisitEvents = 0;
      for (const event of events) {
        const facts: ErrorFacts | null = errorFacts(event.event_key, event.properties);
        if (!facts) continue; // defensive; the query already filters event_key
        const prepared = prepareError(facts, ctx);
        // Mirrors live ingest's ownVisit (.archive/web/app/api/ingest/route.ts): is_internal, OR the
        // event's page was a preview/staging host (Task 5, Ruling R1) — same inputs, same order.
        const isOwn = event.is_internal || isPreviewHost(facts.pageUrl, ctx.siteHosts, { siteLive: ctx.siteLive });
        const fingerprint = isOwn ? `own:${prepared.fingerprint}` : prepared.fingerprint;
        const ruleId = matchOwnerRule(ctx.rules, facts);
        classified.push({ event, prepared, ruleId, isOwn, fingerprint });
        if (isOwn) ownVisitEvents++;
      }

      // Only an event whose fingerprint actually moves is written, in batches — never one round trip each.
      const moved = classified.filter((c) => c.event.issue_fingerprint !== c.fingerprint);
      for (let i = 0; i < moved.length; i += STAMP_BATCH) {
        const batch = moved.slice(i, i + STAMP_BATCH);
        await tx.exec(
          `UPDATE events_v2 e SET issue_fingerprint = u.fp
             FROM unnest($2::uuid[], $3::text[]) AS u(id, fp)
            WHERE e.workspace_id = $1 AND e.event_id = u.id`,
          [workspaceId, batch.map((c) => c.event.event_id), batch.map((c) => c.fingerprint)],
        );
      }
      // CVA-6: the rollup writer folds events by received_at and never re-reads one updated in place, so a
      // moved fingerprint leaves the rolled-up days on the old one: rebuild the site — off-peak only.
      if (moved.length > 0) await requestRebuild(tx, workspaceId, { now });

      // Own visits never enter a group (Ruling R1) — group only the rest, by bare fingerprint.
      const groupsMap = new Map<string, Classified[]>();
      for (const c of classified) {
        if (c.isOwn) continue;
        const list = groupsMap.get(c.prepared.fingerprint);
        if (list) list.push(c);
        else groupsMap.set(c.prepared.fingerprint, [c]);
      }

      let groupsCreated = 0;
      let groupsUpdated = 0;
      // ALL_ERROR_EVENTS_SQL is chronological: members[0] is the group's first-ever event — the one
      // that (in live ingest's real model) creates the row, so title/level/status/substatus/rule_id
      // come from it, exactly as error-ingest.ts's INSERT does; culprit from the first member naming one
      // (CVL-516: ingest's advance fills an empty culprit from a later event). `latest` is the most recent
      // member — owner/owner_reason/rules_version re-place on every subsequent event while
      // owner_source stays 'rule' (ADVANCE), so their final state matches the LAST event seen.
      const rows = [...groupsMap].map(([fingerprint, members]) => {
        const first = members[0]!;
        const latest = members[members.length - 1]!;
        const firstSeen = first.event.occurred_at;
        const { status, substatus, ruleId } = initialStatus(first.prepared.owner, first.ruleId, firstSeen, asOf);
        return { fingerprint, first, latest, members, firstSeen, lastSeen: latest.event.occurred_at, count: members.length, status, substatus, ruleId };
      });
      for (let i = 0; i < rows.length; i += GROUP_BATCH) {
        const batch = rows.slice(i, i + GROUP_BATCH);
        const col = <T,>(f: (r: (typeof batch)[number]) => T): T[] => batch.map(f);
        const upserted = await tx.query<{ fingerprint: string; created: boolean }>(UPSERT_GROUP_SQL, [
          workspaceId,
          col((r) => r.fingerprint),
          col((r) => r.first.prepared.title),
          col((r) => r.members.find((m) => m.prepared.culprit !== null)?.prepared.culprit ?? null),
          col((r) => levelOf(r.first.event.properties)),
          col((r) => r.firstSeen),
          col((r) => r.lastSeen),
          col((r) => r.count),
          col((r) => r.first.prepared.kind),
          col((r) => r.latest.prepared.owner),
          col((r) => r.latest.prepared.reason),
          col((r) => r.latest.prepared.rulesVersion),
          col((r) => r.status),
          col((r) => r.substatus),
          col((r) => r.ruleId),
          col((r) => (r.first.prepared.kind === 'exception' ? r.members.some((m) => m.prepared.hasStack === true) : null)),
        ]);
        const createdFps = new Set(upserted.filter((u) => u.created).map((u) => u.fingerprint));
        const created = batch.filter((r) => createdFps.has(r.fingerprint));
        groupsCreated += created.length;
        groupsUpdated += batch.length - created.length;
        if (created.length === 0) continue;
        const made = <T,>(f: (r: (typeof created)[number]) => T): T[] => created.map(f);
        await tx.exec(
          `INSERT INTO error_owner_predictions (workspace_id, fingerprint, predicted, source, reason, rules_version)
           SELECT $1, u.fp, u.predicted, 'rule', u.reason, u.rv
             FROM unnest($2::text[], $3::text[], $4::text[], $5::text[]) AS u(fp, predicted, reason, rv)`,
          [workspaceId, made((r) => r.fingerprint), made((r) => r.first.prepared.owner), made((r) => r.first.prepared.reason),
            made((r) => r.first.prepared.rulesVersion)],
        );
        // Written already claimed (`notified_at`, migration 0176): a backfill regroups errors that
        // were already there, so the watch sweep's notifier must not announce them as new.
        await tx.exec(
          `INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail, notified_at)
           SELECT $1, u.fp, u.at, 'system', 'state', NULL, u.status, u.detail, now()
             FROM unnest($2::text[], $3::timestamptz[], $4::text[], $5::jsonb[]) AS u(fp, at, status, detail)`,
          [workspaceId, made((r) => r.fingerprint), made((r) => r.firstSeen), made((r) => r.status),
            made((r) => JSON.stringify({ owner: r.first.prepared.owner, reason: r.first.prepared.reason, substatus: r.substatus, rule_id: r.ruleId }))],
        );
      }

      // Legacy (pre-epic, rules_version IS NULL): keep only if it was resolved before this epic.
      const legacyPreservedRows = await tx.query<{ fingerprint: string }>(
        `UPDATE issue_groups SET status = 'resolved', resolved_at = last_seen
           WHERE workspace_id = $1 AND rules_version IS NULL AND resolved
         RETURNING fingerprint`,
        [workspaceId],
      );
      const legacyDroppedRows = await tx.query<{ fingerprint: string }>(
        `DELETE FROM issue_groups WHERE workspace_id = $1 AND rules_version IS NULL AND NOT resolved
         RETURNING fingerprint`,
        [workspaceId],
      );

      // V2 (already classified) but no event CURRENTLY maps to it — a live check against events_v2
      // at delete time, not the touched set this pass computed: under read committed, a concurrent
      // live-ingest write that lands mid-transaction is visible to this SELECT/DELETE even though this
      // run's own classification loop, which ran earlier, never saw it. A `touched` array built from
      // that earlier read would be stale by the time this runs and could sweep up a group live ingest
      // just created. Keep only if a person touched it.
      const NO_EVENT_MAPS_HERE = `NOT EXISTS (
               SELECT 1 FROM events_v2 e WHERE e.workspace_id = g.workspace_id AND e.issue_fingerprint = g.fingerprint
             )`;
      const orphanCandidateRows = await tx.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM issue_groups g
          WHERE g.workspace_id = $1 AND g.rules_version IS NOT NULL AND ${NO_EVENT_MAPS_HERE}`,
        [workspaceId],
      );
      const orphanCandidates = orphanCandidateRows[0]!.n;
      const v2DroppedRows = await tx.query<{ fingerprint: string }>(
        `DELETE FROM issue_groups g
           WHERE g.workspace_id = $1
             AND g.rules_version IS NOT NULL
             AND ${NO_EVENT_MAPS_HERE}
             AND g.owner_source NOT IN ('owner', 'judged')
             AND NOT EXISTS (
               SELECT 1 FROM issue_activity a
                WHERE a.workspace_id = g.workspace_id AND a.fingerprint = g.fingerprint AND a.actor = 'owner'
             )
         RETURNING g.fingerprint`,
        [workspaceId],
      );
      const v2Preserved = orphanCandidates - v2DroppedRows.length;

      const after = { ...(await modelCounts(tx, workspaceId)), definition: AFTER_DEFINITION };

      await tx.exec(
        `INSERT INTO error_backfill_runs (workspace_id, rules_version, before, after)
         VALUES ($1, $2, $3, $4)`,
        [workspaceId, OWNER_RULES_VERSION, JSON.stringify(before), JSON.stringify(after)],
      );

      outcome = {
        workspace_id: workspaceId,
        applied: apply,
        first_run: firstRun,
        events_processed: classified.length,
        own_visit_events: ownVisitEvents,
        groups_created: groupsCreated,
        groups_updated: groupsUpdated,
        groups_dropped: legacyDroppedRows.length + v2DroppedRows.length,
        groups_preserved: legacyPreservedRows.length + v2Preserved,
        rules_version: OWNER_RULES_VERSION,
        before,
        after,
      };

      if (!apply) throw new DryRunRollback();
    });
  } catch (err) {
    if (!(err instanceof DryRunRollback)) throw err;
  }
  return outcome!;
}
