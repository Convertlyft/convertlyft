/**
 * Ingest v2 — every error kind classified, fingerprinted and stored at ingest
 * (docs/design/errors-room-2026-09-25.md §4 "run at ingest", §5.1, §6, §14; Task 4).
 *
 * The archived ingest route (`.archive/web/app/api/ingest/route.ts`, what customers' tags post to)
 * calls `prepareErrorEvent` BEFORE the insert, so the fingerprint is stored on the event row and never
 * re-derived at read time, then `upsertErrorIssue` for a stored event from somebody who is not the
 * owner. What this replaces grouped only `exception` (two of the three kinds had no issue at all),
 * counted the owner's own visits, and could never un-resolve (`sessions-issues.ts` `upsertIssue`).
 *
 * `errorFacts`, `prepareError` and `matchOwnerRule` are PURE — backfill (Task 6) re-runs them over
 * stored events. Every field is read defensively: the caller sits behind the PUBLIC key.
 */
import { joinNewGroup } from './error-join';
import type { PgDriver } from './driver';
import { errorFingerprint, pathPattern, type Fingerprinted } from './error-fingerprint';
import {
  classifyErrorOwner,
  hostOf,
  isSetAside,
  siteHostsFor,
  storedOwnerSql,
  type ErrorKind,
  type ErrorOwner,
  type LearnedSignature,
  type OwnerFrame,
} from './error-owner';
import { isPreviewHost } from './preview-host';

export interface ErrorFacts {
  kind: ErrorKind; type: string | null; message: string | null; frames: OwnerFrame[];
  url: string | null; status: number | null; browser: string | null; browserVersion: string | null;
  browserArtifact: string | null; pageUrl: string | null;
  /** The tracker's `os`: rule 3 reads it (CVL-513). */
  os?: string | null;
  /** resource only: the failing element's tag ('img', 'script', 'link', … — tracker.ts ~2965). */
  tag?: string | null;
  /** exception only: the line onerror gave with `url` (properties.lineno), for the culprit (CVL-516). */
  line?: number | null;
}
export interface PreparedError extends Fingerprinted {
  kind: ErrorKind; owner: ErrorOwner; reason: string; rulesVersion: string;
  /** CVL-388 S20: an exception that came with at least one frame; null for a file or a request (0388). */
  hasStack: boolean | null;
}
/** What the route carries from before the insert to after it: the prepared error, the owner rule it matched,
 *  and whether its page was a preview host (Task 5, §9.4 — an own visit on the error path only). */
export interface PreparedErrorEvent extends PreparedError { ruleId: string | null; previewHost: boolean }
export interface OwnerRuleRow { id: string; match: 'message' | 'host'; value: string }
/** `siteLive`: the saved address had page loads of its own lately — the evidence preview-host.ts rule 5 needs. */
export interface ErrorContext { siteHosts: string[]; siteLive: boolean; signatures: LearnedSignature[]; rules: OwnerRuleRow[] }

// ------------------------------------------------------------------- facts ---

/** The tracker caps a stack at 30 frames; this bounds a hostile payload, not a real one. */
const MAX_FRAMES = 50;

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
const lineNumber = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : null);
const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

function ownerFrames(raw: unknown): OwnerFrame[] {
  if (!Array.isArray(raw)) return [];
  const out: OwnerFrame[] = [];
  for (const item of raw.slice(0, MAX_FRAMES)) {
    const f = record(item);
    if (!f) continue;
    out.push({
      ...(typeof f.fn === 'string' ? { fn: f.fn } : {}),
      ...(typeof f.file === 'string' ? { file: f.file } : {}),
      ...(typeof f.line === 'number' && Number.isFinite(f.line) ? { line: f.line } : {}),
      // Strict: `in_app: "yes"` is not evidence (§14). The boundary coerces too; stored events predate it.
      in_app: f.in_app === true,
    });
  }
  return out;
}

/**
 * One stored-or-arriving event's error facts, or null when the event is not an error.
 * `exception` reads the exception object's own type and value — the onerror `message` carries
 * Chrome's "Uncaught …" prefix — and falls back to `message` only when there is no object.
 * `resource_error` with `kind: 'http'` is a failed fetch/XHR (a `request`, C2); any other is a
 * `resource`. Neither carries the page it happened on (C4): its `url` is what failed.
 */
export function errorFacts(eventKey: string, properties: Record<string, unknown>): ErrorFacts | null {
  if (eventKey !== 'exception' && eventKey !== 'resource_error') return null;
  const p = record(properties) ?? {};
  const common = { browser: text(p.browser), browserVersion: text(p.browser_version), os: text(p.os), browserArtifact: text(p.browser_artifact) };
  if (eventKey === 'resource_error') {
    const request = p.kind === 'http';
    const status = request && typeof p.status === 'number' && Number.isFinite(p.status) ? Math.trunc(p.status) : null;
    return { kind: request ? 'request' : 'resource', type: null, message: null, frames: [], url: text(p.url), status, ...common, pageUrl: null, tag: text(p.tag), line: null };
  }
  const exc = record(p.exception);
  return {
    kind: 'exception',
    type: exc ? text(exc.type) : null,
    message: exc ? text(exc.value) : text(p.message),
    frames: exc ? ownerFrames(exc.frames) : [],
    url: text(p.source),
    line: lineNumber(p.lineno),
    status: null,
    ...common,
    pageUrl: text(p.url),
  };
}

function routeOf(pageUrl: string | null): string | null {
  if (!pageUrl) return null;
  try {
    return pathPattern(new URL(pageUrl).pathname);
  } catch {
    return null;
  }
}

/** Classify (§4), then fingerprint under the owner the classifier chose (§5.2). A hydration error groups per route pattern. */
export function prepareError(facts: ErrorFacts, ctx: { siteHosts: string[]; signatures: LearnedSignature[] }): PreparedError {
  const { owner, reason, rulesVersion } = classifyErrorOwner({ ...facts, siteHosts: ctx.siteHosts, signatures: ctx.signatures });
  const fp = errorFingerprint({
    kind: facts.kind, owner, siteHosts: ctx.siteHosts, type: facts.type, message: facts.message,
    frames: facts.frames, url: facts.url, status: facts.status, pagePath: routeOf(facts.pageUrl), line: facts.line ?? null,
  });
  return { ...fp, kind: facts.kind, owner, reason, rulesVersion, hasStack: facts.kind === 'exception' ? facts.frames.length > 0 : null };
}

/**
 * The owner's plain-words set-aside rule (§9.3, Q12) this error matches, first created first:
 * "errors saying X" — the words, case-insensitive, in "Type: message"; "errors from scripts on host Y"
 * — exactly that host, on the first frame that names one, else the URL that failed. Never a pattern.
 */
export function matchOwnerRule(rules: readonly OwnerRuleRow[], facts: ErrorFacts): string | null {
  const said = [facts.type, facts.message].filter(Boolean).join(': ').toLowerCase();
  const host = facts.frames.map((f) => hostOf(f.file)).find((h) => h !== null) ?? hostOf(facts.url);
  for (const rule of rules) {
    const value = typeof rule.value === 'string' ? rule.value.trim().toLowerCase() : '';
    if (!value) continue;
    if (rule.match === 'message' ? said.includes(value) : host === value) return rule.id;
  }
  return null;
}

// ----------------------------------------------------------------- context ---

/** The route runs in a warm function; one read per workspace per minute is enough for a site URL and a rule list. */
const CONTEXT_TTL_MS = 60_000;
const contextCache = new Map<string, { at: number; value: ErrorContext }>();

/** How far back a page load on the saved address still shows it is the live site (preview-host.ts rule 5). */
const SITE_LIVE_DAYS = 7;

/**
 * Final review, item 5: is the saved address demonstrably the live site — a page load on one of its
 * hosts, not the owner's own, in the last `SITE_LIVE_DAYS`? The `received_at` bound drops no row
 * (ingest clamps `occurred_at` to at most 5 minutes after it) and prunes old partitions.
 */
async function siteIsLive(driver: PgDriver, workspaceId: string, siteHosts: readonly string[], nowMs: number): Promise<boolean> {
  if (siteHosts.length === 0) return false;
  const [row] = await driver.query<{ live: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM events_v2
       WHERE workspace_id = $1 AND event_key = 'pageview' AND NOT is_internal
         AND occurred_at >= $3::timestamptz - $4::int * interval '1 day'
         AND received_at >= $3::timestamptz - $4::int * interval '1 day' - interval '5 minutes'
         AND lower(substring(properties->>'url' from '^[A-Za-z][A-Za-z0-9+.-]*://([^/?#:@]+)')) = ANY($2::text[])) AS live`,
    [workspaceId, [...siteHosts], new Date(nowMs).toISOString(), SITE_LIVE_DAYS],
  );
  return row?.live === true;
}

export async function errorContextFor(driver: PgDriver, workspaceId: string, siteUrl?: string | null): Promise<ErrorContext> {
  const hit = contextCache.get(workspaceId);
  if (hit && Date.now() - hit.at < CONTEXT_TTL_MS) return hit.value;
  // CVL-462 (c3): ingest passes the site's address from its key lookup; cvl_ingest cannot read workspaces.
  const site = siteUrl !== undefined ? siteUrl
    : (await driver.query<{ site_url: string | null }>(`SELECT site_url FROM workspaces WHERE id = $1`, [workspaceId]))[0]?.site_url;
  const siteHosts = siteHostsFor(site);
  // Global on purpose: one owner's answer places the next customer's error (§4.6).
  const signatures = await driver.query<{ host: string; path_prefix: string; outcome: LearnedSignature['outcome'] }>(
    `SELECT host, path_prefix, outcome FROM error_owner_signatures WHERE removed_at IS NULL`,
  );
  const rules = await driver.query<OwnerRuleRow>(
    `SELECT id, match, value FROM error_owner_rules
      WHERE workspace_id = $1 AND removed_at IS NULL ORDER BY created_at, id`,
    [workspaceId],
  );
  const value: ErrorContext = {
    siteHosts,
    siteLive: await siteIsLive(driver, workspaceId, siteHosts, Date.now()),
    signatures: signatures.map((s) => ({ host: s.host, pathPrefix: s.path_prefix, outcome: s.outcome })),
    rules,
  };
  contextCache.set(workspaceId, { at: Date.now(), value });
  return value;
}

/** CVL-1048 (a): the stored owner of an error fingerprint's issue (storedOwnerSql), or null when there is no issue. */
export async function storedIssueOwner(driver: PgDriver, workspaceId: string, fingerprint: string): Promise<ErrorOwner | null> {
  const [row] = await driver.query<{ owner: ErrorOwner | null }>(`select ${storedOwnerSql('$1::uuid', '$2::text')} as owner`, [workspaceId, fingerprint]);
  return row?.owner ?? null;
}

/** facts -> context -> prepared, plus the owner rule it matches. Null for an event that is not an error. */
export async function prepareErrorEvent(
  driver: PgDriver,
  workspaceId: string,
  eventKey: string,
  properties: Record<string, unknown>,
  siteUrl?: string | null,
): Promise<PreparedErrorEvent | null> {
  const facts = errorFacts(eventKey, properties);
  if (!facts) return null;
  const ctx = await errorContextFor(driver, workspaceId, siteUrl);
  const previewHost = isPreviewHost(facts.pageUrl, ctx.siteHosts, { siteLive: ctx.siteLive });
  return { ...prepareError(facts, ctx), ruleId: matchOwnerRule(ctx.rules, facts), previewHost };
}

// ------------------------------------------------------------------ upsert ---

async function stateActivity(tx: PgDriver, workspaceId: string, fingerprint: string, at: string, from: string | null, to: string, detail: Record<string, unknown>): Promise<void> {
  await tx.exec(
    `INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
     VALUES ($1, $2, $3, 'system', 'state', $4, $5, $6)`,
    [workspaceId, fingerprint, at, from, to, JSON.stringify(detail)],
  );
}

/**
 * The issue a prepared error names, in one transaction (§4.1, §6, §7.1). `at` is the event's own
 * (clamped) time: the room's timelines and the lifecycle read event time.
 *
 *  - New: `new`; set aside by the classifier → `ignored`/`forever`; else matched by a live owner rule →
 *    `ignored`/`by_rule`. A rule prediction row and a state row are written with it.
 *  - Seen again: counts and seen-times advance. The owner is re-placed only while the RULES placed it —
 *    never over an owner's correction or Jev's estimate. A `resolved` issue seen after it was resolved
 *    comes back as `regressed` (`cameBack`); an event from before the resolve does not reopen it.
 *    Coming back spends the fix marker, as the verdict's own "came back" does (§7.3–7.4,
 *    error-verdict-store.ts): the verdict reads only open issues and ingest moves only resolved ones,
 *    so no event both comes back here and reads "seen after the merge" there.
 *    An event from a session that began before the fix marker (`sessionId`, a tab still running the
 *    old code) counts, and reopens nothing — the verdict's own rule.
 *  - Merged: the event counts into the group it was merged into, instead.
 *  - A live owner rule counts every match — unless the classifier set the error aside first.
 *
 * LOCK SCOPE. Rule-matched errors are the noisy stream, and the rule is ONE row shared by every
 * fingerprint it matches. So the rule is never locked inside the issue transaction: liveness is a plain
 * read before it, and match_count is bumped after COMMIT, on its own. Inside, a group seen again takes
 * its row lock in the one UPDATE that advances it, and COMMIT follows.
 */
export async function upsertErrorIssue(
  driver: PgDriver,
  workspaceId: string,
  p: PreparedError,
  level: string | null,
  at: string,
  ruleId: string | null,
  sessionId: string | null = null,
): Promise<{ created: boolean; cameBack: boolean }> {
  // A classifier set-aside wins over a rule; a rule removed inside the 60 s context cache sets nothing aside.
  const byRule = !isSetAside(p.owner) && ruleId !== null && (await driver.query(
    `SELECT 1 FROM error_owner_rules WHERE id = $1 AND workspace_id = $2 AND removed_at IS NULL`,
    [ruleId, workspaceId],
  )).length === 1;
  const outcome = await issueTransaction(driver, workspaceId, p, level, at, byRule ? ruleId : null, sessionId);
  if (byRule) {
    try {
      await driver.exec(
        `UPDATE error_owner_rules SET match_count = match_count + 1
          WHERE id = $1 AND workspace_id = $2 AND removed_at IS NULL`,
        [ruleId, workspaceId],
      );
    } catch (err) {
      // A count is not worth the issue it counts, which is already committed.
      console.error(`error ingest: owner rule count failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // CVL-388 S20-3: a new group that is another report of an open problem joins it (error-join.ts). Only on
  // creation, so one lookup per new group, never per event; a failure leaves the group standing on its own.
  if (outcome.created && p.kind === 'exception' && !byRule && !isSetAside(p.owner)) {
    try {
      await joinNewGroup(driver, workspaceId, p.fingerprint, p.title, at);
    } catch (err) {
      console.error(`error ingest: join failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return outcome;
}

/** The SET both advancing UPDATEs share. `$4` = this is the event's own row, not a merge target. */
/**
 * The rule may re-place an issue only while the rule is still the last word on it: not after an owner
 * or Jev placed it, and not after the sweep's file check (error-lifecycle-store.ts
 * `checkUnconfirmedFiles`) fetched the file — that check writes `owner_source = 'rule'` too, and
 * without this the next failure of the same file put it straight back to `unknown` (2026-10-17).
 */
const RULE_PLACES = `$4::boolean AND owner_source = 'rule' AND COALESCE(owner_reason, '') NOT IN ('resource_confirmed', 'resource_loads', 'resource_missing', 'resource_unanswered')`;
// CVL-388 S20 (0388): one event with a stack is enough for the group to have one; a stackless event never
// takes it away. The flag is the prepared event's own boolean, written as a literal, never caller text.
// CVL-516: a group with no culprit takes the first one an event of it names (groups made before culprits named a
// script or line); one it has is never replaced. `culprit` is the placeholder of the prepared event's own culprit.
const advanceSql = (hasStack: boolean | null, culprit: string | null): string =>
  `${ADVANCE}${hasStack ? ',\n  has_stack     = true' : ''}${culprit ? `,\n  culprit       = COALESCE(culprit, ${culprit})` : ''}`;
const ADVANCE = `
  first_seen    = LEAST(first_seen, $3::timestamptz),
  last_seen     = GREATEST(last_seen, $3::timestamptz),
  event_count   = event_count + 1,
  owner         = CASE WHEN ${RULE_PLACES} THEN $5 ELSE owner END,
  owner_reason  = CASE WHEN ${RULE_PLACES} THEN $6 ELSE owner_reason END,
  rules_version = CASE WHEN ${RULE_PLACES} THEN $7 ELSE rules_version END`;
/** Resolved, and this event is not from before the resolve. */
const CAME_BACK = `status = 'resolved' AND (resolved_at IS NULL OR resolved_at <= $3::timestamptz)`;
/**
 * And the event's session ($8) did not begin before the fix marker: a tab opened before the fix still
 * runs the old code (controller ruling b — the verdict's own rule, error-verdict-store.ts). A session
 * we never recorded counts. Read only on the came-back path, never for an open issue's event.
 */
const FRESH = `(fix_marked_at IS NULL OR NOT EXISTS (SELECT 1 FROM sessions s
  WHERE s.workspace_id = $1 AND s.session_id = $8::text AND s.started_at < fix_marked_at))`;

async function issueTransaction(
  driver: PgDriver,
  workspaceId: string,
  p: PreparedError,
  level: string | null,
  at: string,
  ruleId: string | null,
  sessionId: string | null,
): Promise<{ created: boolean; cameBack: boolean }> {
  return driver.transaction(async (tx) => {
    const setAside = isSetAside(p.owner);
    const status = setAside || ruleId ? 'ignored' : 'new';
    const substatus = setAside ? 'forever' : ruleId ? 'by_rule' : null;

    const inserted = await tx.query(
      `INSERT INTO issue_groups
         (workspace_id, fingerprint, title, culprit, level, first_seen, last_seen, event_count,
          kind, owner, owner_reason, owner_source, rules_version, status, substatus, rule_id, has_stack)
       VALUES ($1, $2, $3, $4, $5, $6, $6, 1, $7, $8, $9, 'rule', $10, $11, $12, $13, $14)
       ON CONFLICT (workspace_id, fingerprint) DO NOTHING
       RETURNING fingerprint`,
      [workspaceId, p.fingerprint, p.title, p.culprit, level, at, p.kind, p.owner, p.reason, p.rulesVersion,
        status, substatus, ruleId, p.hasStack],
    );
    if (inserted.length === 1) {
      await tx.exec(
        `INSERT INTO error_owner_predictions (workspace_id, fingerprint, predicted, source, reason, rules_version)
         VALUES ($1, $2, $3, 'rule', $4, $5)`,
        [workspaceId, p.fingerprint, p.owner, p.reason, p.rulesVersion],
      );
      await stateActivity(tx, workspaceId, p.fingerprint, at, null, status, { owner: p.owner, reason: p.reason, substatus, rule_id: ruleId });
      return { created: true, cameBack: false };
    }

    /**
     * Seen again. Each UPDATE takes the row lock only on the row it changes, so the common case — an
     * open, unmerged group — is ONE statement holding the lock until COMMIT. The resolved form runs only
     * when that misses; under read committed its WHERE is re-checked after any lock wait, so two
     * concurrent events cannot both report "came back".
     *
     * Missing BOTH means no such row — or this event lost that race: its open UPDATE saw `resolved`,
     * and the winner's regression committed before its came-back UPDATE ran. The row is open now, so the
     * open UPDATE is tried once more. Null therefore means "not advanced", never "advanced elsewhere".
     */
    const advance = async (fingerprint: string, own: boolean, unmergedOnly: boolean): Promise<{ cameBack: boolean } | null> => {
      const scope = `workspace_id = $1 AND fingerprint = $2${unmergedOnly ? ' AND merged_into IS NULL' : ''}`;
      const params = [workspaceId, fingerprint, at, own, p.owner, p.reason, p.rulesVersion];
      const culprit = p.culprit ? [p.culprit] : [];
      const open = async () =>
        (await tx.query(`UPDATE issue_groups SET ${advanceSql(p.hasStack, p.culprit ? '$8' : null)} WHERE ${scope} AND NOT (${CAME_BACK}) RETURNING fingerprint`, [...params, ...culprit])).length === 1;
      if (await open()) return { cameBack: false };
      const withSession = [...params, sessionId, ...culprit];
      const back = await tx.query(
        `UPDATE issue_groups SET ${advanceSql(p.hasStack, p.culprit ? '$9' : null)}, status = 'regressed', substatus = NULL, resolved_at = NULL,
           fix_marked_at = NULL, fix_marker_source = NULL, fix_baseline = NULL
          WHERE ${scope} AND ${CAME_BACK} AND ${FRESH} RETURNING fingerprint`,
        withSession,
      );
      if (back.length === 1) {
        await stateActivity(tx, workspaceId, fingerprint, at, 'resolved', 'regressed', {});
        return { cameBack: true };
      }
      // From a tab opened before the fix: it counts, and reopens nothing.
      const stale = await tx.query(
        `UPDATE issue_groups SET ${advanceSql(p.hasStack, p.culprit ? '$9' : null)} WHERE ${scope} AND ${CAME_BACK} AND NOT ${FRESH} RETURNING fingerprint`,
        withSession,
      );
      if (stale.length === 1) return { cameBack: false };
      return (await open()) ? { cameBack: false } : null;
    };
    const exists = async (fingerprint: string) => (await tx.query(
      `SELECT 1 FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [workspaceId, fingerprint])).length === 1;

    const direct = await advance(p.fingerprint, true, true);
    if (direct) return { created: false, ...direct };
    // Merged: count into the target, and never into the merged-away source while its target stands.
    const [row] = await tx.query<{ merged_into: string | null }>(
      `SELECT merged_into FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`,
      [workspaceId, p.fingerprint],
    );
    if (row?.merged_into) {
      const target = await advance(row.merged_into, false, false);
      if (target) return { created: false, ...target };
      if (await exists(row.merged_into)) return { created: false, cameBack: false };
    }
    // A merge whose target is gone counts where it landed rather than nowhere.
    const landed = await advance(p.fingerprint, true, false);
    return { created: false, cameBack: landed?.cameBack ?? false };
  });
}
