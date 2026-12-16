import { randomUUID } from 'node:crypto';
import type { PgDriver } from '../driver';
import { pagePathKey } from './path-key';
import { actorColumns, type PageTypeActor } from './store';
import { assertCustomUnder } from './custom-types';
import { PAGE_TYPES, PAGE_TYPE_LABELS, PAGE_TYPE_ONE, type PageType, type PageTypeStatus } from './types';

/**
 * YOUR PAGE TYPE RULES (Page types epic, slice PT9; 0319). An owner's correction sticks, and can
 * become a rule of theirs: "Are all pages under /services/ Service pages?".
 *
 *   inferPattern   what to ask after one page changed: its folder when 2 other pages share it, else
 *                  its template when 2 other pages were built from it, else nothing;
 *   previewRule    "Show me": what matches, what would change, the pages you confirmed one at a time
 *                  (never changed by a rule), up to 10 examples, the visit share with its denominator;
 *   applyRule      the rule, and its pages Confirmed "set by your rule", in ONE change batch;
 *   removeRule     the rule's pages back to the system's own latest reading, in one batch;
 *   undoBatch      (store.ts) takes back either, rule included;
 *   applyRulesToNewPages  the job's half: a page a crawl finds that an include-future rule matches.
 *
 * PRECEDENCE: a page someone confirmed on its own (you, a teammate, a connected app) > your rule >
 * the estimate. A rule never takes a page confirmed on its own, and a crawl never overwrites a
 * Confirmed page (store.ts upsertReadings). Between two rules, the newest wins.
 *
 * Who made a rule is kept (created_by; a connected app's token and name for PT19), never sent beyond
 * the team list's own ids. Words here are only those the server must say (a funnel notice, a
 * preview's sentence), in the owner's names (types.ts PAGE_TYPE_LABELS).
 */

export const RULE_KINDS = ['under', 'like'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];

/** Ask only when at least this many OTHER pages share the folder or template. */
export const MIN_OTHERS = 2;
export const MAX_EXAMPLES = 10;
const MAX_PATTERN = 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * A locale segment: part of the folder, never the folder itself ("/ar/services/x" asks about
 * "/ar/services/"). Not any two letters — "/tv/x" or "/qa/x" is a folder of its own. These are the
 * ISO 639-1 language subtags (BCP 47) sites put first in an address: the Gulf's own (ar, en, fa, ur,
 * hi), Europe's, and Asia's largest; each may carry a region or script ("en-gb", "zh-hans", "pt_br").
 */
export const LOCALE_LANGUAGES: ReadonlySet<string> = new Set([
  'ar', 'en', 'fr', 'de', 'es', 'it', 'pt', 'nl', 'ru', 'tr', 'fa', 'ur', 'hi', 'bn', 'he', 'zh', 'ja', 'ko', 'id', 'ms',
  'th', 'vi', 'tl', 'sv', 'no', 'nb', 'da', 'fi', 'pl', 'cs', 'sk', 'hu', 'ro', 'bg', 'el', 'uk', 'sr', 'hr', 'sl', 'lt',
  'lv', 'et', 'ca', 'ta', 'ml', 'te', 'sw',
]);
const isLocale = (seg: string) => {
  const m = /^([a-z]{2})(?:[-_]([a-z]{2}|[a-z]{4}))?$/.exec(seg);
  return Boolean(m && LOCALE_LANGUAGES.has(m[1]!));
};
/** Asked about a template only while it is under this share of the site's pages (owner, PT9 review). */
export const MAX_TEMPLATE_SHARE = 0.5;

export interface SiblingPage {
  pathKey: string;
  templateId: string | null;
}

export interface InferredPattern {
  kind: RuleKind;
  pattern: string;
  /** The page the question was asked about: the sentence's example for a template. */
  example: string;
  /** How many other pages share it. */
  others: number;
}

/**
 * The folder of a key ("/services/", "/ar/services/"), or null for a page at the top level. A
 * hash-router key ("/#/services/x", path-key.ts keeps the route after "#/") has no folder: its path
 * is "/" — only its template can be asked about.
 */
export function folderOf(pathKey: string): string | null {
  const segs = pathKey.split('#')[0]!.split('/').filter(Boolean);
  const lead = segs.length > 1 && isLocale(segs[0]!) ? 1 : 0;
  if (segs.length - lead < 2) return null;
  return `/${segs.slice(0, lead + 1).join('/')}/`;
}

/**
 * What to ask after `pathKey` changed, from the site's pages (`siblings`, the page itself among them):
 * its folder when at least 2 other pages share it; else its template when at least 2 other pages were
 * built from it — unless that template is half the site or more, which says nothing about this one.
 */
export function inferPattern(pathKey: string, siblings: readonly SiblingPage[], siteSize = siblings.length): InferredPattern | null {
  const folder = folderOf(pathKey);
  if (folder) {
    const others = siblings.filter((s) => s.pathKey !== pathKey && s.pathKey.startsWith(folder)).length;
    if (others >= MIN_OTHERS) return { kind: 'under', pattern: folder, example: pathKey, others };
  }
  const tpl = siblings.find((s) => s.pathKey === pathKey)?.templateId;
  if (tpl) {
    const others = siblings.filter((s) => s.pathKey !== pathKey && s.templateId === tpl).length;
    if (others >= MIN_OTHERS && others + 1 < MAX_TEMPLATE_SHARE * siteSize) return { kind: 'like', pattern: tpl, example: pathKey, others };
  }
  return null;
}

export interface RuleInput {
  kind: RuleKind;
  pattern: string;
  type: PageType;
  includeFuture?: boolean;
  /** The page the rule was made from (the sentence of a 'like' rule names it). */
  example?: string | null;
  /** PT24: one of the owner's own types, under `type` (its parent). Its pages carry it. */
  customTypeId?: string | null;
}

/**
 * A rule as the store keys pages: a folder goes through the path key ("/Services/" and
 * "/%D8%AE%D8%AF%D9%85%D8%A7%D8%AA/" are "/services/" and "/خدمات/"), always ending in "/".
 */
export function normaliseRule<T extends Partial<RuleInput>>(r: T): T {
  if (r?.kind !== 'under' || typeof r.pattern !== 'string' || r.pattern === '' || r.pattern.length > MAX_PATTERN) return r;
  const key = pagePathKey(r.pattern.split('#')[0]!);
  return { ...r, pattern: key === '/' ? '/' : `${key}/` };
}

/** A rule a caller may make (after normaliseRule): a known kind and type; a folder is "/x/" (never the whole site). */
export function validRule(r: Partial<RuleInput> | null | undefined): r is RuleInput {
  if (!r || !(RULE_KINDS as readonly string[]).includes(r.kind as string)) return false;
  if (!(PAGE_TYPES as readonly string[]).includes(r.type as string)) return false;
  const p = r.pattern;
  if (typeof p !== 'string' || p === '' || p.length > MAX_PATTERN) return false;
  if (r.kind === 'under' && !(p.startsWith('/') && p.endsWith('/') && p.length > 2 && !p.includes('//'))) return false;
  if (r.example != null && (typeof r.example !== 'string' || r.example.length > MAX_PATTERN)) return false;
  if (r.customTypeId != null && !(typeof r.customTypeId === 'string' && UUID_RE.test(r.customTypeId))) return false;
  return true;
}

/** The SQL test "page t matches rule (kind, pattern)". */
const matches = (t: string, kind: string, pattern: string) =>
  `(case when ${kind} = 'under' then left(${t}.path_key, length(${pattern})) = ${pattern} else ${t}.template_id = ${pattern} end)`;
/** A page confirmed on its own: no rule ever takes it. */
const ONE_AT_A_TIME = (t: string) => `(${t}.status = 'confirmed' and ${t}.set_by in ('you', 'teammate', 'app'))`;
/** A rule's own type of the owner's, while it is live (a retired one's rule acts as its parent). */
const LIVE_CUSTOM = (r: string) => `(select k.id from page_type_custom k
  where k.workspace_id = ${r}.workspace_id and k.id = ${r}.custom_type_id and k.retired_at is null)`;
/** What the system would show for page t now, kept under a rule (0319 page_types.system_reading). */
const READING_OF = (t: string) => `case when ${t}.status = 'confirmed' and ${t}.set_by = 'your_rule' then ${t}.system_reading
  else jsonb_build_object('status', ${t}.status, 'type', ${t}.type, 'candidates', to_jsonb(${t}.candidates),
    'not_sorted_reason', ${t}.not_sorted_reason, 'basis', ${t}.basis) end`;

/** "Pages under /services/ are Service pages" — the server's sentence (the room says the same). */
export function ruleSentenceText(r: { kind: RuleKind; pattern: string; type: PageType; example?: string | null }, customName: string | null = null): string {
  const where = r.kind === 'under' ? `under ${r.pattern}` : `like ${r.example ?? 'this one'}`;
  // PT24: a rule that carries one of the owner's own types says its name.
  return `Pages ${where} are ${customName ?? PAGE_TYPE_LABELS[r.type]}`;
}

// ── preview ─────────────────────────────────────────────────────────────

export interface PreviewExample {
  path: string;
  status: PageTypeStatus;
  type: PageType | null;
  /** False for a page you confirmed on its own (it keeps its type), or one already exactly so. */
  changes: boolean;
}

export interface RulePreview {
  matches: number;
  wouldChange: number;
  keptConfirmed: number;
  examples: PreviewExample[];
  /** Page views (measured) on the matching pages, over every page view of the window; null without a window. */
  visits: { matched: number; total: number; window: { from: string; to: string; days: number } } | null;
  sentence: string;
}

export interface PreviewOptions {
  /**
   * CTEs `win (f, t)` and `v (k, views)`: the window and page views per path key. The connect route
   * hands in the room's own (apps/web/page-types-sql.mjs PAGE_VIEWS_CTES), so the share is counted
   * exactly as the room counts it. Without them, no share is said.
   */
  viewsCtes?: string;
}

const NO_VIEWS = `win as (select null::date f, null::date t), v as (select null::text k, 0::bigint views where false)`;

export async function previewRule(db: PgDriver, ws: string, input: RuleInput, opts: PreviewOptions = {}): Promise<RulePreview> {
  const rule = normaliseRule(input);
  if (!validRule(rule)) throw new Error('not a page type rule');
  if (rule.customTypeId) await assertCustomUnder(db, ws, rule.customTypeId, rule.type);
  const [row] = await db.query<{ blob: Record<string, any> }>(
    `with ${opts.viewsCtes ?? NO_VIEWS},
     m as materialized (
       select t.path_key, t.status, t.type, t.custom_type_id, ${ONE_AT_A_TIME('t')} kept, coalesce(v.views, 0)::bigint views
         from page_types t left join v on v.k = t.path_key
        where t.workspace_id = $1 and ${matches('t', '$2', '$3')}),
     c as (select *, not kept and (status <> 'confirmed' or type is distinct from $4 or custom_type_id is distinct from $5::uuid) changes from m)
     select json_build_object(
       'matches', (select count(*)::int from c),
       'wouldChange', (select count(*)::int from c where changes),
       'keptConfirmed', (select count(*)::int from c where kept),
       'matched', (select coalesce(sum(views), 0)::bigint from c),
       'total', (select coalesce(sum(views), 0)::bigint from v),
       'from', (select f::text from win), 'to', (select t::text from win), 'days', (select (t - f + 1)::int from win),
       'examples', (select coalesce(json_agg(json_build_object('path', path_key, 'status', status, 'type', type, 'changes', changes)
                      order by changes desc, views desc, path_key), '[]'::json)
                      from (select * from c order by changes desc, views desc, path_key limit ${MAX_EXAMPLES}) x)
     ) blob`,
    [ws, rule.kind, rule.pattern, rule.type, rule.customTypeId ?? null],
  );
  const b = row!.blob;
  return {
    matches: b.matches,
    wouldChange: b.wouldChange,
    keptConfirmed: b.keptConfirmed,
    examples: b.examples,
    visits: opts.viewsCtes && b.from
      ? { matched: Number(b.matched), total: Number(b.total), window: { from: b.from, to: b.to, days: b.days } }
      : null,
    sentence: ruleSentenceText(rule),
  };
}

// ── apply, remove ───────────────────────────────────────────────────────

export interface PageChange {
  pathKey: string;
  /** The status the page had (the room moves its counts with it); absent where unknown. */
  fromStatus?: PageTypeStatus | null;
  fromType: PageType | null;
  toType: PageType | null;
}

export interface ApplyResult {
  ruleId: string;
  batchId: string;
  /** Pages the rule matches now. */
  matched: number;
  /** Pages it changed (the batch), in key order. */
  changed: PageChange[];
}

const changeOf = (r: { path_key: string; from_status?: string | null; from_type: string | null; to_type: string | null }): PageChange =>
  ({ pathKey: r.path_key, fromStatus: (r.from_status ?? null) as PageTypeStatus | null, fromType: r.from_type as PageType | null, toType: r.to_type as PageType | null });
const byKey = (a: PageChange, b: PageChange) => (a.pathKey < b.pathKey ? -1 : a.pathKey > b.pathKey ? 1 : 0);

/**
 * Make the rule and apply it, as one change batch: every page it matches, except one confirmed on
 * its own, becomes Confirmed with the rule's type, "set by your rule". A live rule for the same
 * folder or template is replaced in the same batch (an Undo brings it back).
 */
export async function applyRule(db: PgDriver, ws: string, input: RuleInput, actor: PageTypeActor): Promise<ApplyResult> {
  const rule = normaliseRule(input);
  if (!validRule(rule)) throw new Error('not a page type rule');
  if (rule.customTypeId) await assertCustomUnder(db, ws, rule.customTypeId, rule.type);
  const custom = rule.customTypeId ?? null;
  const batchId = randomUUID();
  const [kind, user, token, label] = actorColumns(actor);
  return db.transaction(async (tx) => {
    await tx.query(
      `update page_type_rules set removed_at = now(), removed_batch = $4::uuid
        where workspace_id = $1 and kind = $2 and pattern = $3 and removed_at is null returning 1`,
      [ws, rule.kind, rule.pattern, batchId],
    );
    const [made] = await tx.query<{ id: string }>(
      `insert into page_type_rules (workspace_id, kind, pattern, example_path, type, include_future, created_by, created_kind,
                                    created_by_token, created_label, applied_batch, custom_type_id)
       values ($1, $2, $3, $4, $5, $6, $7::uuid, $8, $10::uuid, $11, $9::uuid, $12::uuid) returning id::text`,
      [ws, rule.kind, rule.pattern, rule.example ?? null, rule.type, rule.includeFuture !== false, user, kind, batchId, token, label, custom],
    );
    const ruleId = made!.id;
    const changed = await tx.query<{ path_key: string; from_status: string | null; from_type: string | null; to_type: string | null }>(
      `with prev as (
         select t.path_key, t.status, t.type, t.custom_type_id, t.platform_certain, to_jsonb(t) - 'set_by_user' as snapshot, ${READING_OF('t')} as sr
           from page_types t
          where t.workspace_id = $1 and ${matches('t', '$2', '$3')} and not ${ONE_AT_A_TIME('t')}),
       up as (
         update page_types t set
           status = 'confirmed', type = $4, candidates = null, not_sorted_reason = null, basis = 'your_rule',
           set_by = 'your_rule', set_by_user = null, set_by_rule = $5::uuid, set_by_token = null, set_by_label = null,
           custom_type_id = $7::uuid, confirmed_at = now(), updated_at = now(), system_reading = p.sr
           from prev p
          where t.workspace_id = $1 and t.path_key = p.path_key
         returning t.path_key)
       insert into page_type_changes (workspace_id, batch_id, path_key, from_status, from_type, to_status, to_type,
                                      set_by, set_by_rule, overruled_platform, from_row, from_custom_type_id, to_custom_type_id)
       select $1, $6::uuid, p.path_key, p.status, p.type, 'confirmed', $4, 'your_rule', $5::uuid,
              (p.platform_certain and p.status = 'estimated' and p.type is distinct from $4), p.snapshot, p.custom_type_id, $7::uuid
         from prev p join up u on u.path_key = p.path_key
       returning path_key, from_status, from_type, to_type`,
      [ws, rule.kind, rule.pattern, rule.type, ruleId, batchId, custom],
    );
    const [count] = await tx.query<{ n: number }>(
      `select count(*)::int n from page_types t where t.workspace_id = $1 and ${matches('t', '$2', '$3')}`,
      [ws, rule.kind, rule.pattern],
    );
    await tx.query(
      `update page_type_rules set match_count = (select count(*) from page_types where workspace_id = $1 and set_by_rule = $2::uuid)
        where id = $2::uuid returning 1`,
      [ws, ruleId],
    );
    return { ruleId, batchId, matched: count!.n, changed: changed.map(changeOf).sort(byKey) };
  });
}

export type RemoveResult =
  | { status: 'removed'; batchId: string; reverted: string[]; reassigned: string[]; changed: PageChange[] }
  | { status: 'not_found' };

/** Pages held by rule $2 that another live include-future rule matches: the newest such rule each. */
const OTHER_RULE = `
  select distinct on (t.path_key) t.path_key, r.id as rid, r.type as rtype, ${LIVE_CUSTOM('r')} as rcustom
    from page_types t
    join page_type_rules r on r.workspace_id = t.workspace_id and r.removed_at is null and r.include_future
                          and ${matches('t', 'r.kind', 'r.pattern')}
   where t.workspace_id = $1 and t.status = 'confirmed' and t.set_by = 'your_rule' and t.set_by_rule = $2::uuid
   order by t.path_key, r.created_at desc`;

/**
 * Remove a rule (removed_at; never deleted) and put its pages back, as one change batch: a page
 * another of your rules (with "also new pages") matches goes to that rule; every other goes back to
 * the system's own latest reading (page_types.system_reading, which every crawl keeps fresh).
 */
export async function removeRule(db: PgDriver, ws: string, ruleId: string, _actor: PageTypeActor): Promise<RemoveResult> {
  if (!UUID_RE.test(ruleId)) return { status: 'not_found' };
  const batch = randomUUID();
  return db.transaction(async (tx) => {
    const gone = await tx.query(
      `update page_type_rules set removed_at = now(), removed_batch = $3::uuid
        where workspace_id = $1 and id = $2::uuid and removed_at is null returning 1`,
      [ws, ruleId, batch],
    );
    if (gone.length === 0) return { status: 'not_found' } as const;
    const moved = await tx.query<{ path_key: string; from_type: string | null; to_type: string | null }>(
      `with o as (${OTHER_RULE}),
       prev as (
         select t.path_key, t.status, t.type, t.custom_type_id, o.rid, o.rtype, o.rcustom, to_jsonb(t) - 'set_by_user' as snapshot
           from page_types t join o on o.path_key = t.path_key where t.workspace_id = $1),
       up as (
         update page_types t set type = p.rtype, custom_type_id = p.rcustom, set_by_rule = p.rid, confirmed_at = now(), updated_at = now()
           from prev p where t.workspace_id = $1 and t.path_key = p.path_key
         returning t.path_key)
       insert into page_type_changes (workspace_id, batch_id, path_key, from_status, from_type, to_status, to_type,
                                      set_by, set_by_rule, from_row, from_custom_type_id, to_custom_type_id)
       select $1, $3::uuid, p.path_key, p.status, p.type, 'confirmed', p.rtype, 'your_rule', p.rid, p.snapshot, p.custom_type_id, p.rcustom
         from prev p join up u on u.path_key = p.path_key
       returning path_key, from_type, to_type`,
      [ws, ruleId, batch],
    );
    const back = await tx.query<{ path_key: string; from_type: string | null; to_type: string | null }>(
      `with prev as (
         select t.path_key, t.status, t.type, t.custom_type_id, t.system_reading as sr, to_jsonb(t) - 'set_by_user' as snapshot
           from page_types t
          where t.workspace_id = $1 and t.status = 'confirmed' and t.set_by = 'your_rule' and t.set_by_rule = $2::uuid),
       up as (
         update page_types t set
           status = coalesce(p.sr->>'status', 'not_sorted'),
           type = case when p.sr->>'status' in ('estimated', 'confirmed') then p.sr->>'type' end,
           candidates = case when p.sr->>'status' = 'needs_you' then array(select jsonb_array_elements_text(p.sr->'candidates')) end,
           not_sorted_reason = case when coalesce(p.sr->>'status', 'not_sorted') = 'not_sorted'
                                    then coalesce(p.sr->>'not_sorted_reason', 'not_read_yet') end,
           basis = p.sr->>'basis', set_by = 'system', set_by_user = null, set_by_rule = null, set_by_token = null,
           set_by_label = null, confirmed_at = null, updated_at = now(), system_reading = null, custom_type_id = null
           from prev p
          where t.workspace_id = $1 and t.path_key = p.path_key
         returning t.path_key, t.status, t.type)
       insert into page_type_changes (workspace_id, batch_id, path_key, from_status, from_type, to_status, to_type,
                                      set_by, set_by_rule, from_row, from_custom_type_id)
       select $1, $3::uuid, p.path_key, p.status, p.type, u.status, u.type, 'system', $2::uuid, p.snapshot, p.custom_type_id
         from prev p join up u on u.path_key = p.path_key
       returning path_key, from_type, to_type`,
      [ws, ruleId, batch],
    );
    return {
      status: 'removed',
      batchId: batch,
      reverted: back.map((r) => r.path_key).sort(),
      reassigned: moved.map((r) => r.path_key).sort(),
      changed: [...moved, ...back].map(changeOf).sort(byKey),
    } as const;
  });
}

export interface RemovePreviewExample {
  path: string;
  /** The type the rule holds it at now. */
  type: PageType;
  /** What the page goes back to: another of your rules' type (Confirmed), or the system's own reading. */
  toStatus: PageTypeStatus;
  toType: PageType | null;
  toOtherRule: boolean;
}

export interface RemovePreview {
  kind: RuleKind;
  pattern: string;
  example: string | null;
  type: PageType;
  /** Pages the rule holds now. */
  pages: number;
  /** Of those, back to the system's own reading … */
  reverted: number;
  /** … or taken by another of your rules (with "also new pages"). */
  reassigned: number;
  examples: RemovePreviewExample[];
}

/**
 * What removeRule WOULD do (PT19: an app's dry run), by the same two steps, writing nothing: each
 * page the rule holds goes to the newest other live include-future rule that matches it, else back to
 * the system's own reading. Null when the workspace has no such live rule. Up to MAX_EXAMPLES pages, in
 * key order.
 */
export async function previewRemoveRule(db: PgDriver, ws: string, ruleId: string): Promise<RemovePreview | null> {
  if (!UUID_RE.test(ruleId)) return null;
  const [rule] = await db.query<{ kind: RuleKind; pattern: string; example_path: string | null; type: PageType }>(
    `select kind, pattern, example_path, type from page_type_rules where workspace_id = $1 and id = $2::uuid and removed_at is null`,
    [ws, ruleId],
  );
  if (!rule) return null;
  const pages = await db.query<{ path_key: string; type: PageType; rtype: PageType | null; sr: Record<string, any> | null }>(
    `with o as (${OTHER_RULE.replace('r.removed_at is null', 'r.removed_at is null and r.id <> $2::uuid')})
     select t.path_key, t.type, o.rtype, t.system_reading as sr
       from page_types t left join o on o.path_key = t.path_key
      where t.workspace_id = $1 and t.status = 'confirmed' and t.set_by = 'your_rule' and t.set_by_rule = $2::uuid
      order by t.path_key`,
    [ws, ruleId],
  );
  const examples = pages.map((p): RemovePreviewExample => {
    if (p.rtype) return { path: p.path_key, type: p.type, toStatus: 'confirmed', toType: p.rtype, toOtherRule: true };
    const status = (p.sr?.status ?? 'not_sorted') as PageTypeStatus;
    const type = status === 'estimated' || status === 'confirmed' ? ((p.sr?.type ?? null) as PageType | null) : null;
    return { path: p.path_key, type: p.type, toStatus: status, toType: type, toOtherRule: false };
  });
  const reassigned = examples.filter((e) => e.toOtherRule).length;
  return {
    kind: rule.kind, pattern: rule.pattern, example: rule.example_path, type: rule.type,
    pages: pages.length, reverted: pages.length - reassigned, reassigned, examples: examples.slice(0, MAX_EXAMPLES),
  };
}

/**
 * The template a "pages like this one" rule matches on (PT19: an app names the page, never the
 * template): the page's template id, null when the store keeps none for it, undefined when the store
 * has no such page.
 */
export async function templateOfPage(db: PgDriver, ws: string, pathOrUrl: string): Promise<string | null | undefined> {
  const [row] = await db.query<{ template_id: string | null }>(
    'select template_id from page_types where workspace_id = $1 and path_key = $2',
    [ws, pagePathKey(pathOrUrl)],
  );
  return row ? row.template_id : undefined;
}

/**
 * The job's half (H2 "apply owner rules after the system reading"): every page that is not Confirmed
 * and that a live include-future rule matches — a page this crawl found — is taken by the newest such
 * rule, as one batch per pass. Returns the pages taken.
 */
export async function applyRulesToNewPages(db: PgDriver, ws: string): Promise<number> {
  const batchId = randomUUID();
  const taken = await db.query<{ path_key: string; from_type: string | null; to_type: string | null }>(
    `with cand as (
       select distinct on (t.path_key) t.path_key, r.id as rid, r.type as rtype, ${LIVE_CUSTOM('r')} as rcustom
         from page_types t
         join page_type_rules r on r.workspace_id = t.workspace_id and r.removed_at is null and r.include_future
                               and ${matches('t', 'r.kind', 'r.pattern')}
        where t.workspace_id = $1 and t.status <> 'confirmed'
        order by t.path_key, r.created_at desc),
     prev as (
       select t.path_key, t.status, t.type, t.platform_certain, c.rid, c.rtype, c.rcustom, to_jsonb(t) - 'set_by_user' as snapshot, ${READING_OF('t')} as sr
         from page_types t join cand c on c.path_key = t.path_key where t.workspace_id = $1),
     up as (
       update page_types t set
         status = 'confirmed', type = p.rtype, candidates = null, not_sorted_reason = null, basis = 'your_rule',
         set_by = 'your_rule', set_by_user = null, set_by_rule = p.rid, set_by_token = null, set_by_label = null,
         custom_type_id = p.rcustom, confirmed_at = now(), updated_at = now(), system_reading = p.sr
         from prev p where t.workspace_id = $1 and t.path_key = p.path_key
       returning t.path_key)
     insert into page_type_changes (workspace_id, batch_id, path_key, from_status, from_type, to_status, to_type,
                                    set_by, set_by_rule, overruled_platform, from_row, to_custom_type_id)
     select $1, $2::uuid, p.path_key, p.status, p.type, 'confirmed', p.rtype, 'your_rule', p.rid,
            (p.platform_certain and p.status = 'estimated' and p.type is distinct from p.rtype), p.snapshot, p.rcustom
       from prev p join up u on u.path_key = p.path_key
     returning path_key, from_type, to_type`,
    [ws, batchId],
  );
  if (taken.length > 0) {
    // A page your rule took that a saved funnel's step matches: the owner hears of it, as from the room.
    await noticeFunnels(db, ws, taken.map(changeOf), batchId);
    await db.query(
      `update page_type_rules r set match_count = (select count(*) from page_types t where t.workspace_id = $1 and t.set_by_rule = r.id)
        where r.workspace_id = $1 and r.removed_at is null returning 1`,
      [ws],
    );
  }
  return taken.length;
}

// ── reads ────────────────────────────────────────────────────────────────

export interface RuleRow {
  id: string;
  kind: RuleKind;
  pattern: string;
  example: string | null;
  type: PageType;
  includeFuture: boolean;
  /** Pages it holds now (Confirmed, set by it). */
  pages: number;
  createdBy: 'you' | 'teammate' | 'app';
  /** The person (a member id, as the team list has it), or null for an app. */
  createdByUser: string | null;
  /** A connected app's name, for "set by Claude". */
  createdLabel: string | null;
  createdAt: string;
  /** PT24: the owner's own type its pages carry (live only; a retired one's rule acts as its parent). */
  customType: { id: string; name: string } | null;
}

/** The workspace's live rules, newest first, each with the pages it holds now. */
export async function listRules(db: PgDriver, ws: string): Promise<RuleRow[]> {
  const rows = await db.query<Record<string, any>>(
    `select r.id::text, r.kind, r.pattern, r.example_path, r.type, r.include_future, r.created_by::text, r.created_label,
            r.created_at,
            r.created_kind, k.id::text as custom_id, k.name as custom_name,
            (select count(*)::int from page_types t where t.workspace_id = r.workspace_id and t.set_by_rule = r.id
               and t.status = 'confirmed' and t.set_by = 'your_rule') as pages
       from page_type_rules r
       left join page_type_custom k on k.workspace_id = r.workspace_id and k.id = r.custom_type_id and k.retired_at is null
      where r.workspace_id = $1 and r.removed_at is null
      order by r.created_at desc, r.id`,
    [ws],
  );
  return rows.map((r) => ({
    id: r.id, kind: r.kind, pattern: r.pattern, example: r.example_path, type: r.type, includeFuture: r.include_future,
    pages: r.pages, createdBy: r.created_kind, createdByUser: r.created_kind === 'app' ? null : r.created_by,
    createdLabel: r.created_label, createdAt: new Date(r.created_at).toISOString(),
    customType: r.custom_id ? { id: r.custom_id, name: r.custom_name } : null,
  }));
}

export interface ChangeRow extends PageChange {
  fromStatus: PageTypeStatus | null;
  toStatus: string;
  setBy: string;
}

/** One batch's page changes, in key order. */
export async function batchChanges(db: PgDriver, ws: string, batchId: string): Promise<ChangeRow[]> {
  const rows = await db.query<Record<string, any>>(
    `select path_key, from_status, from_type, to_status, to_type, set_by from page_type_changes
      where workspace_id = $1 and batch_id = $2::uuid order by path_key`,
    [ws, batchId],
  );
  return rows.map((r) => ({ ...changeOf(r as never), fromStatus: r.from_status, toStatus: r.to_status, setBy: r.set_by }));
}

export interface Suggestion {
  kind: RuleKind;
  pattern: string;
  example: string;
  type: PageType;
  matches: number;
  wouldChange: number;
}

/**
 * The question after a page was set to `type`: its folder or template (inferPattern), when the
 * rule would change at least one other page, no live rule of yours says it already, and it was not
 * dismissed. Reads only the pages that could share the folder or the template.
 */
export async function suggestFor(db: PgDriver, ws: string, pathKey: string, type: PageType): Promise<Suggestion | null> {
  // '//' is no key's prefix (keys collapse double slashes): no folder, no folder match.
  const folder = folderOf(pathKey) ?? '//';
  const pages = await db.query<{ path_key: string; template_id: string | null }>(
    `select path_key, template_id from page_types
      where workspace_id = $1
        and (left(path_key, length($2)) = $2 or path_key = $3
             or template_id = (select template_id from page_types where workspace_id = $1 and path_key = $3))`,
    [ws, folder, pathKey],
  );
  const [size] = await db.query<{ n: number }>('select count(*)::int n from page_types where workspace_id = $1', [ws]);
  const found = inferPattern(pathKey, pages.map((p) => ({ pathKey: p.path_key, templateId: p.template_id })), size!.n);
  if (!found) return null;
  const [said] = await db.query(
    `select 1 from page_type_rules where workspace_id = $1 and kind = $2 and pattern = $3 and type = $4 and removed_at is null
     union all
     select 1 from page_type_rule_dismissals where workspace_id = $1 and kind = $2 and pattern = $3 and type = $4
     limit 1`,
    [ws, found.kind, found.pattern, type],
  );
  if (said) return null;
  const p = await previewRule(db, ws, { kind: found.kind, pattern: found.pattern, type });
  if (p.wouldChange === 0) return null;
  return { kind: found.kind, pattern: found.pattern, example: found.example, type, matches: p.matches, wouldChange: p.wouldChange };
}

// ── saved funnels ────────────────────────────────────────────────────────

/**
 * A re-typed page a saved funnel's step matches (funnel_steps.path_contains, as the funnel itself
 * matches pages): ONE notice per funnel, to the site's owner and the person who made the change, in the bell — never an edit of the
 * funnel. In-app only (delivered_at is set, so the outbound sweep never sends it). Once per funnel
 * per batch (the dedupe key). Returns the funnels told.
 */
export async function noticeFunnels(
  db: PgDriver, ws: string, changes: readonly PageChange[], batchId: string, actorUserId: string | null = null,
): Promise<number> {
  const retyped = changes.filter((c) => c.toType && c.fromType !== c.toType);
  if (retyped.length === 0) return 0;
  const steps = await db.query<{ id: string; name: string; path_contains: string }>(
    `select f.id::text, f.name, s.path_contains from funnels f join funnel_steps s on s.funnel_id = f.id
      where f.workspace_id = $1 and s.path_contains is not null
      order by f.created_at, f.id, s.position`,
    [ws],
  );
  const hits = new Map<string, { name: string; pages: PageChange[] }>();
  for (const s of steps) {
    const needle = s.path_contains.toLowerCase();
    const hit = hits.get(s.id) ?? { name: s.name, pages: [] };
    for (const c of retyped) if (c.pathKey.includes(needle) && !hit.pages.includes(c)) hit.pages.push(c);
    if (hit.pages.length > 0) hits.set(s.id, hit);
  }
  if (hits.size === 0) return 0;
  // The owner, and the person who made the change when they are still on the site (once each).
  const owners = await db.query<{ user_id: string }>(
    `select distinct user_id::text from workspace_members
      where workspace_id = $1 and removed_at is null and user_id is not null
        and (role = 'owner' or user_id = $2::uuid)`,
    [ws, actorUserId],
  );
  let told = 0;
  for (const [funnelId, { name, pages }] of hits) {
    const first = pages[0]!;
    const was = first.fromType ? `was ${PAGE_TYPE_ONE[first.fromType]}` : 'had no type yet';
    const more = pages.length > 1 ? ` ${pages.length - 1} more of its pages changed type too.` : '';
    const detail = `${first.pathKey} ${was}. Check the step that matches it; the funnel itself was not changed.${more}`;
    let any = false;
    for (const o of owners) {
      const made = await db.query(
        `insert into notifications (workspace_id, recipient_id, kind, title, detail, link, failed, dedupe_key, delivered_at)
         values ($1, $2::uuid, 'funnel', $3, $4, $5, false, $6, now())
         on conflict (recipient_id, dedupe_key) do nothing
         returning id`,
        [ws, o.user_id, `A page in your funnel “${name}” is now ${PAGE_TYPE_ONE[first.toType!]}`, detail,
          `#/funnels?ws=${ws}&funnel=${funnelId}`, `page-type:${batchId}:${funnelId}`],
      );
      if (made.length > 0) any = true;
    }
    if (any) told += 1;
  }
  return told;
}

// ── the correction rate (internal) ──────────────────────────────────────

export interface CorrectionRow {
  /** The estimated type people reviewed. */
  type: PageType;
  /** Estimates a person or their rule acted on (the denominator). */
  reviewed: number;
  /** Of those, how many got a different type. */
  corrected: number;
  byPerson: number;
  byRule: number;
  /** A person overruled a platform convention: the alarm that a convention is wrong. */
  overruledPlatform: number;
  /** corrected / reviewed. */
  rate: number;
}

/**
 * How often the estimates are corrected, per estimated type, over the last `days`: from the change
 * log, by you, a teammate or your rule; a batch that was undone does not count. Internal (scripts/
 * page-types-corrections.ts); never shown to a customer.
 */
export async function correctionRate(db: PgDriver, { days, workspaceId = null }: { days: number; workspaceId?: string | null }): Promise<CorrectionRow[]> {
  const rows = await db.query<Record<string, any>>(
    `select c.from_type as type, count(*)::int reviewed,
            count(*) filter (where c.to_type is distinct from c.from_type)::int corrected,
            count(*) filter (where c.to_type is distinct from c.from_type and c.set_by in ('you', 'teammate'))::int by_person,
            count(*) filter (where c.to_type is distinct from c.from_type and c.set_by = 'your_rule')::int by_rule,
            count(*) filter (where c.overruled_platform)::int overruled
       from page_type_changes c
      where c.from_status = 'estimated' and c.set_by in ('you', 'teammate', 'your_rule') and c.undoes is null
        and c.created_at > now() - make_interval(days => $1)
        and ($2::uuid is null or c.workspace_id = $2::uuid)
        and not exists (select 1 from page_type_changes u where u.workspace_id = c.workspace_id and u.undoes = c.batch_id)
      group by c.from_type
      order by c.from_type`,
    [days, workspaceId],
  );
  return rows.map((r) => ({
    type: r.type, reviewed: r.reviewed, corrected: r.corrected, byPerson: r.by_person, byRule: r.by_rule,
    overruledPlatform: r.overruled, rate: r.reviewed > 0 ? r.corrected / r.reviewed : 0,
  }));
}
