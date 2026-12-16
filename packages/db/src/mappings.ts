import type { PgDriver } from './driver';
import {
  fitTemplateToSite,
  matchesHrefPatterns,
  matchesPathPatterns,
  normalizePath,
  TEMPLATE_MAPPINGS,
  type FunnelTemplate,
  type StageRule,
} from './stage-rules';
import { FORM_EVENT_KEYS, formEventIsIntent, type FormReadCache } from './page-types/form-store';

/**
 * CVL-65 / S3 — event_mappings queries: rule-aware ingest stage resolution,
 * template seeding, and the write-seam upserts. Rules are evaluated at ingest
 * only (forward-only stamping): stored event rows are never re-resolved.
 */

export interface StageResolution {
  stageId: string;
  stageKey: string;
}

export interface StageResolutionContext {
  /** Which workspace key authenticated the ingest call. */
  keyType?: 'public' | 'secret';
  /** The event's (already validated) properties bag. */
  properties?: Record<string, unknown>;
  /** Canonical (clamped) client timestamp — orders the session lookback. */
  occurredAt?: string;
  /**
   * B4: one request's mapping reads, keyed by workspace + event key. Mappings
   * do not change inside a request, so a batch reads each event key's once.
   * Rules are still evaluated per event (the session lookback reads events).
   */
  candidateCache?: Map<string, Promise<MappingCandidate[]>>;
  /**
   * PT25: one request's form reads, keyed by workspace + page path. A batch with many form events on one
   * page reads that page's forms once (form-store.ts formEventIsIntent).
   */
  formCache?: FormReadCache;
  /**
   * CVL-442 S11: awaited right before the session lookback reads stored events, so a batched ingest
   * can first store the events it is still holding (the per-event path has stored them by then).
   */
  beforeEventsRead?: () => Promise<void>;
}

export interface MappingCandidate {
  stage_id: string;
  stage_key: string;
  rule: StageRule | null;
}

/**
 * Resolve an event to a stage via the workspace's mappings. Candidates are
 * evaluated DEEPEST stage first (position desc) and the first whose rule
 * matches wins — so a 2nd product view resolves Consideration over Interest,
 * and a plain awareness pageview only when no rule row matched. Rows with a
 * rule outrank rule-less rows at equal depth. No match -> null (stored
 * unmapped).
 */
export async function resolveStage(
  db: PgDriver,
  workspaceId: string,
  eventKey: string,
  ctx: StageResolutionContext = {},
): Promise<StageResolution | null> {
  const read = () =>
    db.query<MappingCandidate>(
      `SELECT s.id AS stage_id, s.key AS stage_key, m.rule
       FROM event_mappings m JOIN stages s ON s.id = m.stage_id
       WHERE m.workspace_id = $1 AND m.event_key = $2
       ORDER BY s.position DESC, (m.rule IS NULL) ASC, s.id ASC`,
      [workspaceId, eventKey],
    );
  let candidates: MappingCandidate[];
  if (ctx.candidateCache) {
    const k = `${workspaceId}:${eventKey}`;
    let hit = ctx.candidateCache.get(k);
    if (!hit) {
      hit = read();
      ctx.candidateCache.set(k, hit);
    }
    candidates = await hit;
  } else {
    candidates = await read();
  }
  const props = ctx.properties ?? {};
  const path = typeof props.path === 'string' ? props.path : null;
  const sessionId = typeof props.session_id === 'string' ? props.session_id : null;
  // PT25: a form event from a form that is not intent (a newsletter, a search box, a log-in, other) does
  // not take a rule-less Intent mapping (the lead-gen template's form_submit → Intent). Read once per
  // request and page (ctx.formCache), only when such a candidate is reached; a form we cannot match, or a
  // read that fails, counts, as before. A sent form the owner counts as the result (result-counting.ts) keeps the same
  // rule on the Purchase step: a newsletter box never becomes an enquiry.
  let formIntent: Promise<boolean> | null = null;
  const isFormEvent = (FORM_EVENT_KEYS as readonly string[]).includes(eventKey);
  for (const candidate of candidates) {
    if (isFormEvent && candidate.rule === null && (candidate.stage_key === 'intent' || candidate.stage_key === 'purchase')) {
      formIntent ??= formEventIsIntent(db, workspaceId, props, ctx.formCache);
      if (!(await formIntent)) continue;
    }
    if (await ruleMatches(db, workspaceId, eventKey, candidate.rule, ctx, path, sessionId)) {
      return { stageId: candidate.stage_id, stageKey: candidate.stage_key };
    }
  }
  return null;
}

async function ruleMatches(
  db: PgDriver,
  workspaceId: string,
  eventKey: string,
  rule: StageRule | null,
  ctx: StageResolutionContext,
  path: string | null,
  sessionId: string | null,
): Promise<boolean> {
  if (rule === null) return true;
  switch (rule.type) {
    case 'path_pattern':
      return path !== null && matchesPathPatterns(path, rule.patterns);
    case 'session_lookback':
      // 2nd-or-later matching view within the SAME session. Without a
      // session (or on the session's first matching view) the next candidate
      // (the Interest path rule) takes it.
      if (path === null || sessionId === null || !ctx.occurredAt) return false;
      if (!matchesPathPatterns(path, rule.patterns)) return false;
      await ctx.beforeEventsRead?.();
      return (
        (await countPriorPathEvents(db, workspaceId, sessionId, eventKey, rule.patterns, ctx.occurredAt)) >= 1
      );
    case 'href_pattern': {
      const href = extractHref(ctx.properties ?? {});
      return href !== null && matchesHrefPatterns(href, rule.patterns);
    }
    case 'secret_key':
      return ctx.keyType === 'secret';
  }
}

/** Click href: top-level (dedicated events) or the autocapture element chain. */
function extractHref(props: Record<string, unknown>): string | null {
  if (typeof props.href === 'string') return props.href;
  const elements = props.elements;
  if (Array.isArray(elements)) {
    const first = elements[0] as { href?: unknown } | undefined;
    if (first && typeof first.href === 'string') return first.href;
  }
  return null;
}

/**
 * Count the session's PRIOR events on the rule's paths, in client event
 * timestamp order (strict `<`, so a deduplicated replay — same occurred_at —
 * never counts itself). Index-served: idx_events_v2_ws_session narrows to
 * the session's own rows; the received_at floor lets the planner prune old
 * partitions (a session never spans anywhere near 48h).
 */
async function countPriorPathEvents(
  db: PgDriver,
  workspaceId: string,
  sessionId: string,
  eventKey: string,
  patterns: string[],
  beforeIso: string,
): Promise<number> {
  const pathConditions: string[] = [];
  const params: unknown[] = [workspaceId, sessionId, eventKey, beforeIso];
  for (const pattern of patterns) {
    const normalized = normalizePath(pattern);
    // CVL-106: an empty pattern ("/" and friends) would make the
    // starts_with below true for every row in the session. matchesPathPatterns
    // ignores it, so this must too — the two have to agree pattern for
    // pattern, or a mixed list promotes a stage a view early.
    if (normalized === '') continue;
    const i = params.push(normalized);
    // starts_with(), never LIKE: patterns are owner-authored literals, so a
    // "%" or "_" in one is a character, not a wildcard. starts_with is the
    // exact SQL twin of matchesPathPatterns' JS `startsWith` — one rule, one
    // semantics on both the current event and this prior count.
    pathConditions.push(`(norm.path = $${i} OR starts_with(norm.path, $${i} || '/'))`);
  }
  // Nothing left to match. matchesPathPatterns already refused this event, so
  // the caller cannot get here — but an empty WHERE is a syntax error, not a
  // zero, and this is the one place that would find out at runtime.
  if (pathConditions.length === 0) return 0;
  const rows = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n
     FROM (
       SELECT regexp_replace(split_part(split_part(lower(e.path), '?', 1), '#', 1), '/+$', '') AS path
       FROM events_v2 e
       WHERE e.workspace_id = $1
         AND e.session_id = $2
         AND e.event_key = $3
         AND e.occurred_at < $4::timestamptz
         AND e.received_at >= $4::timestamptz - interval '48 hours'
         AND e.path IS NOT NULL
     ) norm
     WHERE ${pathConditions.join(' OR ')}`,
    params,
  );
  return rows[0]?.n ?? 0;
}

/** event_key -> stage_key pairs, rules ignored (workspace seed assertions). */
export async function listMappings(
  db: PgDriver,
  workspaceId: string,
): Promise<Array<{ event_key: string; stage_key: string }>> {
  return db.query<{ event_key: string; stage_key: string }>(
    `SELECT m.event_key, s.key AS stage_key
     FROM event_mappings m JOIN stages s ON s.id = m.stage_id
     WHERE m.workspace_id = $1 ORDER BY m.event_key ASC`,
    [workspaceId],
  );
}

/**
 * S4: does this workspace map ANY event key to the given stage? The KPI
 * header asks it about Purchase: a workspace that maps nothing to Purchase
 * cannot have a conversion rate, so the tile renders its zero state instead
 * of a fabricated 0% (PRD "KPI definitions").
 */
export async function hasStageMapping(
  db: PgDriver,
  workspaceId: string,
  stageId: string,
): Promise<boolean> {
  const rows = await db.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM event_mappings WHERE workspace_id = $1 AND stage_id = $2`,
    [workspaceId, stageId],
  );
  return (rows[0]?.n ?? 0) > 0;
}

/**
 * Add or replace a PLAIN event_key -> stage mapping (pre-rule semantics: one
 * stage per key). Rule rows for the key are left alone — those are managed
 * through setMappingRule / deleteMapping.
 */
export async function upsertEventMapping(
  db: PgDriver,
  workspaceId: string,
  eventKey: string,
  stageId: string,
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.exec(
      `DELETE FROM event_mappings WHERE workspace_id = $1 AND event_key = $2 AND rule IS NULL`,
      [workspaceId, eventKey],
    );
    await tx.exec(
      `INSERT INTO event_mappings (workspace_id, event_key, stage_id) VALUES ($1, $2, $3)
       ON CONFLICT (workspace_id, event_key, stage_id) DO UPDATE SET rule = NULL`,
      [workspaceId, eventKey, stageId],
    );
  });
}

export interface MappingRow {
  event_key: string;
  stage_id: string;
  stage_key: string;
  rule: StageRule | null;
}

/** All mappings incl. rules, deepest stage last (editor + write-seam GET). */
export async function listMappingsWithRules(
  db: PgDriver,
  workspaceId: string,
): Promise<MappingRow[]> {
  return db.query<MappingRow>(
    `SELECT m.event_key, m.stage_id, s.key AS stage_key, m.rule
     FROM event_mappings m JOIN stages s ON s.id = m.stage_id
     WHERE m.workspace_id = $1
     ORDER BY s.position ASC, m.event_key ASC`,
    [workspaceId],
  );
}

/** Create or replace one (event_key, stage) mapping's rule. */
export async function setMappingRule(
  db: PgDriver,
  workspaceId: string,
  eventKey: string,
  stageId: string,
  rule: StageRule | null,
): Promise<void> {
  await db.exec(
    `INSERT INTO event_mappings (workspace_id, event_key, stage_id, rule)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (workspace_id, event_key, stage_id) DO UPDATE SET rule = excluded.rule`,
    [workspaceId, eventKey, stageId, rule === null ? null : JSON.stringify(rule)],
  );
}

/** Remove one (event_key, stage) mapping. */
export async function deleteMapping(
  db: PgDriver,
  workspaceId: string,
  eventKey: string,
  stageId: string,
): Promise<void> {
  await db.exec(
    `DELETE FROM event_mappings WHERE workspace_id = $1 AND event_key = $2 AND stage_id = $3`,
    [workspaceId, eventKey, stageId],
  );
}

/**
 * Seed a funnel template's default mappings (S2's picker calls this).
 * Replaces all existing mappings for the event keys the template names —
 * other keys keep their mappings. Forward-only: already-stored events are
 * never re-resolved. `knownPaths` (the site's own pages) drops page guesses
 * the site does not have — see `fitTemplateToSite`.
 */
export async function applyTemplateMappings(
  db: PgDriver,
  workspaceId: string,
  funnelId: string,
  template: FunnelTemplate,
  knownPaths: readonly string[] | null = null,
): Promise<void> {
  const mappings = fitTemplateToSite(TEMPLATE_MAPPINGS[template], knownPaths);
  const stageRows = await db.query<{ id: string; key: string }>(
    'SELECT id, key FROM stages WHERE funnel_id = $1',
    [funnelId],
  );
  const stageIdByKey = new Map(stageRows.map((s) => [s.key, s.id]));
  await db.transaction(async (tx) => {
    const keys = [...new Set(mappings.map((m) => m.event_key))];
    for (const eventKey of keys) {
      await tx.exec('DELETE FROM event_mappings WHERE workspace_id = $1 AND event_key = $2', [
        workspaceId,
        eventKey,
      ]);
    }
    for (const mapping of mappings) {
      const stageId = stageIdByKey.get(mapping.stage_key);
      if (!stageId) continue; // custom funnels may lack a template stage
      await tx.exec(
        `INSERT INTO event_mappings (workspace_id, event_key, stage_id, rule) VALUES ($1, $2, $3, $4)`,
        [workspaceId, mapping.event_key, stageId, mapping.rule === null ? null : JSON.stringify(mapping.rule)],
      );
    }
  });
}
