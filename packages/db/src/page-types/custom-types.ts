import { randomUUID } from 'node:crypto';
import type { PgDriver } from '../driver';
import { actorColumns, type PageTypeActor } from './store';
import { PAGE_TYPES, PAGE_TYPE_LABELS, PAGE_TYPE_ONE, type PageType } from './types';

/**
 * YOUR OWN PAGE TYPES (Page types epic, slice PT24; 0326). An owner adds a type of their own
 * [removed when published: a note that named a real site or a private business detail]
 *
 * THE PARENT DECIDES, THE NAME IS SHOWN. A page of the owner's type is stored with type = its parent
 * and custom_type_id = the owner's type, so every reader that decides (trust.ts, Insights, Top
 * products, the funnel suggester, What to do) reads the parent unchanged, and every reader that
 * displays a type joins page_type_custom for the name. The second reading never picks one.
 *
 * THE NAME IS THE OWNER'S TEXT: trimmed, inner spaces collapsed, 1 to MAX_CUSTOM_NAME characters, no
 * control character, never one of the 17's own names (case ignored) and never a live type's of the
 * same site. It is stored and answered as typed; every surface draws it as text, never as markup.
 *
 * RETIRE puts its pages back to the parent with the same status and the same "set by", as one change
 * batch (undoBatch in store.ts takes it back, the type with it). A rule that carries a retired type
 * acts as its parent. The parent itself never changes (0326's trigger): retire and add a new one.
 */

export const MAX_CUSTOM_NAME = 40;
export const MAX_CUSTOM_TYPES = 50;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * Characters a name may not hold: control characters, and the ones that change how text around them
 * reads without showing themselves: direction marks, embeddings, overrides and isolates (U+061C,
 * U+200E/F, U+202A to U+202E, U+2066 to U+2069), zero-width ones (U+200B to U+200D, U+2060, U+FEFF), and line
 * and paragraph separators; and the ones that draw as nothing: soft hyphen (U+00AD), the grapheme joiner
 * (U+034F), the Mongolian vowel separator (U+180E), the Hangul fillers (U+115F, U+1160, U+3164) and
 * the tag characters (U+E0000 to U+E007F). A name that reads one way and is stored another is refused.
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u180e\u200b-\u200f\u2028-\u202e\u2060-\u2069\u3164\ufeff\u{e0000}-\u{e007f}]/u;
/** A name compared with the 17's: lower-case, hyphens and underscores as spaces, no leading "a", "an" or "your". */
const plainName = (s: string) => s.toLowerCase().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^(a|an|your) /, '');
/** Every way the 17 are already named: the plural, one page of it ("Service page"), and the stored word. */
const BUILT_IN = new Set([...Object.values(PAGE_TYPE_LABELS), ...Object.values(PAGE_TYPE_ONE), ...PAGE_TYPES].map(plainName));

export interface CustomType {
  id: string;
  name: string;
  parent: PageType;
  /** Pages of this type now. */
  pages: number;
  createdBy: 'you' | 'teammate' | 'app';
  /** The person (a member id, as the team list has it), or null for an app. */
  createdByUser: string | null;
  createdLabel: string | null;
  createdAt: string;
}

export type CustomRefusal = 'bad_name' | 'builtin_name' | 'duplicate' | 'too_many' | 'bad_parent';

/** What the owner is told, in their words. */
export const REFUSAL_WORDS: Readonly<Record<CustomRefusal, string>> = Object.freeze({
  bad_name: `Give it a name of 1 to ${MAX_CUSTOM_NAME} characters.`,
  builtin_name: 'That name is already one of the built-in page types. Pick another.',
  duplicate: 'You already have a page type with that name.',
  too_many: `A site can have up to ${MAX_CUSTOM_TYPES} page types of its own. Retire one to add another.`,
  bad_parent: 'Pick which built-in page type it sits under.',
});

/** The name as stored, or null when it cannot be one: trimmed, inner whitespace one space, no control characters. */
export function cleanCustomName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const spaced = raw.replace(/[\t\n\r]+/g, ' ');
  // Checked before spaces are collapsed: \s would turn U+FEFF and the line separators into spaces.
  if (CONTROL.test(spaced)) return null;
  const name = spaced.replace(/\s+/g, ' ').trim();
  if (name === '' || [...name].length > MAX_CUSTOM_NAME) return null;
  return name;
}

function nameProblem(name: string | null): CustomRefusal | null {
  if (name === null) return 'bad_name';
  if (BUILT_IN.has(plainName(name))) return 'builtin_name';
  return null;
}

const LIST_SQL = `select c.id::text, c.name, c.parent, c.created_kind, c.created_by::text, c.created_label, c.created_at,
       (select count(*)::int from page_types t where t.workspace_id = c.workspace_id and t.custom_type_id = c.id) as pages
  from page_type_custom c
 where c.workspace_id = $1 and c.retired_at is null`;

const rowOf = (r: Record<string, any>): CustomType => ({
  id: r.id, name: r.name, parent: r.parent, pages: r.pages ?? 0, createdBy: r.created_kind,
  createdByUser: r.created_kind === 'app' ? null : r.created_by, createdLabel: r.created_label,
  createdAt: new Date(r.created_at).toISOString(),
});

/** The site's live types, in the fixed order of their parents, then by name. */
export async function listCustomTypes(db: PgDriver, ws: string): Promise<CustomType[]> {
  const rows = await db.query<Record<string, any>>(`${LIST_SQL} order by c.created_at, c.id`, [ws]);
  const order = (p: string) => PAGE_TYPES.indexOf(p as PageType);
  return rows.map(rowOf).sort((a, b) => order(a.parent) - order(b.parent) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : 1));
}

/** One live type of this site, by its id or its exact name (case ignored); null when there is none. */
export async function resolveCustomType(db: PgDriver, ws: string, idOrName: string): Promise<CustomType | null> {
  const key = String(idOrName ?? '').trim();
  if (key === '') return null;
  const byId = UUID_RE.test(key);
  const [row] = await db.query<Record<string, any>>(
    `${LIST_SQL} and ${byId ? 'c.id = $2::uuid' : 'lower(c.name) = lower($2)'} limit 1`,
    [ws, byId ? key : cleanCustomName(key) ?? key],
  );
  return row ? rowOf(row) : null;
}

export type AddResult = { status: 'added'; type: CustomType } | { status: 'refused'; reason: CustomRefusal; message: string };
const refused = (reason: CustomRefusal) => ({ status: 'refused' as const, reason, message: REFUSAL_WORDS[reason] });

/** Add one under `parent`. One at a time per site (the advisory lock), so the cap and the name hold. */
export async function addCustomType(
  db: PgDriver, ws: string, { name: raw, parent }: { name: unknown; parent: unknown }, actor: PageTypeActor,
): Promise<AddResult> {
  const name = cleanCustomName(raw);
  const problem = nameProblem(name);
  if (problem) return refused(problem);
  if (!(PAGE_TYPES as readonly string[]).includes(parent as string)) return refused('bad_parent');
  const [kind, user, token, label] = actorColumns(actor);
  return db.transaction(async (tx) => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('page_type_custom:' || $1::text))`, [ws]);
    const [state] = await tx.query<{ live: number; taken: boolean }>(
      `select count(*)::int live, coalesce(bool_or(lower(name) = lower($2)), false) taken
         from page_type_custom where workspace_id = $1 and retired_at is null`,
      [ws, name],
    );
    if (state!.taken) return refused('duplicate');
    if (state!.live >= MAX_CUSTOM_TYPES) return refused('too_many');
    const [made] = await tx.query<{ id: string }>(
      `insert into page_type_custom (workspace_id, name, parent, created_by, created_kind, created_by_token, created_label)
       values ($1, $2, $3, $4::uuid, $5, $6::uuid, $7) returning id::text`,
      [ws, name, parent, user, kind, token, label],
    );
    const [row] = await tx.query<Record<string, any>>(`${LIST_SQL} and c.id = $2::uuid`, [ws, made!.id]);
    return { status: 'added' as const, type: rowOf(row!) };
  });
}

export type RenameResult = { status: 'renamed'; type: CustomType } | { status: 'not_found' } | { status: 'refused'; reason: CustomRefusal; message: string };

/** Rename a live type. Its pages, rules and history keep pointing at it. */
export async function renameCustomType(db: PgDriver, ws: string, id: string, raw: unknown): Promise<RenameResult> {
  if (!UUID_RE.test(String(id))) return { status: 'not_found' };
  const name = cleanCustomName(raw);
  const problem = nameProblem(name);
  return db.transaction(async (tx) => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('page_type_custom:' || $1::text))`, [ws]);
    const [mine] = await tx.query('select 1 from page_type_custom where workspace_id = $1 and id = $2::uuid and retired_at is null', [ws, id]);
    if (!mine) return { status: 'not_found' as const };
    if (problem) return refused(problem);
    const [taken] = await tx.query(
      'select 1 from page_type_custom where workspace_id = $1 and retired_at is null and lower(name) = lower($2) and id <> $3::uuid',
      [ws, name, id],
    );
    if (taken) return refused('duplicate');
    await tx.query('update page_type_custom set name = $3 where workspace_id = $1 and id = $2::uuid returning 1', [ws, id, name]);
    const [row] = await tx.query<Record<string, any>>(`${LIST_SQL} and c.id = $2::uuid`, [ws, id]);
    return { status: 'renamed' as const, type: rowOf(row!) };
  });
}

/** What retiring would do, writing nothing: the type, and how many pages go back to its parent. */
export async function previewRetire(db: PgDriver, ws: string, id: string): Promise<{ id: string; name: string; parent: PageType; pages: number } | null> {
  if (!UUID_RE.test(String(id))) return null;
  const [row] = await db.query<Record<string, any>>(`${LIST_SQL} and c.id = $2::uuid`, [ws, id]);
  return row ? { id: row.id, name: row.name, parent: row.parent, pages: row.pages } : null;
}

export type RetireResult = { status: 'retired'; batchId: string; reverted: string[]; parent: PageType; name: string } | { status: 'not_found' };

/**
 * Retire a type: its pages go back to its parent — the same status and the same "set by", only the
 * owner's type taken off — as one change batch, which undoBatch takes back with the type itself.
 */
export async function retireCustomType(db: PgDriver, ws: string, id: string, _actor: PageTypeActor): Promise<RetireResult> {
  if (!UUID_RE.test(String(id))) return { status: 'not_found' };
  const batchId = randomUUID();
  return db.transaction(async (tx) => {
    // One change to a site's types at a time (add and rename take the same lock), so an Undo that
    // brings this one back sees every name taken before it.
    await tx.query(`select pg_advisory_xact_lock(hashtext('page_type_custom:' || $1::text))`, [ws]);
    const [gone] = await tx.query<{ name: string; parent: PageType }>(
      `update page_type_custom set retired_at = now(), retired_batch = $3::uuid
        where workspace_id = $1 and id = $2::uuid and retired_at is null returning name, parent`,
      [ws, id, batchId],
    );
    if (!gone) return { status: 'not_found' } as const;
    // Each change row says who had set the page (as the page still says), so the undo's own check —
    // the page is still exactly as this change left it — holds for every page.
    const rows = await tx.query<{ path_key: string }>(
      `with prev as (
         select t.path_key, t.status, t.type, t.set_by, t.set_by_user, t.set_by_rule, t.set_by_token,
                to_jsonb(t) - 'set_by_user' as snapshot
           from page_types t where t.workspace_id = $1 and t.custom_type_id = $2::uuid),
       up as (
         update page_types t set custom_type_id = null, updated_at = now()
           from prev p where t.workspace_id = $1 and t.path_key = p.path_key
         returning t.path_key)
       insert into page_type_changes (workspace_id, batch_id, path_key, from_status, from_type, to_status, to_type,
                                      set_by, set_by_user, set_by_rule, set_by_token, from_row, from_custom_type_id, to_custom_type_id)
       select $1, $3::uuid, p.path_key, p.status, p.type, p.status, p.type, coalesce(p.set_by, 'system'), p.set_by_user,
              p.set_by_rule, p.set_by_token, p.snapshot, $2::uuid, null
         from prev p join up u on u.path_key = p.path_key
       returning path_key`,
      [ws, id, batchId],
    );
    return { status: 'retired' as const, batchId, reverted: rows.map((r) => r.path_key).sort(), parent: gone.parent, name: gone.name };
  });
}

/**
 * The undo's half (store.ts undoBatch): the types this batch retired come back — unless a live type
 * has taken the name since, or the site is at its cap. retired_batch is kept, so a second undo finds
 * the batch and says it was already undone. 'back' when it came back, else why not ('name' or 'cap').
 */
export async function unretireBatch(tx: PgDriver, ws: string, batchId: string): Promise<'back' | NotBack> {
  await tx.query(`select pg_advisory_xact_lock(hashtext('page_type_custom:' || $1::text))`, [ws]);
  const [why] = await tx.query<{ taken: boolean; full: boolean }>(
    `select exists (select 1 from page_type_custom o where o.workspace_id = $1 and o.retired_at is null and lower(o.name) = lower(c.name)) as taken,
            (select count(*) from page_type_custom o where o.workspace_id = $1 and o.retired_at is null) >= ${MAX_CUSTOM_TYPES} as full
       from page_type_custom c where c.workspace_id = $1 and c.retired_batch = $2::uuid and c.retired_at is not null limit 1`,
    [ws, batchId],
  );
  if (!why) return 'name';
  if (why.taken) return 'name';
  if (why.full) return 'cap';
  await tx.query(
    `update page_type_custom set retired_at = null where workspace_id = $1 and retired_batch = $2::uuid and retired_at is not null returning 1`,
    [ws, batchId],
  );
  return 'back';
}

/** The type `batchId` retired, or null: its name and parent (for the undo's words), and whether it is still retired. */
export async function retiredIn(db: PgDriver, ws: string, batchId: string): Promise<{ name: string; parent: PageType; retired: boolean } | null> {
  const [hit] = await db.query<{ name: string; parent: PageType; retired: boolean }>(
    'select name, parent, retired_at is not null as retired from page_type_custom where workspace_id = $1 and retired_batch = $2::uuid limit 1',
    [ws, batchId]);
  return hit ?? null;
}

/** What the Undo of a retire says when the type could not come back (a type of that name was added since). */
/** Why an Undo could not bring a retired type back: a type of that name was added since, or the site is at its cap. */
export type NotBack = 'name' | 'cap';

/** What the Undo of a retire says when the type could not come back. */
export const notBackWords = (r: { name: string; parent: PageType }, why: NotBack = 'name') => (why === 'cap'
  ? `${r.name} did not come back: the site already has ${MAX_CUSTOM_TYPES} page types of its own. Its pages are back as ${PAGE_TYPE_LABELS[r.parent]}; retire one, add it again, then set them again.`
  : `${r.name} did not come back: you added another page type with that name since. Its pages are back as ${PAGE_TYPE_LABELS[r.parent]}; rename one of the two, then set them again.`);

/**
 * The check every write that names a custom type runs first: it is a live type of THIS site and its
 * parent is `type`. Throws otherwise (the routes and tools resolve and check before they call).
 */
export async function assertCustomUnder(db: PgDriver, ws: string, customTypeId: string, type: PageType): Promise<void> {
  const [row] = UUID_RE.test(String(customTypeId))
    ? await db.query<{ parent: string }>(
      'select parent from page_type_custom where workspace_id = $1 and id = $2::uuid and retired_at is null', [ws, customTypeId])
    : [];
  if (!row) throw new Error('not one of this site’s own page types');
  if (row.parent !== type) throw new Error(`a page type of the owner’s must sit under its parent (${type} is not ${row.parent})`);
}
