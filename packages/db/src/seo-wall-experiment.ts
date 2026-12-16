/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * The plan is docs/seo-s35-wall-experiment.md (Status: binding, owner-approved
 * 2026-10-05); this file is its "assignment" and "where the numbers come from"
 * sections in code. The switch-on rule, sizing, harm stops, the read and the
 * readout are seo-wall-readout.ts.
 *
 *   A = the top 3 cards, then a sign-up wall (treatment).
 *   B = the full result, then the scale wall: today's live page (CONTROL).
 *
 * The unit is the visitor — the tag's own `cvl_visitor` cookie, read from the
 * request, never a value the page sends. The arm is armFor(anon_id,
 * experiment_id, split), the existing sticky hash: the page computes it, and the
 * door records it ONCE per visitor as `experiment_assigned` (a deterministic
 * event id, so the event_ids ledger makes "once" a unique constraint).
 * Eligibility — a visitor id, not internal, not a bot — is decided BEFORE the
 * arm is known, so exclusions fall on both arms alike.
 *
 * Off until the switch-on rule fires: everyone sees B, and every request is
 * still recorded (`crawl_requested`), so the plan's events and the real claim
 * rate exist before anybody is split.
 *
 * Bundled into staging/vendor/db for api/scan-wall.mjs (scripts/build-staging.mjs);
 * its imports are all light and relative, and esbuild inlines them.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';
import { insertEvent } from './events-store';
import { armFor } from './experiment-assign';
import { resolveStage } from './mappings';
import { anonymousIdFrom } from './signup-stitch';
import { isBotUserAgent } from './ua-denylist';
import { findOrCreateVisitor } from './visitors';

/** The one experiment. Fixed: the hash reads it, so a new id would re-deal every arm. */
export const WALL_EXPERIMENT_ID = 'a5196745-8a4b-4536-9ef7-f55b62ba8d95';
/* [removed when published: a note that named a real site or a private business detail] */
export const DOGFOOD_WORKSPACE_ID = '8ee6cffd-019d-4f6d-b397-3d71163eceec';
export const WALL_PLAN_DOC = 'docs/seo-s35-wall-experiment.md';
/** 50/50, control first — the order of `swap_experiments.arms_split`. */
export const WALL_SPLIT: readonly number[] = [50, 50];
/** armFor's index 0 is the control: B, today's page. */
export const WALL_ARMS = ['B', 'A'] as const;
export type WallArm = (typeof WALL_ARMS)[number];
/** The pre-registered effect: a doubling (+100% relative). */
export const WALL_LIFT = 1.0;
/** What experiment_assigned records about the hash, so it can be recomputed. */
const HASH_NAME = 'fnv1a_fmix32_v1';

export type ScanOutcome = 'accepted' | 'cached' | 'refused';
export type WallAnswer = { assigned: false } | { assigned: true; experiment_id: string; split: number[] };
const NOT_ASSIGNED: WallAnswer = { assigned: false };

/** The visitor's arm. Pure: same visitor, same arm, every page and visit. */
export function wallArm(anonId: string): WallArm {
  return WALL_ARMS[armFor(anonId, WALL_EXPERIMENT_ID, WALL_SPLIT)]!;
}

/** A uuid derived from `key`: the same fact written twice is the same event. */
function eventIdFor(key: string): string {
  const h = createHash('sha256').update(key).digest('hex');
  const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Internal: a browser that ever signed in as one of the owner's accounts
 *  (internal_visitors, 0186), or whose signup was stamped internal by
 *  is_internal_account() at write time. Our own scans never count. */
async function isInternalVisitor(db: PgDriver, anonId: string): Promise<boolean> {
  const rows = await db.query<{ internal: boolean }>(
    `select exists (select 1 from internal_visitors where anonymous_id = $1)
         or exists (select 1 from signup_attributions where anonymous_id = $1 and cohort = 'internal') as internal`,
    [anonId],
  );
  return rows[0]?.internal === true;
}

/**
 * Where the test is: `enrolling` while it runs (new visitors are dealt an arm);
 * `live` also after enrolment closes and until the read (awaiting_read), so a
 * visitor already in the test keeps the arm their outcome is measured in while
 * the last cohort's 7-day claim window runs. After the read or a stop: B for all.
 */
async function phase(db: PgDriver, workspaceId: string): Promise<{ enrolling: boolean; live: boolean }> {
  const rows = await db.query<{ status: string; stop_reason: string | null }>(
    'select status, stop_reason from swap_experiments where id = $1 and workspace_id = $2',
    [WALL_EXPERIMENT_ID, workspaceId],
  );
  const enrolling = rows[0]?.status === 'running';
  return { enrolling, live: enrolling || rows[0]?.stop_reason === 'awaiting_read' };
}

const ASSIGNED = (): WallAnswer => ({ assigned: true, experiment_id: WALL_EXPERIMENT_ID, split: [...WALL_SPLIT] });

async function wasAssigned(db: PgDriver, workspaceId: string, anonId: string): Promise<boolean> {
  const rows = await db.query<{ one: number }>(
    'select 1 as one from event_ids where workspace_id = $1 and event_id = $2',
    [workspaceId, eventIdFor(`experiment_assigned:${WALL_EXPERIMENT_ID}:${anonId}`)],
  );
  return rows.length > 0;
}

interface WriteInput {
  workspaceId: string;
  key: string;
  anonId: string;
  eventId: string;
  occurredAt: Date;
  props: Record<string, unknown>;
  isInternal: boolean;
  /** Resolve the key against the workspace's mappings, as ingest does. */
  stage?: boolean;
}

/** One server-written event into events_v2 under the visitor's own row, the
 *  way the tag's ingest writes one (default funnel, the ledger's dedup). */
async function writeEvent(db: PgDriver, input: WriteInput): Promise<'inserted' | 'duplicate'> {
  const visitorRowId = await findOrCreateVisitor(db, input.workspaceId, input.anonId);
  const funnel = await db.query<{ id: string }>(
    `select id from funnels where workspace_id = $1 and kind = 'stage_model' order by created_at asc, ctid asc limit 1`,
    [input.workspaceId],
  );
  const stage = input.stage
    ? await resolveStage(db, input.workspaceId, input.key, { properties: input.props, occurredAt: input.occurredAt.toISOString() })
    : null;
  return insertEvent(db, {
    workspaceId: input.workspaceId,
    funnelId: funnel[0]?.id ?? null,
    eventId: input.eventId,
    visitorRowId,
    eventKey: input.key,
    stageId: stage?.stageId ?? null,
    occurredAt: input.occurredAt.toISOString(),
    receivedAt: new Date().toISOString(),
    properties: input.props,
    isInternal: input.isInternal,
  });
}

/**
 * Registers the experiment: one swap_experiments row, draft (off), goal
 * scan_claimed, 50/50 with B first, bound to its plan. A no-op once it exists,
 * and where the workspace does not.
 */
export async function ensureWallExperiment(db: PgDriver, workspaceId: string = DOGFOOD_WORKSPACE_ID): Promise<void> {
  await db.exec(
    `insert into swap_experiments (id, workspace_id, name, status, goal_event_key, arms_split, unit, plan_doc)
     select $1, w.id, 'Free-scan wall test (S35)', 'draft', 'scan_claimed', $3::integer[], 'visitor', $4
       from workspaces w where w.id = $2
     on conflict (id) do nothing`,
    [WALL_EXPERIMENT_ID, workspaceId, [...WALL_SPLIT], WALL_PLAN_DOC],
  );
}

export interface ScanRequestInput {
  workspaceId?: string;
  /** The request's Cookie header: the tag's cvl_visitor is the unit. */
  cookieHeader: string | null | undefined;
  userAgent: string;
  /** The crawler's run id; null for a refused request, which has none. */
  scanId: string | null;
  outcome: ScanOutcome;
  /** The crawler's HTTP status for the request (429 = its abuse gate). */
  httpStatus: number | null;
  now?: Date;
}

/**
 * The page reports a free-scan request: record it (`crawl_requested`, from day
 * one), and — while the test runs — assign an eligible visitor once. Answers
 * what the page needs to compute the same arm, or not assigned (B).
 */
export async function recordScanRequest(db: PgDriver, input: ScanRequestInput): Promise<WallAnswer> {
  const workspaceId = input.workspaceId ?? DOGFOOD_WORKSPACE_ID;
  const now = input.now ?? new Date();
  const anonId = anonymousIdFrom(input.cookieHeader);
  // No visitor id: not eligible, and an event needs a visitor to belong to.
  if (!anonId) return NOT_ASSIGNED;

  // ELIGIBILITY BEFORE THE ARM.
  const internal = await isInternalVisitor(db, anonId);
  const ineligible = internal ? 'internal' : isBotUserAgent(input.userAgent) ? 'bot' : null;
  const { enrolling, live } = await phase(db, workspaceId);
  const arm = live && ineligible === null ? wallArm(anonId) : null;

  await writeEvent(db, {
    workspaceId,
    key: 'crawl_requested',
    anonId,
    // A scan reported twice by one visitor (a retried page) is one request; a
    // refusal has no run id, so each one is its own.
    eventId: input.scanId ? eventIdFor(`crawl_requested:${anonId}:${input.scanId}`) : randomUUID(),
    occurredAt: now,
    props: {
      origin: 'free_seo_audit',
      outcome: input.outcome,
      http_status: input.httpStatus,
      crawl_run_id: input.scanId,
      eligible: ineligible === null,
      ...(ineligible ? { ineligible_reason: ineligible } : {}),
      anon_id: anonId,
      ...(arm ? { experiment_id: WALL_EXPERIMENT_ID, arm } : {}),
    },
    isInternal: internal,
    // A scan that ran is the dogfood funnel's Consideration when mapped
    // (owner decision 2026-10-11); a refused request ran nothing.
    stage: input.outcome !== 'refused',
  });

  // The trigger is a scan accepted or served from cache; a refusal assigns nobody.
  if (!arm || input.outcome === 'refused') return NOT_ASSIGNED;
  // Enrolment closed: a unit keeps its arm, nobody new is dealt one.
  if (!enrolling) return (await wasAssigned(db, workspaceId, anonId)) ? ASSIGNED() : NOT_ASSIGNED;
  await writeEvent(db, {
    workspaceId,
    key: 'experiment_assigned',
    anonId,
    eventId: eventIdFor(`experiment_assigned:${WALL_EXPERIMENT_ID}:${anonId}`),
    occurredAt: now,
    props: {
      experiment_id: WALL_EXPERIMENT_ID,
      arm,
      arm_index: WALL_ARMS.indexOf(arm),
      split: [...WALL_SPLIT],
      hash: HASH_NAME,
      // The cookie value itself, so the arm can be recomputed after a merge
      // rewrites events_v2.visitor_id.
      anon_id: anonId,
      crawl_run_id: input.scanId,
    },
    isInternal: false,
  });
  return ASSIGNED();
}

/** A reopened result link: assigned only while the test is live and only if
 *  the door recorded this visitor. Writes nothing. */
export async function wallAssignmentFor(
  db: PgDriver,
  input: { workspaceId?: string; cookieHeader: string | null | undefined; userAgent: string },
): Promise<WallAnswer> {
  const workspaceId = input.workspaceId ?? DOGFOOD_WORKSPACE_ID;
  const anonId = anonymousIdFrom(input.cookieHeader);
  if (!anonId || !(await phase(db, workspaceId)).live) return NOT_ASSIGNED;
  return (await wasAssigned(db, workspaceId, anonId)) ? ASSIGNED() : NOT_ASSIGNED;
}

/** The crawler's word on one run: its status, and when it finished. */
export interface RunState {
  status: string;
  finishedAt: string | null;
}

/**
 * crawl_finished, from the crawler — never from the browser, so a visitor who
 * left the page still has a finished scan. One per (visitor, run) the crawler
 * reports `done`, at its finish time; a cached result was finished when it was
 * served, so at the request. Asks only about requests of the last few days
 * that have no crawl_finished yet.
 */
export async function recordFinishedScans(
  db: PgDriver,
  input: { workspaceId?: string; readRun: (runId: string) => Promise<RunState>; now?: Date; lookbackDays?: number },
): Promise<{ asked: number; finished: number; notYet: number; unread: number }> {
  const workspaceId = input.workspaceId ?? DOGFOOD_WORKSPACE_ID;
  const now = input.now ?? new Date();
  const since = new Date(now.getTime() - (input.lookbackDays ?? 3) * 86_400_000);
  const pending = await db.query<{ run: string; anon: string; requested_at: string; eligible: boolean; internal: boolean }>(
    `select r.properties->>'crawl_run_id' as run, r.properties->>'anon_id' as anon,
            to_char(min(r.occurred_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as requested_at,
            bool_and(coalesce((r.properties->>'eligible')::boolean, false)) as eligible,
            bool_or(r.is_internal) as internal
       from events_v2 r
      where r.workspace_id = $1 and r.event_key = 'crawl_requested'
        and r.properties->>'outcome' in ('accepted', 'cached')
        and r.properties->>'crawl_run_id' is not null and r.properties->>'anon_id' is not null
        and r.occurred_at >= $2::timestamptz
        and not exists (
          select 1 from events_v2 f
           where f.workspace_id = $1 and f.event_key = 'crawl_finished'
             and f.visitor_id = r.visitor_id and f.properties->>'crawl_run_id' = r.properties->>'crawl_run_id')
      group by 1, 2
      order by 1, 2`,
    [workspaceId, since.toISOString()],
  );
  const states = new Map<string, RunState | null>();
  let finished = 0;
  let notYet = 0;
  for (const p of pending) {
    if (!states.has(p.run)) states.set(p.run, await input.readRun(p.run).catch(() => null));
    const state = states.get(p.run);
    if (!state || state.status !== 'done') {
      notYet += 1;
      continue;
    }
    const requested = new Date(p.requested_at);
    const done = state.finishedAt ? new Date(state.finishedAt) : now;
    const written = await writeEvent(db, {
      workspaceId,
      key: 'crawl_finished',
      anonId: p.anon,
      eventId: eventIdFor(`crawl_finished:${p.anon}:${p.run}`),
      occurredAt: done > requested ? done : requested,
      props: { crawl_run_id: p.run, status: 'done', eligible: p.eligible, anon_id: p.anon },
      isInternal: p.internal,
    });
    if (written === 'inserted') finished += 1;
  }
  const unread = [...states.values()].filter((s) => s === null).length;
  return { asked: states.size, finished, notYet, unread };
}

/**
 * scan_claimed, from the claim itself: a free scan copied into an account
 * (seo_audit_runs, source 'free-scan', claimed_scan_id — either door, S34),
 * written as the visitor that account signed up from (signup_attributions,
 * 0186), at the claim's time. A claim whose account has no recorded visitor
 * cannot be attributed and is counted, not guessed.
 */
export async function recordClaims(
  db: PgDriver,
  input: { workspaceId?: string } = {},
): Promise<{ claims: number; unattributed: number }> {
  const workspaceId = input.workspaceId ?? DOGFOOD_WORKSPACE_ID;
  const rows = await db.query<{ audit_run_id: string; run: string; claimed_at: string; anon: string | null }>(
    `select r.id::text as audit_run_id, r.claimed_scan_id as run,
            to_char(r.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as claimed_at,
            (select sa.anonymous_id from signup_attributions sa
              where sa.workspace_id = r.workspace_id and sa.anonymous_id is not null
              order by sa.signed_up_at asc limit 1) as anon
       from seo_audit_runs r
      where r.source = 'free-scan' and r.claimed_scan_id is not null
        -- Agent Surface S5 / D7: a scan only the MCP door asked for (source=mcp)
        -- is in neither group; one a visitor also asked for on the page still is.
        and not (
          exists (select 1 from public_scan_log m where m.scan_id = r.claimed_scan_id and m.source = 'mcp')
          and not exists (
            select 1 from events_v2 q
             where q.workspace_id = $1 and q.event_key = 'crawl_requested' and q.properties->>'crawl_run_id' = r.claimed_scan_id))
        and not exists (
          select 1 from events_v2 e
           where e.workspace_id = $1 and e.event_key = 'scan_claimed' and e.properties->>'audit_run_id' = r.id::text)
      order by r.started_at`,
    [workspaceId],
  );
  let claims = 0;
  let unattributed = 0;
  for (const r of rows) {
    if (!r.anon) {
      unattributed += 1;
      continue;
    }
    const written = await writeEvent(db, {
      workspaceId,
      key: 'scan_claimed',
      anonId: r.anon,
      eventId: eventIdFor(`scan_claimed:${r.audit_run_id}`),
      // CVL-863 (review of #2440, NIT 1): occurred_at is the run's started_at, written here without ingest's clamp
      // (ingest-caps.ts). It lags received_at by the sweep's delay, ≤ 1 day today, inside windowFilters' 31-day
      // received_at bound; a sweep that fell more than 30 days behind would write events that bound cannot see.
      occurredAt: new Date(r.claimed_at),
      props: { crawl_run_id: r.run, audit_run_id: r.audit_run_id, anon_id: r.anon },
      isInternal: await isInternalVisitor(db, r.anon),
    });
    if (written === 'inserted') claims += 1;
  }
  return { claims, unattributed };
}
