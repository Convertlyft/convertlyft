/**
 * THE WORKSPACE'S FUNNELS — all of them, in one place.
 *
 * Before this module a workspace had two things called "a funnel" and only one
 * of them was stored. `supabase/migrations/0115_many_named_funnels.sql` carries
 * the full argument; the short version is:
 *
 *   * `kind = 'stage_model'` — the seeded funnel. It is the workspace's INGEST
 *     CLASSIFIER (`event_mappings` -> `stages` -> `events.stage_id`) and there
 *     is exactly one, enforced by a partial unique index. Its steps are
 *     `stages` rows and it has NO `funnel_steps`.
 *   * `kind = 'steps'` — a named, ordered step funnel the owner (or a
 *     suggestion) authored. Measured by `buildFunnelSql` over `events_v2`.
 *     There may be as many as the owner wants.
 *
 * THE GUARD THIS FILE EXISTS FOR: a step funnel is a saved QUERY, and it must
 * never be able to become the thing ingest attributes events with. That is why
 * `deleteFunnel` refuses the stage model, and why nothing here writes `stages`
 * or `event_mappings`.
 *
 * THE IDENTITY CONTRACT (what a rule may key on):
 *   * `funnels.id`      — stable across rename. The funnel's identity.
 *   * `funnel_steps.id` — stable across rename, reorder, and in-place edit of
 *                         the step's event or path. The step's identity.
 *   * `funnel_steps.position` — presentation order only. It is rewritten on
 *                         every edit, so it is NOT an identity.
 *   * `funnel_steps.definition_updated_at` — when the step last changed what it
 *                         MATCHES. Unmoved by a reorder or a funnel rename.
 *                         A window-comparing rule must refuse a rung whose step
 *                         changed inside the window, or it reports a definition
 *                         change as a measured drop.
 *   * `funnels.name`    — display only. Never key on it.
 *
 * The driver seam is deliberately narrower than `PgDriver`: the connect service
 * carries its own two-method driver, and this module has to be callable from
 * both without either growing a dependency on the other.
 */

import { PAGE_TYPES } from './page-types/types';
import type { SiteType } from './page-types/site-type';
import { normalizePath } from './stage-rules';

export interface FunnelDriver {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
}

export type FunnelKind = 'stage_model' | 'steps';
export type FunnelSource = 'seed' | 'owner' | 'suggested';

/** The funnel compiler's own limits (`apps/web/explore-sql.mjs`), restated so
 *  a caller is refused here rather than at SQL-compile time. Loosening either
 *  of these loosens what reaches the compiler — do not. */
export const MAX_FUNNEL_STEPS = 6;
export const MAX_PATH_CONTAINS = 200;
export const EVENT_KEY_RE = /^[A-Za-z0-9_]{1,40}$/;
/** Matches the `funnels_name_length_check` constraint in 0115. */
export const MAX_FUNNEL_NAME = 80;

/**
 * PT16 — HOW A PERSON GOT IN TOUCH. The values `contact_click` carries in
 * `properties.method`, exactly the list the `funnel_steps_method_check`
 * constraint in 0313 allows. A step may filter on one of them; null is "any
 * way", which is what every step meant before 0313.
 */
export const CONTACT_METHODS = ['whatsapp', 'tel', 'mailto', 'sms', 'messenger'] as const;
export type ContactMethod = (typeof CONTACT_METHODS)[number];
/** The one event a method filter is meaningful on. */
export const CONTACT_METHOD_EVENT = 'contact_click';
/** Each method in an owner's words, for refusals and labels. */
export const CONTACT_METHOD_WORDS: Readonly<Record<ContactMethod, string>> = {
  whatsapp: 'WhatsApp',
  tel: 'Phone',
  mailto: 'Email',
  sms: 'Text message',
  messenger: 'Messenger',
};
const isContactMethod = (v: unknown): v is ContactMethod =>
  typeof v === 'string' && (CONTACT_METHODS as readonly string[]).includes(v);

/** CVL-821 (owner, 7 Nov): how a step's page filter matches. `contains`: the address contains it (every step saved
 *  before). `section`: the page itself or any page under it, read lower case with no query, fragment or trailing
 *  slash, as a suggestion's section is counted (autoconfig.ts candidatePeople). */
export type PathMatch = 'contains' | 'section';

export interface FunnelStep {
  id: string;
  position: number;
  eventKey: string;
  pathContains: string | null;
  /** CVL-821: absent reads as `contains`; every stored step has one (0570). */
  pathMatch?: PathMatch;
  /** PT16: how the person got in touch, on a `contact_click` step only; null =
   *  any way. */
  method: string | null;
  /** CVL-388 S16: a page-group step — page views of every page sorted as this page type; null
   *  otherwise. */
  pageType: string | null;
  /** CVL-388 S16: more events that also count as this step ("Got in touch" = contact_click or
   *  form_submit); null when the step is one event. */
  orEventKeys: string[] | null;
  /** When this step last changed what it MATCHES (event, page or method filter).
   *  A reorder does not move it — see 0115. A rule comparing windows refuses a
   *  rung whose step was edited inside the window it is comparing. */
  definitionUpdatedAt: string;
}

export interface WorkspaceFunnel {
  id: string;
  name: string;
  kind: FunnelKind;
  source: FunnelSource;
  createdAt: string;
  /** CVL-388 S16: the site type this main funnel was set up for; null on every other funnel. */
  defaultFor: SiteType | null;
  /** Always empty for a stage model — its steps are `stages`, not these. */
  steps: FunnelStep[];
}

/** A step as a caller may send it: `id` present means "keep this row". */
export interface StepInput {
  id?: string | null;
  eventKey: string;
  pathContains?: string | null;
  pathMatch?: unknown;
  method?: string | null;
  pageType?: string | null;
  orEventKeys?: unknown;
}

export interface NormalisedStep {
  id: string | null;
  eventKey: string;
  pathContains: string | null;
  pathMatch: PathMatch;
  method: string | null;
  pageType: string | null;
  orEventKeys: string[] | null;
}

/** CVL-388 S16: how many other events one step may also count (0387's check). */
export const MAX_STEP_OR_KEYS = 4;
/** CVL-388 S16: step 1 "Visited" — every visit Home counts (apps/web/explore-sql.mjs VISIT_STEP). Not an
 *  event, so never "never sent". */
export const VISIT_STEP = 'visit';

/**
 * THE IDENTITY CONTRACT ABOVE, AS CODE.
 *
 * A rung is the gap between two consecutive steps — the thing a rule watches
 * ("fewer people are getting from here to there than usual"). It is addressed
 * by IDS ONLY: `"<funnels.id>:<funnel_steps.id>"`, where the step is the one
 * the rung LANDS ON. Names are display, and positions are rewritten on every
 * save, so either of them as an address would silently repoint a rule the next
 * time the owner tidied their funnel up.
 *
 * The step it lands on is the address, not the pair, because that is the number
 * the rule is about: the drop INTO that step. A reorder can change what leads
 * into it — the rung then answers a different question, honestly, and the
 * subject still resolves rather than dangling.
 *
 * NOTHING READS THIS YET, and it would be dishonest to imply otherwise. Funnel
 * alerts are blocked upstream of this file: `DigestFindingType` (digest.ts:129)
 * has no funnel member, so no detector can produce the evidence such a rule
 * would subscribe to. What lives here is the half that belongs in this module,
 * finished and proven against the migrated schema in
 * packages/db/tests/funnels.test.ts.
 */
export const FUNNEL_RUNG_SEPARATOR = ':';

/** The address of the rung that lands on `toStepId`. */
export function funnelRungSubject(funnelId: string, toStepId: string): string {
  return `${funnelId}${FUNNEL_RUNG_SEPARATOR}${toStepId}`;
}

/**
 * The address back into its two ids, or null.
 *
 * Null rather than a throw or a guess: a subject is a stored string that may
 * predate a schema change or have been typed by hand, and a caller that cannot
 * read it has to say "I could not judge this", never invent a rung.
 */
export function parseFunnelRungSubject(
  subject: string,
): { funnelId: string; toStepId: string } | null {
  if (typeof subject !== 'string') return null;
  const parts = subject.split(FUNNEL_RUNG_SEPARATOR);
  if (parts.length !== 2) return null;
  const [funnelId, toStepId] = parts as [string, string];
  // The SAME `UUID_RE` the funnel routes validate with, not a second opinion
  // about what an id looks like. Both halves are real ids or the subject is
  // unreadable — there is no half-valid rung.
  if (!UUID_RE.test(funnelId) || !UUID_RE.test(toStepId)) return null;
  return { funnelId, toStepId };
}

export interface FunnelRung {
  funnelId: string;
  fromStepId: string;
  toStepId: string;
  /** What a rule stores. See `funnelRungSubject`. */
  subject: string;
}

/**
 * Every rung this funnel offers, in step order.
 *
 * A stage model returns none — its steps are `stages` rows and its `steps`
 * array is always empty here, so there is nothing to pair. A one-step funnel
 * returns none for the same reason: a rung needs two steps.
 *
 * NO LABELS. A rung's words are a presentation concern, and `stepLabel`
 * (scripts/insight-cron.ts:239) already owns them; composing a second set here
 * would be two spellings of the same step waiting to disagree.
 */
export function funnelRungs(funnel: WorkspaceFunnel): FunnelRung[] {
  const steps = funnel?.steps ?? [];
  const rungs: FunnelRung[] = [];
  for (let i = 1; i < steps.length; i += 1) {
    const from = steps[i - 1]!;
    const to = steps[i]!;
    rungs.push({
      funnelId: funnel.id,
      fromStepId: from.id,
      toStepId: to.id,
      subject: funnelRungSubject(funnel.id, to.id),
    });
  }
  return rungs;
}

/** Bad input from the owner's browser, with a code the route turns into a 400.
 *  Separate from a database error so a route never answers 400 for our bug. */
/** A step, as the model drafted it and the card used to show it. */
interface DraftStep {
  event?: unknown;
  eventKey?: unknown;
  path?: unknown;
  pathContains?: unknown;
}

/**
 * CVL-770 S24: moved here from connect-server's ask-actions.ts, so the live door's press-only cvl_create_funnel saves
 * exactly what Ask's card showed.
 *
 * The model drafts `{event, path}` because that is the shape the proposal card
 * has always carried and the shape the spine teaches. The database speaks
 * `{eventKey, pathContains}`. Translating HERE keeps both vocabularies intact
 * rather than teaching the model a column name — and `createStepFunnel`
 * normalises and refuses whatever comes out of it, so this is a rename and not
 * a validation step pretending to be one.
 */
export function toFunnelSteps(steps: unknown): Array<{ eventKey: unknown; pathContains: string | null; method: unknown }> {
  if (!Array.isArray(steps)) return [];
  return steps.map((raw) => {
    const step = (raw ?? {}) as DraftStep;
    const path = typeof step.path === 'string' ? step.path : typeof step.pathContains === 'string' ? step.pathContains : '';
    return {
      eventKey: step.eventKey ?? step.event,
      pathContains: path.trim() === '' ? null : path.trim(), method: (step as { method?: unknown }).method ?? null,
    };
  });
}

export class FunnelInputError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FunnelInputError';
    this.code = code;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function normaliseFunnelName(input: unknown): string {
  if (typeof input !== 'string') throw new FunnelInputError('bad_name', 'A funnel needs a name.');
  const name = input.trim();
  if (name.length === 0) throw new FunnelInputError('bad_name', 'A funnel needs a name.');
  if (name.length > MAX_FUNNEL_NAME) {
    throw new FunnelInputError('bad_name', `A funnel name can be up to ${MAX_FUNNEL_NAME} characters.`);
  }
  return name;
}

/**
 * Validate and clean a step list. The rules are the funnel compiler's, checked
 * here so nothing unstorable is ever stored — a saved funnel that only fails
 * when someone opens it is worse than one that was refused at save time.
 *
 * An all-whitespace path filter folds to null rather than being stored: `like
 * '%   %'` is a filter that quietly matches almost nothing, and an owner who
 * typed spaces meant "no filter".
 */
export function normaliseSteps(input: unknown): NormalisedStep[] {
  if (!Array.isArray(input) || input.length < 1) {
    throw new FunnelInputError('bad_steps', 'A funnel needs at least one step.');
  }
  if (input.length > MAX_FUNNEL_STEPS) {
    throw new FunnelInputError('bad_steps', `A funnel can have up to ${MAX_FUNNEL_STEPS} steps.`);
  }
  return input.map((raw, i) => {
    const step = (raw ?? {}) as StepInput;
    const eventKey = typeof step.eventKey === 'string' ? step.eventKey.trim() : '';
    if (!EVENT_KEY_RE.test(eventKey)) {
      throw new FunnelInputError('bad_steps', `Step ${i + 1} needs an event name we can measure.`);
    }
    const rawPath = typeof step.pathContains === 'string' ? step.pathContains.trim() : '';
    // CVL-388 S16: "Visited" (every visit Home counts) is a first step only, with nothing to narrow it.
    if (eventKey === VISIT_STEP && (i !== 0 || rawPath || step.method || step.pageType || (Array.isArray(step.orEventKeys) && step.orEventKeys.length))) {
      throw new FunnelInputError('bad_steps', `"Visited" can only be the first step, on its own.`);
    }
    if (rawPath.length > MAX_PATH_CONTAINS) {
      throw new FunnelInputError(
        'bad_steps',
        `The page filter on step ${i + 1} can be up to ${MAX_PATH_CONTAINS} characters.`,
      );
    }
    // CVL-821: a section is stored as it is counted, so the step shows the address it matches.
    const pathMatch = step.pathMatch ?? 'contains';
    if (pathMatch !== 'contains' && pathMatch !== 'section') {
      throw new FunnelInputError('bad_steps', `Step ${i + 1} matches its page filter in a way we do not recognise.`);
    }
    const path = pathMatch === 'section' ? normalizePath(rawPath) : rawPath;
    if (pathMatch === 'section' && !/^\/[^/]/.test(path)) {
      throw new FunnelInputError('bad_steps', `A section on step ${i + 1} needs a page address under your site, such as /build.`);
    }
    const id = typeof step.id === 'string' && step.id.length > 0 ? step.id : null;
    if (id !== null && !UUID_RE.test(id)) {
      throw new FunnelInputError('bad_steps', `Step ${i + 1} carries an id we do not recognise.`);
    }
    // PT16: absent, null and '' all mean "any way".
    const rawMethod = step.method ?? null;
    const method = rawMethod === '' ? null : rawMethod;
    if (method !== null) {
      if (eventKey !== CONTACT_METHOD_EVENT) {
        throw new FunnelInputError(
          'bad_steps',
          `Step ${i + 1} can only say how someone got in touch when the step is a contact click.`,
        );
      }
      if (!isContactMethod(method)) {
        throw new FunnelInputError(
          'bad_steps',
          `Step ${i + 1} can be narrowed to ${Object.values(CONTACT_METHOD_WORDS).join(', ')}, or any way.`,
        );
      }
    }
    // CVL-388 S16: a page group is a page view of one page type, and only that.
    const pageType = step.pageType ?? null;
    if (pageType !== null) {
      if (eventKey !== 'pageview' || rawPath.length > 0 || !(PAGE_TYPES as readonly string[]).includes(pageType)) {
        throw new FunnelInputError('bad_steps', `Step ${i + 1} can be a group of pages only when it is a page view with no address filter.`);
      }
    }
    const rawOr = step.orEventKeys ?? null;
    if (rawOr !== null && !Array.isArray(rawOr)) {
      throw new FunnelInputError('bad_steps', `Step ${i + 1} lists its other events in a shape we do not recognise.`);
    }
    const orKeys = [...new Set(((rawOr ?? []) as unknown[]).map((k) => (typeof k === 'string' ? k.trim() : '')))].filter(
      (k) => k !== eventKey,
    );
    if (orKeys.length > MAX_STEP_OR_KEYS || orKeys.some((k) => !EVENT_KEY_RE.test(k))) {
      throw new FunnelInputError('bad_steps', `Step ${i + 1} can also count up to ${MAX_STEP_OR_KEYS} other events we can measure.`);
    }
    if (orKeys.length > 0 && (pageType !== null || method !== null || rawPath.length > 0)) {
      throw new FunnelInputError('bad_steps', `Step ${i + 1} can count other events only when it has no page or method filter.`);
    }
    return {
      id,
      eventKey,
      pathContains: path.length > 0 ? path : null,
      pathMatch: path.length > 0 ? pathMatch : 'contains',
      method,
      pageType,
      orEventKeys: orKeys.length > 0 ? orKeys : null,
    };
  });
}

/**
 * CVL-388 S16 — EVERY EVENT KEY THIS SITE HAS EVER SENT US. The `ever` list of the Funnels page's
 * own skip scan (apps/web/funnel-keys-sql.mjs FUNNEL_KEYS_SQL; packages/db/tests/funnels-s16.test.ts
 * holds the text equal): one index descent per key per partition, index-only, a few hundred probes
 * whatever the site's size.
 */
export const FUNNEL_EVER_CTE = `ever(key) as (
  (select event_key from events_v2 where workspace_id = $1 order by event_key limit 1)
  union all
  select (select e.event_key from events_v2 e
      where e.workspace_id = $1 and e.event_key > ever.key
      order by e.event_key limit 1)
    from ever where ever.key is not null)`;
const FUNNEL_EVER_KEYS_SQL = `with recursive ${FUNNEL_EVER_CTE}
select key from ever where key is not null order by key`;

/** Never named as an event the site sends: bot reports, speed readings and errors are not things a
 *  person does. The step picker's own list (apps/web/src/dashboard/internals/eventNames.js
 *  HIDDEN_EVENT_KEYS, held equal by packages/db/tests/funnels-s16.test.ts). */
export const HIDDEN_STEP_KEYS = Object.freeze([
  'bot_filtered', 'web_vitals', 'resource_error', 'exception', 'search_box', 'cart_button', 'signup_left',
]);

/** CVL-582 S17c GATE 7: the keys of a site's dropped (archived) months, which the daily rollups keep. */
const ARCHIVED_KEYS_SQL = `select distinct d.event_key as key from rollup_daily_events d
  join events_archive_months m on m.workspace_id = d.workspace_id and m.state = 'dropped'
   and d.day >= m.month and d.day < (m.month + interval '1 month')::date
  where d.workspace_id = $1`;

export async function sentEventKeys(db: FunnelDriver, workspaceId: string): Promise<string[]> {
  const rows = await db.query<{ key: string }>(FUNNEL_EVER_KEYS_SQL, [workspaceId]);
  // A key the site sent only in a dropped month is gone from events_v2 but is still a key it sent (review #1836 r3).
  const [reg] = await db.query<{ ok: boolean }>(`select to_regclass('public.events_archive_months') is not null as ok`, []);
  const archived = reg?.ok ? await db.query<{ key: string }>(ARCHIVED_KEYS_SQL, [workspaceId]) : [];
  if (archived.length === 0) return rows.map((r) => r.key);
  return [...new Set([...rows, ...archived].map((r) => r.key))].sort();
}

const stepKeys = (s: { eventKey: string; orEventKeys: string[] | null }) => [s.eventKey, ...(s.orEventKeys ?? [])];

/** "2", "2 and 3", "2, 3 and 4". */
export const stepList = (nums: number[]) =>
  nums.length === 1 ? String(nums[0]) : `${nums.slice(0, -1).join(', ')} and ${nums[nums.length - 1]}`;

/** The events of these steps the site has never sent, in step order, with the steps they are on. */
export function neverSent(steps: Array<{ eventKey: string; orEventKeys: string[] | null }>, sent: ReadonlySet<string>) {
  const keys: string[] = [];
  const at: number[] = [];
  steps.forEach((step, i) => {
    const missing = stepKeys(step).filter((k) => k !== VISIT_STEP && !sent.has(k));
    if (missing.length > 0) at.push(i + 1);
    for (const k of missing) if (!keys.includes(k)) keys.push(k);
  });
  return { keys, at };
}

/**
 * The events these steps may name as sent. One exception, the Funnels page's own (funnelPage.js
 * sentOrWaiting): a SUGGESTED funnel of page views ending on a contact tap, on a site that sends page
 * views, is waiting for its first tap (PT17 cold start builds it from the site's pages before any
 * visit), not broken.
 */
export function sentForSteps(
  steps: Array<{ eventKey: string; orEventKeys: string[] | null }>,
  sent: Iterable<string>,
  source: string | null | undefined,
): Set<string> {
  const have = new Set(sent);
  const pageBuilt = source === 'suggested' && steps.length > 0
    && steps.every((s) => ['pageview', CONTACT_METHOD_EVENT].includes(s.eventKey) && !(s.orEventKeys ?? []).length)
    && steps[steps.length - 1]!.eventKey === CONTACT_METHOD_EVENT;
  if (pageBuilt && have.has('pageview')) have.add(CONTACT_METHOD_EVENT);
  return have;
}

/**
 * CVL-388 S16 — ONLY EVENTS THE SITE REALLY SENDS. Every save goes through here: the Funnels page
 * (POST /connect/funnels), Ask's cvl_create_funnel and anything else that calls createStepFunnel or
 * replaceFunnelSteps. A step naming an event this site has never sent can never count anyone, so it
 * is refused at save time with the events the site does send, instead of being saved as a funnel
 * [removed when published: a note that named a real site or a private business detail]
 */
async function assertStepsSent(
  db: FunnelDriver,
  workspaceId: string,
  steps: NormalisedStep[],
  source: FunnelSource,
): Promise<void> {
  const sent = await sentEventKeys(db, workspaceId);
  const { keys, at } = neverSent(steps, sentForSteps(steps, sent, source));
  if (keys.length === 0) return;
  const real = sent.filter((k) => !HIDDEN_STEP_KEYS.includes(k));
  const uses = at.length === 1 && keys.length === 1
    ? `Step ${at[0]} uses “${keys[0]}”, which this site has never sent`
    : `Step${at.length === 1 ? '' : 's'} ${stepList(at)} use${at.length === 1 ? 's' : ''} ${keys.map((k) => `“${k}”`).join(', ')}, which this site has never sent`;
  const list = real.length > 0 ? `Events this site sends: ${real.join(', ')}.` : 'This site has not sent us any events yet.';
  throw new FunnelNeverSentError(`${uses}, so this funnel could never count anyone. ${list}`, real);
}

/** The refusal of a never-sent step, carrying the real keys so every door can list them. */
export class FunnelNeverSentError extends FunnelInputError {
  readonly sentKeys: string[];

  constructor(message: string, sentKeys: string[]) {
    super('never_sent', message);
    this.sentKeys = sentKeys;
  }
}

interface FunnelRecord {
  id: string;
  name: string;
  kind: FunnelKind;
  source: FunnelSource;
  created_at: string;
  default_for: SiteType | null;
}

interface StepRecord {
  id: string;
  funnel_id: string;
  position: number;
  event_key: string;
  path_contains: string | null;
  path_match: PathMatch;
  method: string | null;
  page_type: string | null;
  or_event_keys: string[] | null;
  definition_updated_at: string;
}

/**
 * Every funnel in the workspace, stage model first and the rest oldest-first.
 *
 * `created_at ASC, ctid ASC` is the ordering every other "which funnel"
 * reader in this repo already uses; keeping it identical means the list's first
 * step funnel and `getDefaultFunnelId`'s answer can never disagree about age.
 */
export async function listFunnels(db: FunnelDriver, workspaceId: string): Promise<WorkspaceFunnel[]> {
  const funnels = await db.query<FunnelRecord>(
    `SELECT id, name, kind, source, created_at, default_for FROM funnels
      WHERE workspace_id = $1
      ORDER BY (kind = 'stage_model') DESC, created_at ASC, ctid ASC`,
    [workspaceId],
  );
  if (funnels.length === 0) return [];
  const steps = await db.query<StepRecord>(
    `SELECT s.id, s.funnel_id, s.position, s.event_key, s.path_contains, s.path_match, s.method,
            s.page_type, s.or_event_keys, s.definition_updated_at
       FROM funnel_steps s JOIN funnels f ON f.id = s.funnel_id
      WHERE f.workspace_id = $1
      ORDER BY s.funnel_id, s.position ASC`,
    [workspaceId],
  );
  const byFunnel = new Map<string, FunnelStep[]>();
  for (const row of steps) {
    const list = byFunnel.get(row.funnel_id) ?? [];
    list.push({
      id: row.id,
      position: row.position,
      eventKey: row.event_key,
      pathContains: row.path_contains,
      pathMatch: row.path_match,
      method: row.method ?? null,
      pageType: row.page_type ?? null,
      orEventKeys: row.or_event_keys ?? null,
      definitionUpdatedAt: String(row.definition_updated_at),
    });
    byFunnel.set(row.funnel_id, list);
  }
  return funnels.map((f) => ({
    id: f.id,
    name: f.name,
    kind: f.kind,
    source: f.source,
    createdAt: String(f.created_at),
    defaultFor: f.default_for ?? null,
    steps: byFunnel.get(f.id) ?? [],
  }));
}

/** One funnel of this workspace, or null. The workspace_id is part of every
 *  lookup on purpose: an id from another tenant must read as "not found",
 *  never as someone else's funnel. */
export async function funnelOf(
  db: FunnelDriver,
  workspaceId: string,
  funnelId: string,
): Promise<WorkspaceFunnel | null> {
  if (!UUID_RE.test(funnelId)) return null;
  const rows = await listFunnels(db, workspaceId);
  return rows.find((r) => r.id === funnelId) ?? null;
}

export async function createStepFunnel(
  db: FunnelDriver,
  workspaceId: string,
  input: { name: unknown; steps: unknown; source?: FunnelSource },
): Promise<WorkspaceFunnel> {
  const name = normaliseFunnelName(input.name);
  const steps = normaliseSteps(input.steps);
  // A brand-new funnel cannot be carrying step ids — those name rows that do
  // not exist yet, and silently ignoring them would hide a client bug.
  if (steps.some((s) => s.id !== null)) {
    throw new FunnelInputError('bad_steps', 'A new funnel cannot reuse step ids.');
  }
  const source: FunnelSource = input.source === 'suggested' ? 'suggested' : 'owner';
  await assertStepsSent(db, workspaceId, steps, source);
  const created = await db.query<{ id: string }>(
    `INSERT INTO funnels (workspace_id, name, kind, source) VALUES ($1, $2, 'steps', $3) RETURNING id`,
    [workspaceId, name, source],
  );
  const funnelId = created[0]!.id;
  await insertSteps(db, funnelId, steps, 0);
  return (await funnelOf(db, workspaceId, funnelId))!;
}

/** Positions are 1-based and contiguous; `offset` lets the rewrite path park
 *  new rows past the survivors before the final renumber. */
export async function insertSteps(
  db: FunnelDriver,
  funnelId: string,
  steps: NormalisedStep[],
  offset: number,
): Promise<void> {
  for (const [index, step] of steps.entries()) {
    await db.exec(
      'INSERT INTO funnel_steps (funnel_id, position, event_key, path_contains, method, page_type, or_event_keys, path_match) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [funnelId, offset + index + 1, step.eventKey, step.pathContains, step.method, step.pageType, step.orEventKeys, step.pathMatch],
    );
  }
}

/**
 * Rename, and nothing else. Historical measurement is unaffected because a step
 * funnel stores no measurement — it is recomputed from `events_v2` every time —
 * and every id on the row survives, which is what makes an alert keyed on this
 * funnel survive the owner renaming it.
 */
export async function renameFunnel(
  db: FunnelDriver,
  workspaceId: string,
  funnelId: string,
  name: unknown,
): Promise<WorkspaceFunnel | null> {
  const clean = normaliseFunnelName(name);
  const existing = await funnelOf(db, workspaceId, funnelId);
  if (!existing) return null;
  await db.exec('UPDATE funnels SET name = $1 WHERE id = $2 AND workspace_id = $3', [
    clean,
    funnelId,
    workspaceId,
  ]);
  return funnelOf(db, workspaceId, funnelId);
}

/**
 * Rewrite a step funnel's steps, keeping the id of every step the caller sent
 * back.
 *
 * POSITIONS ARE PARKED IN NEGATIVE SPACE FIRST. `unique (funnel_id, position)`
 * would otherwise collide the moment two steps swap places — the same problem
 * `reorderStages` solves the same way. There is no transaction here because the
 * connect service's driver has no `transaction`, so a crash between the two
 * passes would leave the funnel's steps at negative positions; they are still
 * the owner's steps in the owner's order, and the next successful save repairs
 * them.
 */
export async function replaceFunnelSteps(
  db: FunnelDriver,
  workspaceId: string,
  funnelId: string,
  input: unknown,
): Promise<WorkspaceFunnel | null> {
  const steps = normaliseSteps(input);
  const existing = await funnelOf(db, workspaceId, funnelId);
  if (!existing) return null;
  if (existing.kind !== 'steps') {
    throw new FunnelInputError(
      'stage_model',
      'This funnel is the workspace stage model. Its steps are edited on the stages screen.',
    );
  }
  if (existing.defaultFor !== null) throw mainFunnelGuard();
  await assertStepsSent(db, workspaceId, steps, existing.source);
  const known = new Set(existing.steps.map((s) => s.id));
  const kept = new Set<string>();
  for (const step of steps) {
    if (step.id === null) continue;
    if (!known.has(step.id)) {
      throw new FunnelInputError('bad_steps', 'A step id in this save does not belong to this funnel.');
    }
    if (kept.has(step.id)) {
      throw new FunnelInputError('bad_steps', 'A step id appears twice in this save.');
    }
    kept.add(step.id);
  }

  // Pass 1: park every surviving row out of the way, and drop the rest.
  for (const [index, id] of [...known].entries()) {
    await db.exec('UPDATE funnel_steps SET position = $1 WHERE id = $2 AND funnel_id = $3', [
      -(index + 1),
      id,
      funnelId,
    ]);
  }
  for (const id of known) {
    if (!kept.has(id)) {
      await db.exec('DELETE FROM funnel_steps WHERE id = $1 AND funnel_id = $2', [id, funnelId]);
    }
  }
  // Pass 2: the final order. Rows the caller kept are updated in place so their
  // ids survive; rows without an id are new and get one.
  for (const [index, step] of steps.entries()) {
    if (step.id === null) {
      await db.exec(
        'INSERT INTO funnel_steps (funnel_id, position, event_key, path_contains, method, page_type, or_event_keys, path_match) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [funnelId, index + 1, step.eventKey, step.pathContains, step.method, step.pageType, step.orEventKeys, step.pathMatch],
      );
    } else {
      // The bump is decided INSIDE the statement: on the right-hand side of an
      // UPDATE the bare column names are the OLD values, so this compares what
      // the step matched with what it is about to match. `IS DISTINCT FROM`
      // rather than `<>` because `path_contains` is nullable and NULL <> NULL
      // is NULL, which would silently never bump. A save that only moves
      // `position` — every reorder — leaves the timestamp alone. A method
      // change (PT16) is a definition change: "WhatsApp tap" and "phone tap"
      // count different people.
      await db.exec(
        `UPDATE funnel_steps
            SET position = $1,
                event_key = $2,
                path_contains = $3,
                method = $6,
                page_type = $7,
                or_event_keys = $8,
                path_match = $9,
                definition_updated_at = CASE
                  WHEN event_key IS DISTINCT FROM $2 OR path_contains IS DISTINCT FROM $3
                    OR method IS DISTINCT FROM $6 OR page_type IS DISTINCT FROM $7
                    OR or_event_keys IS DISTINCT FROM $8::text[] OR path_match IS DISTINCT FROM $9
                  THEN now() ELSE definition_updated_at END
          WHERE id = $4 AND funnel_id = $5`,
        [index + 1, step.eventKey, step.pathContains, step.id, funnelId, step.method, step.pageType, step.orEventKeys, step.pathMatch],
      );
    }
  }
  return funnelOf(db, workspaceId, funnelId);
}

/**
 * Delete a step funnel.
 *
 * REFUSES THE STAGE MODEL, and this is the load-bearing guard of the whole
 * feature. `getDefaultFunnelId`, `applyFunnelTemplate`, `funnelStages` and
 * `listWorkspacesForUser` all take the workspace's OLDEST funnel; delete the
 * seeded row and the oldest surviving funnel becomes some saved view, which
 * would silently move the workspace's ingest attribution onto a page the owner
 * built to look at last week's checkout.
 */
export async function deleteFunnel(
  db: FunnelDriver,
  workspaceId: string,
  funnelId: string,
): Promise<'deleted' | 'not_found' | 'stage_model' | 'main_funnel'> {
  const existing = await funnelOf(db, workspaceId, funnelId);
  if (!existing) return 'not_found';
  if (existing.kind === 'stage_model') return 'stage_model';
  // CVL-388 S16: deleting it would only bring it back on the next site-type write (ensureMainFunnel).
  if (existing.defaultFor !== null) return 'main_funnel';
  await db.exec('DELETE FROM funnels WHERE id = $1 AND workspace_id = $2', [funnelId, workspaceId]);
  return 'deleted';
}

/**
 * The owner keeping a suggested funnel: `suggested` becomes `owner`.
 *
 * Nothing about the measurement changes — this only records that a person
 * looked at a funnel Convertlyft derived from their traffic and decided to keep
 * it. Until then the page must keep saying the funnel was suggested, because
 * until then it was.
 */
export async function acceptSuggestedFunnel(
  db: FunnelDriver,
  workspaceId: string,
  funnelId: string,
): Promise<WorkspaceFunnel | null> {
  const existing = await funnelOf(db, workspaceId, funnelId);
  if (!existing) return null;
  if (existing.source !== 'suggested') return existing;
  await db.exec("UPDATE funnels SET source = 'owner' WHERE id = $1 AND workspace_id = $2", [
    funnelId,
    workspaceId,
  ]);
  return funnelOf(db, workspaceId, funnelId);
}

/** CVL-388 S16: the main funnel (funnel-main.ts) is not edited or deleted directly. */
function mainFunnelGuard(): FunnelInputError {
  return new FunnelInputError(
    'main_funnel',
    'This is your main funnel, set up for you from your site type. To count different steps, make your own funnel.',
  );
}
