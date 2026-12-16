/**
 * Triage writes — the store functions behind the owner's own actions on an issue
 * (docs/design/errors-room-2026-09-25.md §9.3, §4.3, §4.6, §6, §7.4, Q12; Task 8). Every mutating
 * function here is workspace-scoped and returns a plain miss (`false`/`null`/`{ok:false,...}`) for a
 * fingerprint that is not this workspace's, rather than throwing — the same convention `errors.ts`'s
 * `setIssueResolved` and `error-ingest.ts` use: a stranger's fingerprint is never a cross-tenant write.
 *
 * SET ASIDE / BRING BACK move `issue_groups.status` the same two ways the classifier (ingest) and the
 * lifecycle sweep (`error-lifecycle-store.ts`) do — `ignored` with one of the three set-aside forms
 * going in, `new` (first seen within `NEW_ISSUE_WINDOW_MS`) or `ongoing` coming back. The `until_condition`
 * form writes `snooze_until`/`snooze_condition` in the exact shape `error-lifecycle-store.ts`'s
 * `conditionOf` already reads them (`{events}` in the jsonb, `until` on its own column).
 *
 * ANSWER is the ground-truth loop's owner half (§4.6): it corrects `owner`/`owner_source`, closes every
 * OPEN prediction row of the issue with the owner's `truth` (Ruling R4 — rule and Jev predictions alike),
 * and — for `apps`/`platform` only, never `yours` — may teach a GLOBAL path signature from the SAME "top"
 * location the classifier itself decides from (`error-owner.ts` `topLocationFor`). THE WRITE-TIME GUARDS
 * ARE THE SECURITY BOUNDARY (fix round 1, controller ruling): a signature is read by `errorContextFor`
 * for every workspace in the product, so `learnSignature` refuses a workspace with no site hosts of its
 * [removed when published: a note that named a real site or a private business detail]
 * and anything past a 50-signature cap per workspace — belt-and-braces alongside a read-time guard in
 * `error-owner.ts`'s `learnedSignature` rule that never applies a signature to the READING workspace's
 * [removed when published: a note that named a real site or a private business detail]
 *
 * RULES (§9.3, Q12) are plain-words set-aside, matched the same way ingest matches them
 * (`error-ingest.ts` `matchOwnerRule`) — creating one re-tests every currently open issue against it by
 * reading each one's most recent event, exactly the evidence ingest itself reads. Removing one brings
 * back only the issues IT set aside (`substatus = 'by_rule' AND rule_id = <this rule>`), never a
 * manually-set-aside issue that happens to share a status.
 *
 * MERGE keeps the graph FLAT (plan Task 8 brief): merging refuses a target that is itself merged, and
 * merging a SOURCE that other issues already point at re-points those onto the new target in the same
 * transaction — no fingerprint is ever two hops from where its events actually count (ingest's
 * `upsertErrorIssue` only ever follows one hop).
 *
 * markErrorFixed starts the fix clock (§7.3–7.4; Ruling R2, extended by Task 10): earliest marker wins
 * (a later-arriving report of an EARLIER fix never loses to whichever webhook happened to land first),
 * `fix_marker_source` tracks whichever source produced that earliest timestamp, and `fix_baseline` is
 * the issue's rate over the 14 days before it (`error-verdict-store.ts` `fixBaseline`). A marker that
 * starts the clock also writes the chart's `change_markers` line; one that does not writes only its
 * activity row.
 *
 * SIMILAR is a best-effort suggestion, not a boundary: `issue_groups` stores no separate `type`/`message`
 * column (only the combined `title` `error-fingerprint.ts`'s `exceptionTitle` writes as `Type: message`),
 * so "same type" is read back off that convention rather than a stored field.
 */
import type { PgDriver } from './driver';
import { hostOf, isSharedCdnHost, siteHostsFor, topLocationFor, SET_ASIDE_OWNERS, type ErrorOwner } from './error-owner';
import { errorFacts, matchOwnerRule, type OwnerRuleRow } from './error-ingest';
import { normalizeMessage } from './error-fingerprint';
import { NEW_ISSUE_WINDOW_MS } from './errors';
import { fixBaseline } from './error-verdict-store';

const NEW_WINDOW = `${NEW_ISSUE_WINDOW_MS} milliseconds`;
const SET_ASIDE_SQL = SET_ASIDE_OWNERS.map((o) => `'${o}'`).join(', ');

async function activity(
  tx: PgDriver, workspaceId: string, fingerprint: string, at: string, actor: string, kind: string,
  from: string | null, to: string | null, detail: Record<string, unknown> = {},
): Promise<void> {
  await tx.exec(
    `INSERT INTO issue_activity (workspace_id, fingerprint, at, actor, kind, from_value, to_value, detail)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [workspaceId, fingerprint, at, actor, kind, from, to, JSON.stringify(detail)],
  );
}

// ------------------------------------------------------------------ set aside / bring back ---

export type SetAsideForm = 'forever' | 'until_escalating' | 'until_condition';
export interface SetAsideCondition { events?: number; until?: string }

/** §9.3 "Set aside everything like this" target, and the single-issue toggle. Idempotent: setting
 *  aside an already-ignored issue just rewrites its form. Returns false for an unknown fingerprint. */
export async function setAsideIssue(
  driver: PgDriver, workspaceId: string, fingerprint: string,
  form: SetAsideForm, condition: SetAsideCondition | null, at: string,
): Promise<boolean> {
  const snoozeUntil = form === 'until_condition' ? condition?.until ?? null : null;
  const snoozeCondition = form === 'until_condition' && typeof condition?.events === 'number'
    ? JSON.stringify({ events: condition.events }) : null;
  return driver.transaction(async (tx) => {
    const [before] = await tx.query<{ status: string }>(
      `SELECT status FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [workspaceId, fingerprint],
    );
    if (!before) return false;
    await tx.exec(
      `UPDATE issue_groups SET status = 'ignored', substatus = $3, snooze_until = $4::timestamptz,
         snooze_condition = $5::jsonb, rule_id = NULL
       WHERE workspace_id = $1 AND fingerprint = $2`,
      [workspaceId, fingerprint, form, snoozeUntil, snoozeCondition],
    );
    // The condition rides on the row (Task 19 fix round 1), so the timeline can say "until 7 Oct" rather
    // than a vague "until your condition" — the issue's own columns are cleared once it comes back.
    const until = form === 'until_condition' ? { until: snoozeUntil, events: condition?.events ?? null } : {};
    await activity(tx, workspaceId, fingerprint, at, 'owner', 'state', before.status, 'ignored', { substatus: form, ...until });
    return true;
  });
}

/** One issue, brought back from `ignored`: `new` while inside `NEW_ISSUE_WINDOW_MS` of its first
 *  sighting, else `ongoing` — the same rule `errors.ts`'s `setIssueResolved` reopens with, and the same
 *  one an owner's set-aside snooze itself expires into (`error-lifecycle.ts`, §7.1). Null (not a miss
 *  worth a distinct status) when the issue is not currently set aside, or does not exist. */
async function bringBackOne(tx: PgDriver, workspaceId: string, fingerprint: string, at: string): Promise<'new' | 'ongoing' | null> {
  const rows = await tx.query<{ status: string }>(
    `UPDATE issue_groups SET
       status = CASE WHEN first_seen >= $3::timestamptz - $4::interval THEN 'new' ELSE 'ongoing' END,
       substatus = NULL, snooze_until = NULL, snooze_condition = NULL, rule_id = NULL
     WHERE workspace_id = $1 AND fingerprint = $2 AND status = 'ignored'
     RETURNING status`,
    [workspaceId, fingerprint, at, NEW_WINDOW],
  );
  if (rows.length !== 1) return null;
  await activity(tx, workspaceId, fingerprint, at, 'owner', 'state', 'ignored', rows[0]!.status);
  return rows[0]!.status as 'new' | 'ongoing';
}

/** The undo behind the toast. */
export async function bringBackIssue(driver: PgDriver, workspaceId: string, fingerprint: string, at: string): Promise<'new' | 'ongoing' | null> {
  return driver.transaction((tx) => bringBackOne(tx, workspaceId, fingerprint, at));
}

// -------------------------------------------------------------------------------------- answer ---

export type AnswerOwner = 'yours' | 'apps' | 'platform';

/** The location a signature is learned from: the SAME "top" location the classifier itself decides
 *  from (`error-owner.ts` `topLocationFor` — a failed dynamic import's own module, else the innermost
 *  frame, else the url), never a simplified re-derivation (fix round 1, controller ruling f). Not the
 *  `culprit` column, which only ever holds a frame already on the SITE's own host, per
 *  error-fingerprint.ts. */
async function topLocationOf(tx: PgDriver, workspaceId: string, fingerprint: string): Promise<string | null> {
  const [event] = await tx.query<{ event_key: string; properties: Record<string, unknown> }>(
    `SELECT event_key, properties FROM events_v2
      WHERE workspace_id = $1 AND issue_fingerprint = $2
      ORDER BY occurred_at DESC LIMIT 1`,
    [workspaceId, fingerprint],
  );
  if (!event) return null;
  const facts = errorFacts(event.event_key, event.properties ?? {});
  return facts ? topLocationFor({ message: facts.message, frames: facts.frames, url: facts.url }) : null;
}

const firstPathSegment = (pathname: string): string => {
  const seg = pathname.split('/').filter(Boolean)[0];
  return seg ? `/${seg}` : '/';
};

/** The cap on how many active signatures one workspace's answers may have taught, ever (fix round 1,
 *  controller ruling d) — a hard bound on the blast radius of one workspace being wrong or hostile. */
const MAX_SIGNATURES_PER_WORKSPACE = 50;

/* [removed when published: a note that named a real site or a private business detail]
 *  learned signature must never be able to relabel another Convertlyft customer's own code, honestly
 *  taught (a vendor happens to also be a customer) or planted on purpose by a hostile workspace. */
async function isAnySiteHost(tx: PgDriver, host: string): Promise<boolean> {
  const rows = await tx.query<{ site_url: string }>(
    `SELECT DISTINCT site_url FROM workspaces WHERE site_url IS NOT NULL AND site_url <> ''`,
  );
  return rows.some((r) => siteHostsFor(r.site_url).includes(host));
}

/**
 * apps/platform only. Fix round 1 (controller ruling) — a signature is GLOBAL and is read by every
 * workspace's classifier context (`error-ingest.ts` `errorContextFor`), so a wrong or hostile one does
 * not just misclassify the answering workspace's own next event — it misclassifies every OTHER
 * customer's. Refuses silently (never fails the owner's answer) when:
 *  (a) this workspace has no site hosts of its own — `siteHostsFor(null) = []`, and a workspace that
 *      cannot even be placed on a host cannot be trusted to say what is NOT theirs either;
 * [removed when published: a note that named a real site or a private business detail]
 *  (c) the location is the bare host root — a path_prefix of `/` would match the WHOLE host, not one
 *      script on it;
 *  (d) this workspace has already taught `MAX_SIGNATURES_PER_WORKSPACE` active signatures;
 *  (e) the host is a shared multi-tenant CDN (`isSharedCdnHost`) — its paths are every tenant's own files.
 */
async function learnSignature(
  tx: PgDriver, workspaceId: string, fingerprint: string, outcome: 'apps' | 'platform', at: string,
): Promise<void> {
  const [ws] = await tx.query<{ site_url: string | null }>(`SELECT site_url FROM workspaces WHERE id = $1`, [workspaceId]);
  const siteHosts = siteHostsFor(ws?.site_url ?? null);
  if (siteHosts.length === 0) return; // (a)
  const location = await topLocationOf(tx, workspaceId, fingerprint);
  const host = hostOf(location);
  if (host === null || siteHosts.includes(host)) return; // [removed when published: a note that named a real site or a private business detail]
  if (isSharedCdnHost(host)) return; // (e)
  let pathname = '/';
  try { pathname = new URL(location!).pathname; } catch { /* keep '/' */ }
  const pathPrefix = firstPathSegment(pathname);
  if (pathPrefix === '/') return; // (c) — never the whole host
  if (await isAnySiteHost(tx, host)) return; // (b)
  const [count] = await tx.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM error_owner_signatures WHERE learned_from_workspace = $1 AND removed_at IS NULL`,
    [workspaceId],
  );
  if (count!.n >= MAX_SIGNATURES_PER_WORKSPACE) return; // (d)
  await tx.exec(
    `INSERT INTO error_owner_signatures (host, path_prefix, outcome, learned_from_workspace, learned_from_fingerprint)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (host, path_prefix) WHERE removed_at IS NULL DO NOTHING`,
    [host, pathPrefix, outcome, workspaceId, fingerprint],
  );
  void at; // reserved for a future "learned_at" column; the row's own created_at covers it today
}

/** "Whose code is this" — the owner's correction (or first answer, for `unknown`). Ruling R4: truth is
 *  written on every OPEN prediction of the issue, rule and Jev alike, so both keep score against real
 *  answers. Returns false for an unknown fingerprint. */
export async function answerIssueOwner(
  driver: PgDriver, workspaceId: string, fingerprint: string, owner: AnswerOwner, at: string, userId: string | null,
): Promise<boolean> {
  return driver.transaction(async (tx) => {
    const [before] = await tx.query<{ owner: ErrorOwner }>(
      `SELECT owner FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`, [workspaceId, fingerprint],
    );
    if (!before) return false;
    await tx.exec(
      `UPDATE issue_groups SET owner = $3, owner_source = 'owner' WHERE workspace_id = $1 AND fingerprint = $2`,
      [workspaceId, fingerprint, owner],
    );
    await tx.exec(
      `UPDATE error_owner_predictions SET truth = $3, truth_at = $4::timestamptz, truth_by = $5
        WHERE workspace_id = $1 AND fingerprint = $2 AND truth IS NULL`,
      [workspaceId, fingerprint, owner, at, userId],
    );
    await activity(tx, workspaceId, fingerprint, at, 'owner', 'owner', before.owner, owner);
    if (owner !== 'yours') await learnSignature(tx, workspaceId, fingerprint, owner, at);
    return true;
  });
}

// ----------------------------------------------------------------------------------------- rules ---

export interface OwnerRuleListRow { id: string; match: 'message' | 'host'; value: string; created_at: string; match_count: number }

/** Settings' list: every live rule, with its match count and date. */
export async function listOwnerRules(driver: PgDriver, workspaceId: string): Promise<OwnerRuleListRow[]> {
  return driver.query<OwnerRuleListRow>(
    `SELECT id, match, value, created_at, match_count FROM error_owner_rules
      WHERE workspace_id = $1 AND removed_at IS NULL ORDER BY created_at DESC`,
    [workspaceId],
  );
}

/** "Set aside everything like this": creates the rule, then re-tests every currently open, not
 *  already-set-aside issue against it — reading each one's most recent event through the exact same
 *  `matchOwnerRule` ingest itself matches new events with, so a rule set aside "now" and a rule matched
 *  "from here on" never disagree. Returns the count of issues it just set aside. */
export async function createOwnerRule(
  driver: PgDriver, workspaceId: string, match: 'message' | 'host', value: string, at: string, createdBy: string | null,
): Promise<{ id: string; matchCount: number }> {
  return driver.transaction(async (tx) => {
    const [rule] = await tx.query<{ id: string }>(
      `INSERT INTO error_owner_rules (workspace_id, match, value, created_by) VALUES ($1, $2, $3, $4) RETURNING id`,
      [workspaceId, match, value, createdBy],
    );
    const ruleId = rule!.id;
    const row: OwnerRuleRow = { id: ruleId, match, value };
    const candidates = await tx.query<{ fingerprint: string; status: string }>(
      `SELECT fingerprint, status FROM issue_groups
        WHERE workspace_id = $1 AND status <> 'resolved' AND status <> 'ignored'
          AND merged_into IS NULL AND owner NOT IN (${SET_ASIDE_SQL})`,
      [workspaceId],
    );
    let matchCount = 0;
    for (const c of candidates) {
      // eslint-disable-next-line no-await-in-loop -- one workspace's currently-open issues; see file header.
      const [event] = await tx.query<{ event_key: string; properties: Record<string, unknown> }>(
        `SELECT event_key, properties FROM events_v2
          WHERE workspace_id = $1 AND issue_fingerprint = $2 ORDER BY occurred_at DESC LIMIT 1`,
        [workspaceId, c.fingerprint],
      );
      if (!event) continue;
      const facts = errorFacts(event.event_key, event.properties ?? {});
      if (!facts || matchOwnerRule([row], facts) === null) continue;
      // eslint-disable-next-line no-await-in-loop
      await tx.exec(
        `UPDATE issue_groups SET status = 'ignored', substatus = 'by_rule', rule_id = $3
          WHERE workspace_id = $1 AND fingerprint = $2`,
        [workspaceId, c.fingerprint, ruleId],
      );
      // kind = 'state', to_value = 'ignored' — the exact shape `error-lifecycle-store.ts`'s sweep (and
      // ingest's own `stateActivity`) mark every move into `ignored` with; the rule is in `detail`.
      // eslint-disable-next-line no-await-in-loop
      await activity(tx, workspaceId, c.fingerprint, at, 'owner', 'state', c.status, 'ignored', { substatus: 'by_rule', rule_id: ruleId, match, value });
      matchCount++;
    }
    // fix round 1 (controller ruling, IMPORTANT 3) — `error_owner_rules.match_count` stays ingest's own
    // per-EVENT counter (`error-ingest.ts` `upsertErrorIssue` increments it once per matching event,
    // after COMMIT). The issues-set-aside count this call just produced is a different unit — how many
    // ISSUES, not events — and is returned to the caller as `matchCount`, never folded into that column.
    return { id: ruleId, matchCount };
  });
}

/** Removes the rule and brings back every issue IT set aside (`substatus = 'by_rule' AND rule_id =
 *  <this rule>`) — never a manually set-aside issue, even one that happens to be `ignored` too. */
export async function removeOwnerRule(
  driver: PgDriver, workspaceId: string, ruleId: string, at: string,
): Promise<{ removed: boolean; broughtBack: number }> {
  return driver.transaction(async (tx) => {
    const removed = await tx.query<{ id: string }>(
      `UPDATE error_owner_rules SET removed_at = $3::timestamptz
        WHERE workspace_id = $1 AND id = $2 AND removed_at IS NULL RETURNING id`,
      [workspaceId, ruleId, at],
    );
    if (removed.length !== 1) return { removed: false, broughtBack: 0 };
    const caught = await tx.query<{ fingerprint: string }>(
      `SELECT fingerprint FROM issue_groups
        WHERE workspace_id = $1 AND status = 'ignored' AND substatus = 'by_rule' AND rule_id = $2`,
      [workspaceId, ruleId],
    );
    let broughtBack = 0;
    for (const { fingerprint } of caught) {
      // eslint-disable-next-line no-await-in-loop -- bounded by this one rule's own matches.
      if (await bringBackOne(tx, workspaceId, fingerprint, at)) broughtBack++;
    }
    return { removed: true, broughtBack };
  });
}

// ------------------------------------------------------------------------------- merge / unmerge ---

export type MergeFailure = 'not_found' | 'target_not_found' | 'self' | 'target_merged';
export type MergeResult = { ok: true } | { ok: false; reason: MergeFailure };

/** §6 manual merge. Keeps the graph FLAT (plan Task 8 brief): a target that is itself merged is
 *  refused — merge into ITS target instead — and merging a source that other issues already point at
 *  re-points every one of them onto the new target in the same transaction, so nothing is ever two
 *  hops from where ingest actually counts it (`error-ingest.ts` follows merged_into exactly one hop). */
export async function mergeIssues(
  driver: PgDriver, workspaceId: string, fingerprint: string, into: string, at: string,
  // CVL-388 S20-3: an automatic join (error-join.ts) is the system's, and says so in its activity row.
  by: { actor: 'owner' | 'system'; detail?: Record<string, unknown> } = { actor: 'owner' },
): Promise<MergeResult> {
  if (fingerprint === into) return { ok: false, reason: 'self' };
  return driver.transaction(async (tx) => {
    const [source] = await tx.query<{ fingerprint: string }>(
      `SELECT fingerprint FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2 FOR UPDATE`,
      [workspaceId, fingerprint],
    );
    if (!source) return { ok: false, reason: 'not_found' };
    const [target] = await tx.query<{ fingerprint: string; merged_into: string | null }>(
      `SELECT fingerprint, merged_into FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2 FOR UPDATE`,
      [workspaceId, into],
    );
    if (!target) return { ok: false, reason: 'target_not_found' };
    if (target.merged_into !== null) return { ok: false, reason: 'target_merged' };
    await tx.exec(
      `UPDATE issue_groups SET merged_into = $3 WHERE workspace_id = $1 AND merged_into = $2`,
      [workspaceId, fingerprint, into],
    );
    await tx.exec(
      `UPDATE issue_groups SET merged_into = $3 WHERE workspace_id = $1 AND fingerprint = $2`,
      [workspaceId, fingerprint, into],
    );
    await activity(tx, workspaceId, fingerprint, at, by.actor, 'merge', null, into, by.detail ?? {});
    return { ok: true };
  });
}

/** Undoes a merge: this fingerprint stands alone again. A fingerprint that was never merged (or does
 *  not exist) is a miss, not a no-op success. */
export async function unmergeIssues(
  driver: PgDriver, workspaceId: string, fingerprint: string, at: string,
  // Review of #2192: the bulk undo of the sweep's joins is the system's, and says so in its activity row.
  by: { actor: 'owner' | 'system'; detail?: Record<string, unknown> } = { actor: 'owner' },
): Promise<boolean> {
  return driver.transaction(async (tx) => {
    const rows = await tx.query<{ merged_into: string }>(
      `UPDATE issue_groups SET merged_into = NULL
        WHERE workspace_id = $1 AND fingerprint = $2 AND merged_into IS NOT NULL
        RETURNING merged_into`,
      [workspaceId, fingerprint],
    );
    if (rows.length !== 1) return false;
    await activity(tx, workspaceId, fingerprint, at, by.actor, 'unmerge', rows[0]!.merged_into, null, by.detail ?? {});
    return true;
  });
}

// -------------------------------------------------------------------------------- markErrorFixed ---

export type FixMarkerSource = 'pr_merged' | 'commit' | 'button' | 'mcp';

/** Who is reporting the fix, for the activity row's actor — the same three the `issue_activity` actor
 *  vocabulary carries for these sources (`system`/`owner`/`github`/`mcp`, migration 0174). */
function actorFor(source: FixMarkerSource): 'owner' | 'github' | 'mcp' {
  if (source === 'button') return 'owner';
  if (source === 'mcp') return 'mcp';
  return 'github';
}

/**
 * §7.4 "what starts the clock" (controller ruling a, Task 10 fix round 1). A merge or commit says the
 * code changed; the button or the owner's MCP call says it is LIVE. So a marker starts the clock when:
 *  - there is none yet; or
 *  - it is a deploy (`button`, `mcp`) and the one there is merge-only (`pr_merged`, `commit`) — the deploy
 *    REPLACES it, at its own time, whatever the merge's time: this is the answer to "Seen after the
 *    merge. Is the fix live yet?"; or
 *  - it is the same class as the one there, and earlier (a later-arriving report of an earlier fix).
 * A merge-only marker never displaces a deploy marker. A marker that starts the clock also:
 *  - stores `fix_baseline` over the 14 days before IT (§7.3) — an earlier marker re-reads its own days;
 *  - writes the chart's `change_markers` line, named by the issue's short ref (`CVL-E` + the first 8 hex
 *    of the fingerprint, Ruling R3): source `button` for the button and MCP, `release` for a merge or
 *    commit (the shared table allows only those two). The table keeps one `release` line per note, so
 *    an earlier merge or commit MOVES the issue's line rather than adding a second one.
 * A marker that does not start the clock writes only its activity row. The verdict's "came back"
 * spends the marker (`error-verdict-store.ts`), so the next fix starts its own clock.
 *
 * `detail` rides on the activity row this call always writes (Task 11): the GitHub webhook stamps its
 * delivery id there so a retried delivery can be told apart from a new one, without a second table.
 */
export async function markErrorFixed(
  driver: PgDriver, workspaceId: string, fingerprint: string, source: FixMarkerSource, at: string,
  detail: Record<string, unknown> = {},
): Promise<string | null> {
  return driver.transaction(async (tx) => {
    // The row lock serialises two reports of the same fix.
    const [row] = await tx.query<{ starts: boolean; fix_marked_at: Date | string | null }>(
      `SELECT fix_marked_at, (
           fix_marked_at IS NULL
           OR ($4::text IN ('button', 'mcp') AND fix_marker_source IN ('pr_merged', 'commit'))
           OR (($4::text IN ('button', 'mcp')) = (fix_marker_source IN ('button', 'mcp')) AND $3::timestamptz < fix_marked_at)
         ) AS starts
         FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2 FOR UPDATE`,
      [workspaceId, fingerprint, at, source],
    );
    if (!row) return null;
    // The marker actually in force after this call — `at` only when THIS call moved it earlier;
    // otherwise whatever was already stored (fix round 1 promoted minor: the route reports the real
    // stored value, never just echoing back the moment of this particular press).
    // pg returns a timestamptz as a Date: the stored one goes back as its ISO string (ruling c).
    const fixMarkedAt = row.starts ? at : new Date(row.fix_marked_at!).toISOString();
    if (row.starts) {
      const baseline = await fixBaseline(tx, workspaceId, fingerprint, at);
      await tx.exec(
        `UPDATE issue_groups SET fix_marked_at = $3::timestamptz, fix_marker_source = $4, fix_baseline = $5::jsonb
          WHERE workspace_id = $1 AND fingerprint = $2`,
        [workspaceId, fingerprint, at, source, JSON.stringify(baseline)],
      );
      await tx.exec(
        `INSERT INTO change_markers (workspace_id, marked_at, note, source) VALUES ($1, $2::timestamptz, $3, $4)
         ON CONFLICT (workspace_id, note) WHERE source = 'release' DO UPDATE SET marked_at = EXCLUDED.marked_at`,
        [workspaceId, at, `CVL-E${fingerprint.slice(0, 8)}`, source === 'button' || source === 'mcp' ? 'button' : 'release'],
      );
    }
    await activity(tx, workspaceId, fingerprint, at, actorFor(source), 'fix_marker', null, source, detail);
    return fixMarkedAt;
  });
}

// ------------------------------------------------------------------------------------- similar ---

export interface SimilarIssueRow {
  fingerprint: string; title: string; culprit: string | null; kind: string; status: string;
  last_seen: string; event_count: number;
}

/** `title` is `${type}: ${message}` (or just one of them) by `error-fingerprint.ts`'s own convention —
 *  the same shape this splits back apart, since `issue_groups` stores no separate type/message column. */
function titleParts(title: string): { type: string; message: string } {
  const m = /^([A-Za-z_$][\w$]*): ([\s\S]*)$/.exec(title);
  return m ? { type: m[1]!, message: m[2]! } : { type: '', message: title };
}

/** The path out of a `culprit` of the shape `fn (path)` — see `error-fingerprint.ts` `exceptionFingerprint`. */
function culpritPath(culprit: string | null): string | null {
  const m = culprit === null ? null : /\(([^)]*)\)\s*$/.exec(culprit);
  return m ? m[1]! : null;
}

/** §6 "similar issues suggested" — up to 5 open issues of the same kind and the title's own type,
 *  sharing either a culprit path or a Sentry-normalised message. A best-effort suggestion, not a
 *  grouping decision: nothing here changes what ingest does with the next event. OPEN means not
 *  resolved, not merged and not set aside (plan Task 8; error-detail redesign, change 12): merging into
 *  a set-aside error would take an error in the owner's code out of the count. The read looks at the
 *  200 most recently seen of them, which the merge dialog says. */
export const SIMILAR_LOOKS_AT = 200;
export async function similarIssues(
  driver: PgDriver, workspaceId: string, fingerprint: string, limit = 5,
): Promise<SimilarIssueRow[]> {
  const [self] = await driver.query<{ kind: string; title: string; culprit: string | null }>(
    `SELECT kind, title, culprit FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2`,
    [workspaceId, fingerprint],
  );
  if (!self) return [];
  const { type, message } = titleParts(self.title);
  const normalized = normalizeMessage(message);
  const path = culpritPath(self.culprit);
  const candidates = await driver.query<SimilarIssueRow & { title: string; culprit: string | null }>(
    `SELECT fingerprint, title, culprit, kind, status, last_seen, event_count FROM issue_groups
      WHERE workspace_id = $1 AND fingerprint <> $2 AND kind = $3 AND status NOT IN ('resolved', 'ignored')
        AND merged_into IS NULL AND owner NOT IN (${SET_ASIDE_SQL})
      ORDER BY last_seen DESC LIMIT ${SIMILAR_LOOKS_AT}`,
    [workspaceId, fingerprint, self.kind],
  );
  const out: SimilarIssueRow[] = [];
  for (const c of candidates) {
    const parts = titleParts(c.title);
    if (parts.type !== type) continue;
    const cPath = culpritPath(c.culprit);
    const sameCulprit = path !== null && cPath !== null && cPath === path;
    const sameMessage = normalizeMessage(parts.message) === normalized;
    if (!sameCulprit && !sameMessage) continue;
    out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}
