import * as analytics from './analytics';
import * as behavior from './behavior';
import * as deviceMarks from './device-marks';
import * as digestStore from './digest-store';
import * as errorIngest from './error-ingest';
import * as errors from './errors';
import * as eventsStore from './events-store';
import * as invites from './invites';
import * as mappings from './mappings';
import * as members from './members';
import * as onboarding from './onboarding';
import * as publicTokens from './public-tokens';
import * as reports from './reports';
import * as seed from './seed';
import * as sessionsIssues from './sessions-issues';
import * as sessionsSearch from './sessions-search';
import * as sessionTimelineRead from './session-timeline';
import * as stages from './stages';
import * as visitors from './visitors';
import * as vitals from './vitals';
import * as waitlist from './waitlist';
import { AsyncLocalStorage } from 'node:async_hooks';
import { openDriver, type PgDriver } from './driver';
import { hashSecretKey, looksLikeSecretKey, newKey, secretKeyMatches, SECRET_KEY_PREFIX } from './keys';
import type { EventRow, IngestEventInput } from './events-store';
import type { FunnelTemplate, StageRule } from './stage-rules';

export type { CreatedWorkspace } from './seed';
export type { EventRow, IngestEventInput } from './events-store';

export interface WorkspaceRow {
  id: string;
  name: string;
  public_key: string;
  secret_key: string;
  public_key_revoked_at: string | null;
  secret_key_revoked_at: string | null;
  /** CVL-354: the ingest kill-switch — set = accept-and-store-nothing. */
  ingest_disabled_at: string | null;
  /** CVL-357: server-driven tag config baked into the served /tracker.js.
   *  NULL = attribute-only behaviour, byte-identical to before it existed. */
  tracker_config: Record<string, unknown> | null;
  /** CVL-462 (c3): the site's address, which ingest's error context reads off the key lookup (SELECT *). */
  site_url?: string | null;
  created_at: string;
}

export interface FunnelRow {
  id: string;
  workspace_id: string;
  name: string;
  created_at: string;
}

export interface StageRow {
  id: string;
  funnel_id: string;
  key: string;
  name: string;
  position: number;
}

export type KeyType = 'public' | 'secret';

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * Thin async repository over one Postgres dialect (pglite for tests/dev,
 * pg/Supabase for prod). Delegates to the query modules; method names and
 * shapes are unchanged from the SQLite era — only the Promise is new.
 *
 * ON THIS FILE'S LENGTH (it is over the repo's 500-line budget, and was
 * before the CVL-25 epic). Judged and deliberately left alone:
 *
 *  - Of 85 methods, 66 are three-line delegates and only ten hold SQL of
 *    their own. There is almost no branching here; this is a routing table,
 *    not 620 lines of logic, and the budget exists to stop the second thing.
 *  - Splitting the CLASS (composition — `db.mappings.setRule(...)`) is an API
 *    break across every route and test file in the repo. Splitting only the
 *    ten SQL-carrying methods into modules moves ~160 lines and leaves the
 *    routing table exactly as long; it buys a number, on the one file every
 *    request goes through.
 *  - It has already stopped growing, and this is the mechanism: new queries
 *    take `rawDriver()` and live in their own module (heatmap.ts, board.ts,
 *    verdict.ts, workspace-people.ts all did). Keep doing that. The right
 *    reflex when you want to add a method here is to add a module instead.
 */
export class ConvertlyftDb {
  constructor(private readonly driver: PgDriver) {}

  /** In-memory pglite with migrations applied — the test setup. */
  static async openInMemory(): Promise<ConvertlyftDb> {
    return new ConvertlyftDb(await openDriver({ memory: true }));
  }

  async close(): Promise<void> {
    await this.driver.close();
  }

  /** The driver: test seeding, and read modules a route calls direct
   *  (heatmap.ts). This is the escape hatch described in the class doc — take
   *  it rather than adding a method here. */
  rawDriver(): PgDriver {
    return this.driver;
  }

  createWorkspace(
    name: string,
    siteUrl: string | null = null,
    timezone: string | null = null,
  ): Promise<seed.CreatedWorkspace> {
    return seed.createWorkspace(this.driver, name, siteUrl, timezone);
  }

  /**
   * Look up a workspace by either key; reports which key matched and
   * revocation.
   *
   * The public key is matched as issued — it is in every customer's page
   * source and is not a secret. The secret key is matched by its sha256
   * (CVL-25 / H3): the presented value is hashed here, the row holds only the
   * digest, and the two digests are then compared in constant time.
   */
  async findWorkspaceByKey(
    key: string,
  ): Promise<{ workspace: WorkspaceRow; keyType: KeyType; revoked: boolean } | null> {
    // Only a secret-shaped key is hashed; anything else can never match the
    // secret column, so an empty sentinel keeps this one query.
    const presentedDigest = looksLikeSecretKey(key) ? hashSecretKey(key) : '';
    const rows = await this.driver.query<WorkspaceRow>(
      `SELECT * FROM workspaces
       WHERE public_key = $1 OR ($2 <> '' AND secret_key = $2)`,
      [key, presentedDigest],
    );
    const row = rows[0];
    if (!row) return null;
    const keyType: KeyType = row.public_key === key ? 'public' : 'secret';
    if (keyType === 'secret' && !secretKeyMatches(row.secret_key, presentedDigest)) return null;
    const revoked =
      keyType === 'public' ? row.public_key_revoked_at !== null : row.secret_key_revoked_at !== null;
    return { workspace: row, keyType, revoked };
  }

  async revokeKey(workspaceId: string, keyType: KeyType): Promise<void> {
    const column = keyType === 'public' ? 'public_key_revoked_at' : 'secret_key_revoked_at';
    await this.driver.exec(`UPDATE workspaces SET ${column} = $1 WHERE id = $2`, [
      nowIso(),
      workspaceId,
    ]);
  }

  /**
   * Retire this workspace's secret key and issue a new one, returning the new
   * PLAINTEXT — the only moment it exists outside the caller's hands.
   *
   * Revoke first, in the same transaction, over the existing `revokeKey`
   * helper (which until now had no non-test caller at all): if minting or
   * writing the replacement fails, the run ends with the old key already dead
   * rather than still live and believed rotated. A rotation nobody can trust
   * is worse than a rotation that failed loudly.
   */
  async rotateSecretKey(workspaceId: string): Promise<string> {
    const plaintext = newKey(SECRET_KEY_PREFIX);
    await this.driver.transaction(async (tx) => {
      await tx.exec('UPDATE workspaces SET secret_key_revoked_at = $1 WHERE id = $2', [
        nowIso(),
        workspaceId,
      ]);
      await tx.exec(
        'UPDATE workspaces SET secret_key = $1, secret_key_revoked_at = NULL WHERE id = $2',
        [hashSecretKey(plaintext), workspaceId],
      );
    });
    return plaintext;
  }

  async getWorkspaceBundle(workspaceId: string): Promise<{
    workspace: { id: string; name: string; public_key: string; site_url: string | null; created_at: string };
    funnels: Array<FunnelRow & { stages: StageRow[] }>;
  } | null> {
    const workspace = (
      await this.driver.query<{
        id: string;
        name: string;
        public_key: string;
        site_url: string | null;
        created_at: string;
      }>('SELECT id, name, public_key, site_url, created_at FROM workspaces WHERE id = $1', [workspaceId])
    )[0];
    if (!workspace) return null;
    const funnels = await this.driver.query<FunnelRow>(
      'SELECT * FROM funnels WHERE workspace_id = $1 ORDER BY created_at ASC',
      [workspaceId],
    );
    const out: Array<FunnelRow & { stages: StageRow[] }> = [];
    for (const funnel of funnels) {
      const stages = await this.driver.query<StageRow>(
        'SELECT * FROM stages WHERE funnel_id = $1 ORDER BY position ASC',
        [funnel.id],
      );
      out.push({ ...funnel, stages });
    }
    return { workspace, funnels: out };
  }

  async getDefaultFunnelId(workspaceId: string): Promise<string> {
    const id = await this.findDefaultFunnelId(workspaceId);
    if (!id) throw new Error(`workspace ${workspaceId} has no funnel`);
    return id;
  }

  /**
   * The stage-model funnel, or null when the workspace has none. Ingest uses this: an event is
   * stored without a funnel rather than refused (prod 2026-10-12, 586 answers of 500 in a day
   * from one workspace whose funnel was gone).
   */
  async findDefaultFunnelId(workspaceId: string): Promise<string | null> {
    const rows = await this.driver.query<{ id: string }>(
      // `kind = 'stage_model'` is load-bearing, not decorative: a step funnel
      // (0115) is a saved VIEW, and ordering by age alone would hand this
      // workspace's attribution to one the moment a backdated row sorted first.
      `SELECT id FROM funnels WHERE workspace_id = $1 AND kind = 'stage_model'
       ORDER BY created_at ASC, ctid ASC LIMIT 1`,
      [workspaceId],
    );
    return rows[0]?.id ?? null;
  }

  /** Attribution: event key -> stage via the workspace's (rule-aware) mappings. */
  resolveStage(workspaceId: string, eventKey: string, ctx?: mappings.StageResolutionContext) {
    return mappings.resolveStage(this.driver, workspaceId, eventKey, ctx);
  }

  listMappings(workspaceId: string) {
    return mappings.listMappings(this.driver, workspaceId);
  }

  hasStageMapping(workspaceId: string, stageId: string) {
    return mappings.hasStageMapping(this.driver, workspaceId, stageId);
  }

  // --- Mapping-rule delegates (CVL-65 S3) -----------------------------------

  listMappingsWithRules(workspaceId: string) {
    return mappings.listMappingsWithRules(this.driver, workspaceId);
  }

  setMappingRule(workspaceId: string, eventKey: string, stageId: string, rule: StageRule | null) {
    return mappings.setMappingRule(this.driver, workspaceId, eventKey, stageId, rule);
  }

  deleteMapping(workspaceId: string, eventKey: string, stageId: string) {
    return mappings.deleteMapping(this.driver, workspaceId, eventKey, stageId);
  }

  applyTemplateMappings(workspaceId: string, funnelId: string, template: FunnelTemplate) {
    return mappings.applyTemplateMappings(this.driver, workspaceId, funnelId, template);
  }

  // --- Onboarding delegates (CVL-66 / S2) ----------------------------------

  applyFunnelTemplate(workspaceId: string, template: FunnelTemplate) {
    return onboarding.applyFunnelTemplate(this.driver, workspaceId, template);
  }

  /** CVL-318: which stages can be stamped at all — the narrow read, so the
   *  funnel report does not pay for `onboardingSnapshot` on every render. */
  funnelWiringOf(workspaceId: string) {
    return onboarding.funnelWiringOf(this.driver, workspaceId);
  }

  /** CVL-326: the same read, already split into the three states, so the
   *  owner's screen and the agent door cannot derive them differently. */
  async funnelWiringSets(workspaceId: string) {
    return onboarding.stageWiringSets(await onboarding.funnelWiringOf(this.driver, workspaceId));
  }

  onboardingSnapshot(workspaceId: string) {
    return onboarding.onboardingSnapshot(this.driver, workspaceId);
  }

  // --- Visitor delegates ---------------------------------------------------

  findOrCreateVisitor(workspaceId: string, anonymousId: string) {
    return visitors.findOrCreateVisitor(this.driver, workspaceId, anonymousId);
  }

  findVisitorByAnonymousId(workspaceId: string, anonymousId: string) {
    return visitors.findVisitorByAnonymousId(this.driver, workspaceId, anonymousId);
  }

  findOrCreateVisitorByEmail(workspaceId: string, email: string) {
    return visitors.findOrCreateVisitorByEmail(this.driver, workspaceId, email);
  }

  visitorEmail(visitorRowId: string) {
    return visitors.visitorEmail(this.driver, visitorRowId);
  }

  setVisitorFirstTouch(visitorRowId: string, firstTouch: Record<string, unknown>) {
    return visitors.setVisitorFirstTouch(this.driver, visitorRowId, firstTouch);
  }

  mergeVisitor(workspaceId: string, anonymousRowId: string, canonicalEmail: string) {
    return visitors.mergeVisitor(this.driver, workspaceId, anonymousRowId, canonicalEmail);
  }

  findOrCreateVisitorByExternalId(workspaceId: string, externalId: string) {
    return visitors.findOrCreateVisitorByExternalId(this.driver, workspaceId, externalId);
  }

  mergeVisitorByExternalId(workspaceId: string, anonymousRowId: string, externalId: string) {
    return visitors.mergeVisitorByExternalId(this.driver, workspaceId, anonymousRowId, externalId);
  }

  applyVisitorTraits(visitorRowId: string, traits: Record<string, unknown>) {
    return visitors.applyVisitorTraits(this.driver, visitorRowId, traits);
  }

  // --- Event store delegates -----------------------------------------------

  insertEvent(input: IngestEventInput) {
    return eventsStore.insertEvent(this.driver, input);
  }

  /** CVL-442 S11: insertEvent for many events in one transaction (results in input order). */
  insertEvents(inputs: readonly IngestEventInput[]) {
    return eventsStore.insertEvents(this.driver, inputs);
  }

  // --- Session / issue delegates -------------------------------------------

  upsertSession(input: Parameters<typeof sessionsIssues.upsertSession>[1]) {
    return sessionsIssues.upsertSession(this.driver, input);
  }

  getSession(workspaceId: string, sessionId: string) {
    return sessionsIssues.getSession(this.driver, workspaceId, sessionId);
  }

  getLastNonDirectSessionEntry(workspaceId: string, visitorRowId: string, beforeSessionId: string) {
    return sessionsIssues.getLastNonDirectSessionEntry(this.driver, workspaceId, visitorRowId, beforeSessionId);
  }

  /** CVL-1048 (a): the stored owner of an error fingerprint's issue, or null when there is none. */
  storedIssueOwner(workspaceId: string, fingerprint: string) {
    return errorIngest.storedIssueOwner(this.driver, workspaceId, fingerprint);
  }

  /** Errors room ingest v2 (Task 4): classify + fingerprint one error event before it is stored.
   *  Null for an event that is not an error. */
  prepareErrorEvent(workspaceId: string, eventKey: string, properties: Record<string, unknown>, siteUrl?: string | null) {
    return errorIngest.prepareErrorEvent(this.driver, workspaceId, eventKey, properties, siteUrl);
  }

  /** Errors room ingest v2 (Task 4): the issue a prepared error names — created, advanced, or
   *  come back. Only for a stored, non-duplicate event from somebody who is not the owner. */
  upsertErrorIssue(
    workspaceId: string, prepared: errorIngest.PreparedErrorEvent, level: string | null, at: string, sessionId: string | null = null,
  ) {
    return errorIngest.upsertErrorIssue(this.driver, workspaceId, prepared, level, at, prepared.ruleId, sessionId);
  }

  /** Errors room Task 5 (§9.4): is this event from a device the owner marked as theirs — signed for
   *  THIS workspace and not revoked? The secret is read from the environment at call time. */
  verifyDeviceMark(workspaceId: string, token: string) {
    return deviceMarks.verifyDeviceMark(this.driver, workspaceId, token);
  }

  listIssues(workspaceId: string, limit = 50) {
    return sessionsIssues.listIssues(this.driver, workspaceId, limit);
  }

  sessionSummary(workspaceId: string) {
    return sessionsIssues.sessionSummary(this.driver, workspaceId);
  }

  /** CVL-182 — the parameterised half. `sessionSummary` takes no arguments at
   *  all, so "which sessions crashed on /pricing last week" had no answer. */
  searchSessions(workspaceId: string, input?: sessionsSearch.SessionSearchInput) {
    return sessionsSearch.searchSessions(this.driver, workspaceId, input);
  }

  /** One session's ordered steps (CVL-156 S5). Null when this workspace holds no such session. */
  sessionTimeline(workspaceId: string, sessionId: string) {
    return sessionTimelineRead.sessionTimeline(this.driver, workspaceId, sessionId);
  }

  insertEventV2(input: IngestEventInput, exec: PgDriver = this.driver) {
    return eventsStore.insertEventV2(this.driver, input, exec);
  }

  countEventsV2(workspaceId: string) {
    return eventsStore.countEventsV2(this.driver, workspaceId);
  }

  /** Store a source map for a release (docs/STORAGE.md slice 3). file = basename. */
  async putSourceMap(workspaceId: string, release: string, file: string, map: string): Promise<void> {
    const base = file.split('?')[0]!.split('/').pop() || file;
    await this.driver.exec(
      `INSERT INTO releases (workspace_id, release) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [workspaceId, release],
    );
    await this.driver.exec(
      `INSERT INTO source_maps (workspace_id, release, file, map, uploaded_at)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (workspace_id, release, file) DO UPDATE SET map = EXCLUDED.map, uploaded_at = EXCLUDED.uploaded_at`,
      [workspaceId, release, base, map, nowIso()],
    );
  }

  /** Fetch a release's source map for a generated file (by basename). */
  async getSourceMap(workspaceId: string, release: string, file: string): Promise<string | null> {
    const base = file.split('?')[0]!.split('/').pop() || file;
    const rows = await this.driver.query<{ map: string }>(
      `SELECT map FROM source_maps WHERE workspace_id = $1 AND release = $2 AND file = $3`,
      [workspaceId, release, base],
    );
    return rows[0]?.map ?? null;
  }

  recentEvents(workspaceId: string, limit = 50, funnelId?: string): Promise<EventRow[]> {
    return eventsStore.recentEvents(this.driver, workspaceId, limit, funnelId);
  }

  recentEventsSince(workspaceId: string, since: string, exclude: readonly string[], limit = 200): Promise<EventRow[]> {
    return eventsStore.recentEventsSince(this.driver, workspaceId, since, exclude, limit);
  }

  countEvents(workspaceId: string) {
    return eventsStore.countEvents(this.driver, workspaceId);
  }

  /** Add or replace a plain event_key -> stage mapping (rule rows untouched). */
  upsertEventMapping(workspaceId: string, eventKey: string, stageId: string) {
    return mappings.upsertEventMapping(this.driver, workspaceId, eventKey, stageId);
  }

  /** Funnel with its ordered stages, for report assembly and ownership checks. */
  async getFunnelWithStages(
    funnelId: string,
  ): Promise<(FunnelRow & { stages: StageRow[] }) | null> {
    const funnel = (
      await this.driver.query<FunnelRow>('SELECT * FROM funnels WHERE id = $1', [funnelId])
    )[0];
    if (!funnel) return null;
    const stageRows = await this.driver.query<StageRow>(
      'SELECT * FROM stages WHERE funnel_id = $1 ORDER BY position ASC',
      [funnelId],
    );
    return { ...funnel, stages: stageRows };
  }

  /** Per-workspace leak-detection minimum sample (default 30). */
  async getLeakMinSample(workspaceId: string): Promise<number> {
    const rows = await this.driver.query<{ n: number }>(
      'SELECT leak_min_sample AS n FROM workspaces WHERE id = $1',
      [workspaceId],
    );
    return rows[0]?.n ?? 30;
  }

  /**
   * When this workspace was created, ISO 8601 UTC.
   *
   * CVL-184 reads it to decide whether the attribution epoch can possibly
   * matter: a workspace created AFTER session UTM attribution was switched on
   * has no un-attributed history, so a filtered count over any range of its
   * data is complete however far back the range is asked to reach. Without
   * this, every filtered figure on every workspace younger than the epoch
   * would be withheld for an undercount that cannot exist.
   */
  async workspaceCreatedAt(workspaceId: string): Promise<string | null> {
    const rows = await this.driver.query<{ created_at: string }>(
      `SELECT to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at
         FROM workspaces WHERE id = $1`,
      [workspaceId],
    );
    return rows[0]?.created_at ?? null;
  }

  async setLeakMinSample(workspaceId: string, value: number): Promise<void> {
    await this.driver.exec('UPDATE workspaces SET leak_min_sample = $1 WHERE id = $2', [
      value,
      workspaceId,
    ]);
  }

  // --- Analytics delegates -------------------------------------------------

  stageVisitorCounts(workspaceId: string, funnelId: string, opts: analytics.AnalyticsWindow) {
    return analytics.stageVisitorCounts(this.driver, workspaceId, funnelId, opts);
  }

  stageEventRows(workspaceId: string, funnelId: string, stageId: string, opts: analytics.AnalyticsWindow) {
    return analytics.stageEventRows(this.driver, workspaceId, funnelId, stageId, opts);
  }

  stageRevenueSums(workspaceId: string, funnelId: string, opts: analytics.AnalyticsWindow) {
    return analytics.stageRevenueSums(this.driver, workspaceId, funnelId, opts);
  }

  intentPurchaseVisitorCounts(
    workspaceId: string,
    funnelId: string,
    intentStageId: string,
    purchaseStageId: string,
    opts: analytics.AnalyticsWindow,
  ) {
    return analytics.intentPurchaseVisitorCounts(
      this.driver,
      workspaceId,
      funnelId,
      intentStageId,
      purchaseStageId,
      opts,
    );
  }

  purchaseTimestampsByVisitor(
    workspaceId: string,
    funnelId: string,
    purchaseStageId: string,
    opts: analytics.AnalyticsWindow,
  ) {
    return analytics.purchaseTimestampsByVisitor(this.driver, workspaceId, funnelId, purchaseStageId, opts);
  }

  qualifiedLoyaltyVisitorCount(
    workspaceId: string,
    funnelId: string,
    loyaltyStageId: string,
    purchaseStageId: string,
    opts: analytics.AnalyticsWindow,
  ) {
    return analytics.qualifiedLoyaltyVisitorCount(
      this.driver,
      workspaceId,
      funnelId,
      loyaltyStageId,
      purchaseStageId,
      opts,
    );
  }

  filterValues(workspaceId: string, funnelId: string, since: string | null = null) {
    return analytics.filterValues(this.driver, workspaceId, funnelId, since);
  }

  attributionSince() {
    return analytics.attributionSince(this.driver);
  }

  commerceSince(workspaceId: string) {
    return analytics.commerceSince(this.driver, workspaceId);
  }

  stageFallbackCounts(workspaceId: string, funnelId: string, opts: analytics.AnalyticsWindow) {
    return analytics.stageFallbackCounts(this.driver, workspaceId, funnelId, opts);
  }

  orderedStageVisitorCounts(
    workspaceId: string,
    funnelId: string,
    stageIds: string[],
    windowDays: number,
    opts: analytics.AnalyticsWindow,
  ) {
    return analytics.orderedStageVisitorCounts(this.driver, workspaceId, funnelId, stageIds, windowDays, opts);
  }

  // --- Dashboard section delegates (S4) ------------------------------------

  kpiTotals(workspaceId: string, purchaseStageId: string | null, opts: analytics.AnalyticsWindow) {
    return reports.kpiTotals(this.driver, workspaceId, purchaseStageId, opts);
  }

  revenueByCurrency(
    workspaceId: string,
    purchaseStageId: string | null,
    opts: analytics.AnalyticsWindow,
  ) {
    return reports.revenueByCurrency(this.driver, workspaceId, purchaseStageId, opts);
  }

  attributionBuckets(
    workspaceId: string,
    dimension: reports.AttributionDimension,
    purchaseStageId: string | null,
    opts: analytics.AnalyticsWindow,
  ) {
    return reports.attributionBuckets(this.driver, workspaceId, dimension, purchaseStageId, opts);
  }

  // --- Behavior delegates (CVL-68 / S5) ------------------------------------

  pageEngagement(workspaceId: string, opts: analytics.AnalyticsWindow) {
    return behavior.pageEngagement(this.driver, workspaceId, opts);
  }

  rageClickTargets(workspaceId: string, opts: analytics.AnalyticsWindow) {
    return behavior.rageClickTargets(this.driver, workspaceId, opts);
  }

  deadClickTargets(workspaceId: string, opts: analytics.AnalyticsWindow) {
    return behavior.deadClickTargets(this.driver, workspaceId, opts);
  }

  formFunnel(workspaceId: string, opts: analytics.AnalyticsWindow) {
    return behavior.formFunnel(this.driver, workspaceId, opts);
  }

  // --- Error delegates (CVL-69 / S6) ---------------------------------------

  issueGroups(workspaceId: string, opts: analytics.AnalyticsWindow, limit = 50) {
    return errors.issueGroups(this.driver, workspaceId, opts, limit);
  }

  issueTallies(workspaceId: string, opts: analytics.AnalyticsWindow, nowMs: number) {
    return errors.issueTallies(this.driver, workspaceId, opts, nowMs);
  }

  sessionlessErrorCount(workspaceId: string, opts: analytics.AnalyticsWindow) {
    return errors.sessionlessErrorCount(this.driver, workspaceId, opts);
  }

  setIssueResolved(workspaceId: string, fingerprint: string, resolved: boolean) {
    return errors.setIssueResolved(this.driver, workspaceId, fingerprint, resolved);
  }

  // --- Web Vitals delegate (CVL-70 / S7) -----------------------------------

  vitalsByPath(workspaceId: string, opts: analytics.AnalyticsWindow) {
    return vitals.vitalsByPath(this.driver, workspaceId, opts);
  }

  // --- Insight digest delegate (CVL-74 / S11) ------------------------------

  latestDigest(workspaceId: string) {
    return digestStore.latestDigest(this.driver, workspaceId);
  }

  // --- Stage admin delegates (S8) ------------------------------------------

  getStageWithWorkspace(stageId: string) {
    return stages.getStageWithWorkspace(this.driver, stageId);
  }

  renameStage(stageId: string, name: string) {
    return stages.renameStage(this.driver, stageId, name);
  }

  stageIdsOfFunnel(funnelId: string) {
    return stages.stageIdsOfFunnel(this.driver, funnelId);
  }

  reorderStages(funnelId: string, stageIds: string[]) {
    return stages.reorderStages(this.driver, funnelId, stageIds);
  }

  // --- Invite delegates (S8; redemption re-landed in CVL-80 / T5) ----------

  createOrGetPendingInvite(workspaceId: string, email: string) {
    return invites.createOrGetPendingInvite(this.driver, workspaceId, email);
  }

  // --- Account / membership delegates (CVL-64 S1) ---------------------------

  findAuthUserByEmail(email: string) {
    return members.findAuthUserByEmail(this.driver, email);
  }

  createAuthUser(id: string, email: string, encryptedPassword: string | null) {
    return members.createAuthUser(this.driver, id, email, encryptedPassword);
  }

  setAuthUserPassword(id: string, encryptedPassword: string) {
    return members.setAuthUserPassword(this.driver, id, encryptedPassword);
  }

  getMembershipRole(workspaceId: string, userId: string) {
    return members.getMembershipRole(this.driver, workspaceId, userId);
  }

  addMembership(workspaceId: string, userId: string, role: members.MemberRole) {
    return members.addMembership(this.driver, workspaceId, userId, role);
  }

  listWorkspacesForUser(userId: string) {
    return members.listWorkspacesForUser(this.driver, userId);
  }

  seedOwnerMemberships(email: string) {
    return members.seedOwnerMemberships(this.driver, email);
  }

  // --- Public token delegates (S10) ----------------------------------------

  createOrRotatePublicToken(funnelId: string) {
    return publicTokens.createOrRotatePublicToken(this.driver, funnelId);
  }

  revokePublicToken(funnelId: string) {
    return publicTokens.revokePublicToken(this.driver, funnelId);
  }

  findActivePublicToken(token: string) {
    return publicTokens.findActivePublicToken(this.driver, token);
  }

  getActivePublicToken(funnelId: string) {
    return publicTokens.getActivePublicToken(this.driver, funnelId);
  }

  // --- Waitlist delegate (S9) ----------------------------------------------

  addWaitlistEmail(email: string) {
    return waitlist.addWaitlistEmail(this.driver, email);
  }
}

// Process-wide instance for route handlers; tests swap in a fresh db.
let instance: ConvertlyftDb | null = null;
let opening: Promise<ConvertlyftDb> | null = null;

/** CVL-462 (c3): the database one request runs on, when its lane has its own (withDb). */
const scoped = new AsyncLocalStorage<ConvertlyftDb>();

export function getDb(): Promise<ConvertlyftDb> {
  const lane = scoped.getStore();
  if (lane) return Promise.resolve(lane);
  return getSharedDb();
}

/** The process's own database (DATABASE_URL), whatever lane a request runs on: the reads a lane's role may not do
 *  (CVL-462 c3: ingest's key lookup reads workspaces, which cvl_ingest cannot). */
export function getSharedDb(): Promise<ConvertlyftDb> {
  if (instance) return Promise.resolve(instance);
  if (!opening) {
    opening = openDriver().then((driver) => {
      instance = new ConvertlyftDb(driver);
      return instance;
    });
  }
  return opening;
}

export function setDbForTesting(db: ConvertlyftDb | null): void {
  instance = db;
  opening = null;
}

/**
 * CVL-462 (c3): `fn` with every getDb() inside it, however deep (the route, its auth, its queue, its rate limit),
 * answering `db`. One request's lane database without passing it through every helper.
 */
export function withDb<T>(db: ConvertlyftDb, fn: () => Promise<T>): Promise<T> {
  return scoped.run(db, fn);
}

let ingestOpening: Promise<ConvertlyftDb> | null = null;
let ingestOverride: ConvertlyftDb | ((db: ConvertlyftDb) => ConvertlyftDb) | null = null;
/** Test seam: the events lane's database, or a map from the request's getDb() to it (the archive tests give every
 *  route call a lane that runs AS cvl_ingest over whichever database the test wired in). */
export function setIngestDbForTesting(db: ConvertlyftDb | ((db: ConvertlyftDb) => ConvertlyftDb) | null): void {
  ingestOverride = db;
}
/**
 * CVL-462 (c3): DATABASE_URL with `cvl_ingest`'s pooler user (cvl_ingest.<project ref>) and INGEST_DB_PASSWORD, the
 * secret the heatmap and rec1 lanes flip on (staging/api/_lib/workspace-key.mjs ingestWritePool). The events lane
 * carries all live traffic (CVA-60's lane), so it waits for its own switch, INGEST_EVENTS_ON=1 (Orchestrator 11-01:
 * heatmap and rec1 first, events after a day of clean logs). Null when any is unset, or when DATABASE_URL is not the
 * pooler's `postgres.<ref>` user (a local or direct URL): the lane then stays on the shared database, logged, rather
 * than refusing every event.
 */
export function ingestDatabaseUrl(env: Record<string, string | undefined>): string | null {
  if (env.INGEST_EVENTS_ON !== '1') return null;
  const password = env.INGEST_DB_PASSWORD;
  const base = env.DATABASE_URL?.trim();
  if (!password || !base) return null;
  let url: URL;
  try { url = new URL(base); } catch { return null; }
  const match = /^postgres\.([a-z]{20})$/.exec(decodeURIComponent(url.username));
  if (!match) {
    console.error('[cvl-db] INGEST_DB_PASSWORD is set but DATABASE_URL is not a pooler postgres.<ref> user: ingest stays on it');
    return null;
  }
  url.username = `cvl_ingest.${match[1]}`;
  url.password = encodeURIComponent(password);
  return url.toString();
}

/**
 * CVL-462 (c3), CVA-60: the events lane's database. With INGEST_EVENTS_ON=1 and INGEST_DB_PASSWORD set it connects as `cvl_ingest` (0542,
 * 0545: exactly the tables ingest writes and reads), on pooler backends no other session can leave a setting on;
 * unset, it is getDb() as before. The first open logs which, so a 42501 after the flip names the refused role.
 */
export function getIngestDb(env: Record<string, string | undefined> = process.env): Promise<ConvertlyftDb> {
  const override = ingestOverride;
  if (typeof override === 'function') return getDb().then(override);
  if (override) return Promise.resolve(override);
  const url = ingestDatabaseUrl(env);
  if (!url) return getDb();
  ingestOpening ??= openDriver({ url }).then((driver) => {
    console.log('[cvl-db] ingest writes as cvl_ingest (pooler user cvl_ingest.<project ref>)');
    return new ConvertlyftDb(driver);
  }).catch((error) => { ingestOpening = null; throw error; });
  return ingestOpening;
}
