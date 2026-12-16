import { randomUUID } from 'node:crypto';
import type { PgDriver } from '../driver';
import { pagePathKey } from './path-key';
import type { ProductIdentity } from './top-products';
import { trustedType } from './trust';
import { assertCustomUnder, retiredIn, unretireBatch, type NotBack } from './custom-types';
import { PAGE_TYPES, type NotSortedReason, type PageType, type PageTypeStatus } from './types';

/**
 * THE PAGE TYPE STORE (0311), written. One function for the system's readings (the page-types
 * job), and the read every later surface builds on (typeIndex).
 *
 * upsertReadings is IDEMPOTENT: the same readings twice change nothing — not even updated_at. A
 * row is written only when something in it differs; updated_at moves only when the READING moved
 * (status, type, candidates, facts, reason, platform certainty), not when a new crawl merely
 * re-read the same page (url, run_id, fingerprint refresh quietly).
 *
 * A CONFIRMED ROW IS NEVER OVERWRITTEN by a reading: only url, run_id, fingerprint, template_id and
 * identity (the page's own Product markup, PT12/0320 — page data, not its type) refresh. Owner rules
 * (PT9) and connected apps (PT19) write through their own functions.
 *
 * A PAGE HELD BY YOUR RULE (PT9, 0319) stays Confirmed too, but the reading under it keeps moving:
 * its facts, platform certainty and last readings refresh, and system_reading keeps what the system
 * would show for it now (status, type, candidates, reason, basis), so removing the rule puts back the
 * system's current reading, not the one from the day the rule was made.
 */

export interface Reading {
  pathKey: string;
  url: string | null;
  status: PageTypeStatus;
  type: PageType | null;
  candidates: [PageType, PageType] | null;
  facts: Partial<Record<PageType, string[]>>;
  notSortedReason: NotSortedReason | null;
  platformCertain: boolean;
  basis: string | null;
  rulesType: PageType | null;
  askedType: PageType | null;
  fingerprint: string | null;
  runId: string | null;
  /** The page's schema.org Product markup (top-products.ts identityOf); absent or null = none. */
  identity?: ProductIdentity | null;
  /** The crawler's template id of the page (0319): what "pages like this one" match on. */
  templateId?: string | null;
}

/** One statement per batch: a crawl window of up to 1,000 rows is one round trip. */
export const UPSERT_BATCH = 1000;

const HELD_BY_RULE = `t.status = 'confirmed' and t.set_by = 'your_rule'`;
const SYSTEM_READING = `jsonb_build_object('status', excluded.status, 'type', excluded.type, 'candidates', to_jsonb(excluded.candidates),
      'not_sorted_reason', excluded.not_sorted_reason, 'basis', excluded.basis)`;

const UPSERT_SQL = `
  insert into page_types as t
    (workspace_id, path_key, url, status, type, candidates, facts, not_sorted_reason,
     platform_certain, basis, rules_type, asked_type, fingerprint, set_by, run_id, identity, template_id)
  select $1::uuid, r.path_key, r.url, r.status, r.type, r.candidates, coalesce(r.facts, '{}'::jsonb), r.not_sorted_reason,
         r.platform_certain, r.basis, r.rules_type, r.asked_type, r.fingerprint, 'system', r.run_id, r.identity, r.template_id
    from jsonb_to_recordset($2::jsonb) as r(
      path_key text, url text, status text, type text, candidates text[], facts jsonb, not_sorted_reason text,
      platform_certain boolean, basis text, rules_type text, asked_type text, fingerprint text, run_id text, identity jsonb, template_id text)
  on conflict (workspace_id, path_key) do update set
    url = excluded.url,
    run_id = excluded.run_id,
    fingerprint = excluded.fingerprint,
    identity = excluded.identity,
    template_id = excluded.template_id,
    status            = case when t.status = 'confirmed' then t.status            else excluded.status end,
    type              = case when t.status = 'confirmed' then t.type              else excluded.type end,
    candidates        = case when t.status = 'confirmed' then t.candidates        else excluded.candidates end,
    facts             = case when t.status = 'confirmed' and not (${HELD_BY_RULE}) then t.facts            else excluded.facts end,
    not_sorted_reason = case when t.status = 'confirmed' then t.not_sorted_reason else excluded.not_sorted_reason end,
    platform_certain  = case when t.status = 'confirmed' and not (${HELD_BY_RULE}) then t.platform_certain else excluded.platform_certain end,
    basis             = case when t.status = 'confirmed' then t.basis             else excluded.basis end,
    rules_type        = case when t.status = 'confirmed' and not (${HELD_BY_RULE}) then t.rules_type       else excluded.rules_type end,
    asked_type        = case when t.status = 'confirmed' and not (${HELD_BY_RULE}) then t.asked_type       else excluded.asked_type end,
    set_by            = case when t.status = 'confirmed' then t.set_by            else excluded.set_by end,
    system_reading    = case when ${HELD_BY_RULE} then ${SYSTEM_READING} else t.system_reading end,
    updated_at = case
      when t.status <> 'confirmed'
       and (t.status, t.type, t.candidates, t.facts, t.not_sorted_reason, t.platform_certain)
           is distinct from (excluded.status, excluded.type, excluded.candidates, excluded.facts, excluded.not_sorted_reason, excluded.platform_certain)
      then now() else t.updated_at end
  where (t.url, t.run_id, t.fingerprint, t.identity, t.template_id) is distinct from (excluded.url, excluded.run_id, excluded.fingerprint, excluded.identity, excluded.template_id)
     or (t.status <> 'confirmed'
         and (t.status, t.type, t.candidates, t.facts, t.not_sorted_reason, t.platform_certain,
              t.basis, t.rules_type, t.asked_type, t.set_by)
             is distinct from (excluded.status, excluded.type, excluded.candidates, excluded.facts, excluded.not_sorted_reason,
              excluded.platform_certain, excluded.basis, excluded.rules_type, excluded.asked_type, excluded.set_by))
     or (${HELD_BY_RULE}
         and (t.facts, t.platform_certain, t.rules_type, t.asked_type, t.system_reading)
             is distinct from (excluded.facts, excluded.platform_certain, excluded.rules_type, excluded.asked_type, ${SYSTEM_READING}))`;

/** Write the system's readings. Keys must be unique within one call. Returns the rows written. */
export async function upsertReadings(db: PgDriver, workspaceId: string, readings: readonly Reading[]): Promise<number> {
  let written = 0;
  for (let i = 0; i < readings.length; i += UPSERT_BATCH) {
    const batch = readings.slice(i, i + UPSERT_BATCH).map((r) => ({
      path_key: r.pathKey, url: r.url, status: r.status, type: r.type, candidates: r.candidates, facts: r.facts,
      not_sorted_reason: r.notSortedReason, platform_certain: r.platformCertain, basis: r.basis,
      rules_type: r.rulesType, asked_type: r.askedType, fingerprint: r.fingerprint, run_id: r.runId, identity: r.identity ?? null,
      template_id: r.templateId ?? null,
    }));
    const rows = await db.query(`${UPSERT_SQL} returning 1`, [workspaceId, JSON.stringify(batch)]);
    written += rows.length;
  }
  return written;
}

export interface IndexedType {
  type: PageType | null;
  status: PageTypeStatus;
  /** trustedType(): the type a reader may ACT on, or null. */
  trusted: PageType | null;
}

/** Every key of a workspace with its type, status and trusted type (one read, for a whole job or request). */
export async function typeIndex(db: PgDriver, workspaceId: string): Promise<Map<string, IndexedType>> {
  const rows = await db.query<{ path_key: string; type: PageType | null; status: PageTypeStatus; platform_certain: boolean }>(
    'select path_key, type, status, platform_certain from page_types where workspace_id = $1',
    [workspaceId],
  );
  return new Map(rows.map((r) => [r.path_key, { type: r.type, status: r.status, trusted: trustedType(r) as PageType | null }]));
}

// ── the owner's writes (PT8: the Page types room; 0315) ─────────────────────

/** The most pages one set may name: the room sends one at a time; a later bulk action up to this. */
export const MAX_SET_PATHS = 100;

/**
 * Who sets a type: from the room, the owner ("you") or another seat with the Tasks right ("teammate");
 * through MCP (PT19), a connected app — its token (api_tokens.id) and its name as it was ("Claude").
 */
export type PageTypeActor = PersonActor | AppActor;

export interface PersonActor {
  kind: 'you' | 'teammate';
  userId: string;
}

export interface AppActor {
  kind: 'app';
  /** api_tokens.id of the token that wrote (stored, never sent to a client). */
  tokenId: string;
  /** The app's name without " (connected app)": the room says "set by <label>". */
  label: string;
}

/** The actor's columns: [set_by, set_by_user, set_by_token, set_by_label]. */
export function actorColumns(actor: PageTypeActor): [PageTypeActor['kind'], string | null, string | null, string | null] {
  return actor.kind === 'app' ? ['app', null, actor.tokenId, actor.label] : [actor.kind, actor.userId, null, null];
}

/**
 * "A person confirmed this page" (F-Q8): a connected app never overwrites the owner's or a teammate's
 * own confirmation — it is kept, and said so. A page your rule holds is not a person's confirmation of
 * that page, so an app's named-page set may still take it (one page's confirmation outranks your rule,
 * as in the room).
 */
const PERSON_HELD = (t: string, by: string) => `(${by} = 'app' and ${t}.status = 'confirmed' and ${t}.set_by in ('you', 'teammate'))`;

/** "This page is already exactly so": Confirmed as $type by this same setter. A set leaves it alone. */
const ALREADY_SO = (t: string, type: string, by: string, user: string, token: string, custom: string) =>
  `(${t}.status = 'confirmed' and ${t}.type = ${type} and ${t}.set_by = ${by}
    and ${t}.set_by_user is not distinct from ${user}::uuid and ${t}.set_by_token is not distinct from ${token}::uuid
    and ${t}.custom_type_id is not distinct from ${custom}::uuid)`;

export interface SetPreviewRow {
  pathKey: string;
  status: PageTypeStatus;
  type: PageType | null;
  /** False for a page already exactly so, or kept (setPageTypes leaves both alone). */
  changes: boolean;
  /** A person confirmed it, and this set is an app's: kept as it is. */
  kept: boolean;
}

/**
 * What setPageTypes WOULD do with the same arguments, by the same "already so" rule, writing nothing
 * (PT19: an app's dry run). Rows in key order; paths the store has no row for in `missing`.
 */
export async function previewSetPageTypes(
  db: PgDriver,
  workspaceId: string,
  { paths, type, actor, customTypeId = null }: { paths: readonly string[]; type: PageType; actor: PageTypeActor; customTypeId?: string | null },
): Promise<{ rows: SetPreviewRow[]; missing: string[] }> {
  if (!(PAGE_TYPES as readonly string[]).includes(type)) throw new Error(`not a page type: ${String(type)}`);
  if (paths.length === 0 || paths.length > MAX_SET_PATHS) throw new Error(`between 1 and ${MAX_SET_PATHS} pages`);
  if (customTypeId) await assertCustomUnder(db, workspaceId, customTypeId, type);
  const keys = [...new Set(paths.map((p) => pagePathKey(p)))];
  const [by, user, token] = actorColumns(actor);
  const rows = await db.query<{ path_key: string; status: PageTypeStatus; type: PageType | null; changes: boolean; kept: boolean }>(
    `select t.path_key, t.status, t.type, ${PERSON_HELD('t', '$4')} as kept,
            not ${PERSON_HELD('t', '$4')} and not ${ALREADY_SO('t', '$3', '$4', '$5', '$6', '$7')} as changes
       from page_types t where t.workspace_id = $1 and t.path_key = any($2::text[]) order by t.path_key`,
    [workspaceId, keys, type, by, user, token, customTypeId],
  );
  const have = new Set(rows.map((r) => r.path_key));
  return {
    rows: rows.map((r) => ({ pathKey: r.path_key, status: r.status, type: r.type, changes: r.changes, kept: r.kept })),
    missing: keys.filter((k) => !have.has(k)),
  };
}

export interface SetResult {
  /** The batch to hand to undoBatch: every row this set changed, and nothing else. */
  batchId: string;
  /** Path keys whose row changed. */
  changed: string[];
  /** Path keys the store holds no row for: reported, never invented. */
  missing: string[];
  /** Path keys a person confirmed, kept as they are because this set is an app's (PT19). */
  kept: string[];
}

/**
 * The owner says what pages are: each becomes Confirmed with `type`, set by the actor. With
 * `customTypeId` (PT24), one of the owner's own types: `type` must be its parent (the page keeps the
 * parent as its type, for every reader that decides); without it, the page has none. One change row
 * per page under one batch id, carrying the row as it was (from_row, 0315) so undoBatch can put it
 * back. A page already Confirmed as `type` by the same person is left as it is. overruled_platform
 * marks a person overruling a platform convention for a different type (the "rule bug" alarm).
 */
export async function setPageTypes(
  db: PgDriver,
  workspaceId: string,
  { paths, type, actor, customTypeId = null }: { paths: readonly string[]; type: PageType; actor: PageTypeActor; customTypeId?: string | null },
): Promise<SetResult> {
  if (!(PAGE_TYPES as readonly string[]).includes(type)) throw new Error(`not a page type: ${String(type)}`);
  if (paths.length === 0 || paths.length > MAX_SET_PATHS) throw new Error(`between 1 and ${MAX_SET_PATHS} pages`);
  if (customTypeId) await assertCustomUnder(db, workspaceId, customTypeId, type);
  const keys = [...new Set(paths.map((p) => pagePathKey(p)))];
  const [by, user, token, label] = actorColumns(actor);
  const batchId = randomUUID();
  return db.transaction(async (tx) => {
    const held = await tx.query<{ path_key: string; kept: boolean }>(
      `select t.path_key, ${PERSON_HELD('t', '$3')} as kept from page_types t where t.workspace_id = $1 and t.path_key = any($2::text[])`,
      [workspaceId, keys, by],
    );
    const have = new Set(held.map((r) => r.path_key));
    const changed = await tx.query<{ path_key: string }>(
      `with prev as (
         select t.path_key, t.status, t.type, t.custom_type_id, t.platform_certain, to_jsonb(t) - 'set_by_user' as snapshot
           from page_types t
          where t.workspace_id = $1 and t.path_key = any($2::text[])
            and not ${ALREADY_SO('t', '$3', '$4', '$5', '$7', '$9')} and not ${PERSON_HELD('t', '$4')}),
       up as (
         update page_types t set
           status = 'confirmed', type = $3, candidates = null, not_sorted_reason = null,
           basis = case when $4 = 'app' then 'app' else 'owner' end,
           set_by = $4, set_by_user = $5::uuid, set_by_rule = null, set_by_token = $7::uuid, set_by_label = $8,
           custom_type_id = $9::uuid, confirmed_at = now(), updated_at = now()
           from prev p
          where t.workspace_id = $1 and t.path_key = p.path_key
         returning t.path_key)
       insert into page_type_changes (workspace_id, batch_id, path_key, from_status, from_type, to_status, to_type,
                                      set_by, set_by_user, set_by_token, overruled_platform, from_row, from_custom_type_id, to_custom_type_id)
       select $1, $6::uuid, p.path_key, p.status, p.type, 'confirmed', $3, $4, $5::uuid, $7::uuid,
              (p.platform_certain and p.status = 'estimated' and p.type is distinct from $3), p.snapshot, p.custom_type_id, $9::uuid
         from prev p join up u on u.path_key = p.path_key
       returning path_key`,
      [workspaceId, keys, type, by, user, batchId, token, label, customTypeId],
    );
    return {
      batchId,
      changed: changed.map((r) => r.path_key).sort(),
      missing: keys.filter((k) => !have.has(k)),
      kept: held.filter((r) => r.kept).map((r) => r.path_key).sort(),
    };
  });
}

export type UndoResult =
  | {
    status: 'undone'; restored: string[]; skipped: string[];
    /** Pages left under a rule that is no longer live, put back to the system's reading in the same undo (PT9). */
    orphaned: string[];
    /** The undo's own batch (its change rows), for the funnel notice. */
    undoBatchId: string;
    /**
     * PT24, an undo of a retire only: whether the type came back. False when a type of that name was
     * added since (its pages are back as its parent); `type` names it for the owner's words.
     */
    typeBack?: boolean;
    type?: { name: string; parent: PageType };
    /** Why it did not come back: a type of that name was added since, or the site is at its cap. */
    notBack?: NotBack;
  }
  | { status: 'not_found' }
  | { status: 'already_undone' };

/**
 * Takes a set back: every page of the batch gets EXACTLY the row it had before (its reading, its
 * status, who had set it and when), except the url, run and fingerprint a crawl may have refreshed
 * since. A page someone changed again after the batch is left alone (skipped). The undo is logged as
 * its own rows pointing at the batch (`undoes`), and a batch is undone once.
 *
 * Who had set the page before is found again through the change that set it (a set, never an undo's
 * own row, by the same kind of setter), not kept in from_row, so a person the erase plan removed from
 * the log stays removed.
 *
 * YOUR RULES TOO (PT9): a batch that made a rule (page_type_rules.applied_batch) takes the rule away
 * with its pages, and a batch that removed one (removed_batch) brings it back — unless a rule for
 * the same folder or template has been made since. A rule that changed no page is undone all the same.
 */
/** The page t is still exactly as change c left it, so an undo may put it back (c: the change row). */
const RESTORABLE = `t.status = c.to_status and t.type is not distinct from c.to_type
            and t.set_by_user is not distinct from c.set_by_user
            and (c.set_by_token is null or t.set_by_token is not distinct from c.set_by_token)
            and t.custom_type_id is not distinct from c.to_custom_type_id`;

export async function undoBatch(db: PgDriver, workspaceId: string, batchId: string, actor: PageTypeActor): Promise<UndoResult> {
  const [by, user, token] = actorColumns(actor);
  return db.transaction(async (tx) => {
    // Lock the batch's pages first, so two undos of one batch run one after the other and the second
    // sees the first's rows below. (The change rows themselves cannot be locked: the log is
    // append-only, and the room's role holds no UPDATE on it.)
    await tx.query(
      `select 1 from page_types where workspace_id = $1 and path_key in (
         select path_key from page_type_changes where workspace_id = $1 and batch_id = $2::uuid)
       order by path_key for update`,
      [workspaceId, batchId],
    );
    const [done] = await tx.query('select 1 from page_type_changes where workspace_id = $1 and undoes = $2::uuid limit 1', [workspaceId, batchId]);
    if (done) return { status: 'already_undone' } as const;
    const batch = await tx.query<{ path_key: string }>(
      'select path_key from page_type_changes where workspace_id = $1 and batch_id = $2::uuid and from_row is not null order by id',
      [workspaceId, batchId],
    );
    const undoId = randomUUID();
    // PT24: a type of the owner's this batch retired comes back first, so its pages can carry it again.
    const retired = await retiredIn(tx, workspaceId, batchId);
    const outcome = retired !== null && retired.retired ? await unretireBatch(tx, workspaceId, batchId) : null;
    const unretired = outcome === 'back';
    const typeOf = retired && outcome
      ? { typeBack: unretired, type: { name: retired.name, parent: retired.parent }, ...(outcome === 'back' ? {} : { notBack: outcome }) }
      : {};
    if (batch.length === 0) {
      const [rule] = await tx.query<{ live: boolean }>(
        `select removed_at is null as live from page_type_rules
          where workspace_id = $1 and (applied_batch = $2::uuid or removed_batch = $2::uuid) limit 1`,
        [workspaceId, batchId],
      );
      if (!rule && !retired) return { status: 'not_found' } as const;
      if (!(await undoRules(tx, workspaceId, batchId, undoId)) && !unretired) {
        if (!(retired?.retired)) return { status: 'already_undone' } as const;
        // A retire with no pages whose name was taken since: nothing can come back. It is spent.
        await tx.query('update page_type_custom set retired_batch = null where workspace_id = $1 and retired_batch = $2::uuid returning 1', [workspaceId, batchId]);
      }
      const orphaned = await revertOrphans(tx, workspaceId, batchId, undoId);
      return { status: 'undone', restored: [], skipped: [], orphaned, undoBatchId: undoId, ...typeOf } as const;
    }
    const restored = await tx.query<{ path_key: string }>(
      `with c as (
         select c.id, c.path_key, c.to_status, c.to_type, c.set_by_user, c.set_by_token, c.to_custom_type_id,
                jsonb_populate_record(null::page_types, c.from_row) as r
           from page_type_changes c
          where c.workspace_id = $1 and c.batch_id = $2::uuid and c.from_row is not null),
       todo as (
         select c.*, t.status as cur_status, t.type as cur_type, t.custom_type_id as cur_custom, to_jsonb(t) - 'set_by_user' as snapshot,
                -- A type of the owner's comes back only while it is live (never a retired one).
                (select k.id from page_type_custom k
                  where k.workspace_id = $1 and k.id = (c.r).custom_type_id and k.retired_at is null) as custom,
                case when (c.r).set_by in ('you', 'teammate') then (
                  select x.set_by_user from page_type_changes x
                   where x.workspace_id = $1 and x.path_key = c.path_key and x.id < c.id and x.undoes is null
                     and x.set_by = (c.r).set_by
                     and x.to_status = (c.r).status and x.to_type is not distinct from (c.r).type
                   order by x.id desc limit 1)
                end as who
           from c join page_types t on t.workspace_id = $1 and t.path_key = c.path_key
          where ${RESTORABLE}),
       up as (
         update page_types t set
           status = (d.r).status, type = (d.r).type, candidates = (d.r).candidates, facts = (d.r).facts,
           not_sorted_reason = (d.r).not_sorted_reason, platform_certain = (d.r).platform_certain,
           basis = (d.r).basis, rules_type = (d.r).rules_type, asked_type = (d.r).asked_type,
           set_by = (d.r).set_by, set_by_user = d.who, set_by_rule = (d.r).set_by_rule,
           set_by_token = (d.r).set_by_token, set_by_label = (d.r).set_by_label,
           confirmed_at = (d.r).confirmed_at, updated_at = (d.r).updated_at, system_reading = (d.r).system_reading,
           custom_type_id = d.custom
           from todo d
          where t.workspace_id = $1 and t.path_key = d.path_key
         returning t.path_key)
       insert into page_type_changes (workspace_id, batch_id, path_key, from_status, from_type, to_status, to_type,
                                      set_by, set_by_user, set_by_token, from_row, undoes, from_custom_type_id, to_custom_type_id)
       select $1, $3::uuid, d.path_key, d.cur_status, d.cur_type, (d.r).status, (d.r).type, $4, $5::uuid, $6::uuid, d.snapshot, $2::uuid,
              d.cur_custom, d.custom
         from todo d join up u on u.path_key = d.path_key
       returning path_key`,
      [workspaceId, batchId, undoId, by, user, token],
    );
    await undoRules(tx, workspaceId, batchId, undoId);
    const orphaned = await revertOrphans(tx, workspaceId, batchId, undoId);
    const back = new Set(restored.map((r) => r.path_key));
    return {
      status: 'undone',
      restored: [...back].sort(),
      skipped: batch.map((r) => r.path_key).filter((k) => !back.has(k)),
      orphaned,
      undoBatchId: undoId,
      ...typeOf,
    } as const;
  });
}

/**
 * What undoBatch would put back (PT19: an app's dry run of an undo), by undoBatch's own filter
 * (RESTORABLE), writing nothing: each page of the batch, with `restores` false for one changed again
 * since (undoBatch leaves it alone). In key order.
 */
export async function undoPreview(db: PgDriver, workspaceId: string, batchId: string): Promise<Array<{
  pathKey: string; fromStatus: PageTypeStatus | null; fromType: PageType | null; toStatus: PageTypeStatus; toType: PageType | null; restores: boolean;
}>> {
  const rows = await db.query<Record<string, any>>(
    `select c.path_key, c.from_status, c.from_type, c.to_status, c.to_type, coalesce(${RESTORABLE}, false) as restores
       from page_type_changes c
       left join page_types t on t.workspace_id = $1 and t.path_key = c.path_key
      where c.workspace_id = $1 and c.batch_id = $2::uuid and c.from_row is not null
      order by c.path_key`,
    [workspaceId, batchId],
  );
  return rows.map((r) => ({
    pathKey: r.path_key, fromStatus: r.from_status, fromType: r.from_type, toStatus: r.to_status, toType: r.to_type, restores: r.restores,
  }));
}

/**
 * Whether undoBatch would take this batch back, by its own two checks, writing nothing (PT19: an app's
 * dry run of an undo): 'already_undone', 'not_found' (no page row with a before-row and no rule made or
 * removed in it), else 'open'.
 */
export async function undoState(db: PgDriver, workspaceId: string, batchId: string): Promise<'open' | 'not_found' | 'already_undone'> {
  const [done] = await db.query('select 1 from page_type_changes where workspace_id = $1 and undoes = $2::uuid limit 1', [workspaceId, batchId]);
  if (done) return 'already_undone';
  const [any] = await db.query(
    `select 1 where exists (select 1 from page_type_changes where workspace_id = $1 and batch_id = $2::uuid and from_row is not null)
        or exists (select 1 from page_type_rules where workspace_id = $1 and (applied_batch = $2::uuid or removed_batch = $2::uuid))
        or exists (select 1 from page_type_custom where workspace_id = $1 and retired_batch = $2::uuid)`,
    [workspaceId, batchId],
  );
  return any ? 'open' : 'not_found';
}

/** The rule half of an undo: the rule the batch made goes, the rule it removed comes back. True when one moved. */
async function undoRules(tx: PgDriver, workspaceId: string, batchId: string, undoId: string): Promise<boolean> {
  const gone = await tx.query(
    `update page_type_rules set removed_at = now(), removed_batch = $3::uuid
      where workspace_id = $1 and applied_batch = $2::uuid and removed_at is null returning 1`,
    [workspaceId, batchId, undoId],
  );
  const back = await tx.query(
    `update page_type_rules r set removed_at = null, removed_batch = null
      where r.workspace_id = $1 and r.removed_batch = $2::uuid and r.removed_at is not null
        and not exists (select 1 from page_type_rules o
                         where o.workspace_id = $1 and o.kind = r.kind and o.pattern = r.pattern and o.removed_at is null)
     returning 1`,
    [workspaceId, batchId],
  );
  return gone.length + back.length > 0;
}

/**
 * After an undo, no page may stay "set by your rule" under a rule that is not live (an old batch put
 * a page back under a rule a newer one for the same folder replaced, or a rule the undo took away):
 * each goes back to the system's own reading (system_reading), logged in the same undo batch.
 */
async function revertOrphans(tx: PgDriver, workspaceId: string, batchId: string, undoId: string): Promise<string[]> {
  const rows = await tx.query<{ path_key: string }>(
    `with prev as (
       select t.path_key, t.status, t.type, t.set_by_rule, t.system_reading as sr, to_jsonb(t) - 'set_by_user' as snapshot
         from page_types t
        where t.workspace_id = $1 and t.status = 'confirmed' and t.set_by = 'your_rule'
          and not exists (select 1 from page_type_rules r
                           where r.workspace_id = $1 and r.id = t.set_by_rule and r.removed_at is null)),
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
                                    set_by, set_by_rule, from_row, undoes)
     select $1, $3::uuid, p.path_key, p.status, p.type, u.status, u.type, 'system', p.set_by_rule, p.snapshot, $2::uuid
       from prev p join up u on u.path_key = p.path_key
     returning path_key`,
    [workspaceId, batchId, undoId],
  );
  return rows.map((r) => r.path_key).sort();
}
