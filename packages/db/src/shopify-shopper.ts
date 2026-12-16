import type { PgDriver } from './driver';
import { EXPORT_OMIT } from './gdpr';
import { FIRST_TOUCH_FLAG_COLUMN, withFirstTouch } from './events-store';
import { DETACHED_EVENTS_PATTERN, UNPLANNED_SCHEMAS } from './gdpr-plan';
import { BASELINE_LOCK_SQL } from './watch-baselines';

/**
 * One shopper's export and erase (Shopify epic T11): the mandatory
 * customers/data_request and customers/redact webhooks. gdpr.ts erases a
 * whole workspace or a Convertlyft user; this erases one end visitor of ONE
 * workspace and never reads another.
 *
 * WHO THE SHOPPER IS. The visitors rows of the workspace whose external_id or
 * identified_email (any case) matches, plus every row joined to them through
 * merged_into (0005: the anonymous rows an identify stitched in are the same
 * person).
 *
 * WHAT IS THEIRS. Rows keyed by their visitor ids, and rows keyed by their
 * sessions: the session ids in sessions and in events_v2 for those visitors.
 * A session id is per workspace (sessions' key is workspace_id, session_id).
 *
 * THE COVERAGE RULE. A table holds visitor-level data when it has a column
 * named in SHOPPER_COLUMNS or a foreign key to visitors or sessions.
 * shopify-shopper-coverage.test.ts walks the schema and fails when such a
 * table is in neither SHOPPER_PLAN nor SHOPPER_EXCLUDED, so a new one is
 * decided before it can keep a shopper's rows.
 *
 * NOT REACHED HERE. Replay bytes packed to Storage (0269) are returned as
 * object keys for the caller to delete; events partitions archived to Storage
 * (events-archive.ts) are not rewritten; free-form jsonb elsewhere
 * (insights, ask turns) is not scanned for a quoted session id.
 */

export const SHOPPER_COLUMNS = [
  'visitor_id', 'anonymous_id', 'session_id', 'visitor_ids', 'session_ids', 'identified_email', 'external_id',
  // CVL-888: a summary table's distinct-count sketch (0322, 0572): the hashes of the visitors or visits behind a row.
  'ids',
] as const;

/** Parents whose foreign keys mark a table as visitor-level. */
const SHOPPER_PARENTS = ['visitors', 'sessions'];

export interface ShopperStep {
  table: string;
  /** erase: delete the matching rows. scrub_hash: remove the ids' hashtextextended
   *  values from a bigint[] of hashes (admin_hourly's distinct-count sketch, 0257).
   *  scrub_sample: remove the session's entries from a jsonb array of stored samples
   *  (each names its session in 's'), only in the hours their sessions touched. */
  action: 'erase' | 'scrub_hash' | 'scrub_sample';
  column: string;
  /** scrub_sample: the rows' grain. vital_page: `latest` is an array of samples. friction_sample (CVL-839 P1b): an
   *  object, samples {t, id (event), s} and texts {t, id (event), tx}; a text goes with a dropped sample's event. */
  grain?: 'vital_page' | 'friction_sample';
  /** scrub_sample (CVL-839 P1b): the site's whole rows of the grain, not the hours their sessions touched. A day row of
   *  a pruned day may have no session or event left to bound it by. */
  whole?: true;
  /** What the column holds: a visitor id, or a session id. any: hashes of either (one id type per row). */
  key: 'visitor' | 'session' | 'any';
  why: string;
}

/** In erase order: the sample scrub first (its bounds read their sessions), visitors last (sessions cascade from
 *  it; merged_into points within the set). */
export const SHOPPER_PLAN: readonly ShopperStep[] = [
  { table: 'public.rollup_hour', action: 'scrub_sample', column: 'latest', key: 'session', grain: 'vital_page', why: "Site health's slow-load samples (vital_page): their entries go, the counts stay (R-S6-02)" },
  // CVL-839 P1b (owner 18 Nov 2026, "A"): the friction examples name the visit and the event; the hours' and the days'.
  { table: 'public.rollup_hour', action: 'scrub_sample', column: 'latest', key: 'session', grain: 'friction_sample', why: "a friction kind's example visits and their texts: their entries go, the counts stay" },
  // CVL-839 P1b: once a day's hours are pruned (0598) its day rows are the only copy, and no hour is left for 0572's
  // trigger to drop the day from, so the redact scrubs them itself: whole site, as no session may bound a pruned day.
  { table: 'public.rollup_local_day', action: 'scrub_sample', column: 'latest', key: 'session', grain: 'vital_page', whole: true, why: "a day's slow-load samples: their entries go, the counts stay" },
  { table: 'public.rollup_local_day', action: 'scrub_sample', column: 'latest', key: 'session', grain: 'friction_sample', whole: true, why: "a day's friction examples and their texts: their entries go, the counts stay" },
  { table: 'public.rollup_local_day', action: 'scrub_hash', column: 'ids', key: 'any', why: "hashed visitor or visit ids behind a day row's distinct count; the counts stay" },
  // CVL-888 (owner 13 Nov 2026): the summary tables' sketches hold the same hashes as admin_hourly's, for up to
  // ROLLUP_KEEP_DAYS, so they go too. The whole site's rows are read, in one pass per table: a row outside the hours
  // their visits touched cannot be missed. A day or longer can then read one below until a rebuild (accepted). THE
  // LIMIT, an hour row over the sketch's cap, is pinned in packages/db/tests/shopper-rollup-ids-cvl888.test.ts.
  { table: 'public.rollup_hour', action: 'scrub_hash', column: 'ids', key: 'any', why: "hashed visitor or visit ids behind a summary row's distinct count; the counts stay" },
  { table: 'public.rollup_session_hour', action: 'scrub_hash', column: 'ids', key: 'any', why: "hashed visitor or visit ids behind a visit summary row's distinct count; the counts stay" },
  { table: 'public.events_v2', action: 'erase', column: 'visitor_id', key: 'visitor', why: 'raw events; through the parent so every attached partition is reached' },
  { table: 'public.heatmap_points', action: 'erase', column: 'session_id', key: 'session', why: 'clicks and scrolls of their sessions' },
  { table: 'operator.workbench_edit_rows', action: 'erase', column: 'session_id', key: 'session', why: "0615: a workbench edit's old values for their sessions (the edit's undo then leaves those sessions alone)" },
  { table: 'public.session_paths', action: 'erase', column: 'session_id', key: 'session', why: 'the pages their sessions viewed (0407)' },
  { table: 'public.replay_chunks', action: 'erase', column: 'session_id', key: 'session', why: 'replay bytes not yet packed to Storage' },
  { table: 'public.replay_recordings', action: 'erase', column: 'session_id', key: 'session', why: 'the recording row; object_path names the packed bytes' },
  { table: 'public.replay_picks', action: 'erase', column: 'session_id', key: 'session', why: "the day's picked recordings and their summary" },
  { table: 'public.replay_watched', action: 'erase', column: 'session_id', key: 'session', why: 'who on the team watched their recording' },
  // CVL-994 (0606): the workbench's rows per site day and person, and the funnel stages they reached that day.
  { table: 'public.wb_visitor_day', action: 'erase', column: 'visitor_id', key: 'visitor', why: "the workbench's row per day they visited: totals, first visit, browser" },
  { table: 'public.wb_visitor_day_step', action: 'erase', column: 'visitor_id', key: 'visitor', why: 'the funnel stages they reached each day, and the order value' },
  { table: 'public.sessions', action: 'erase', column: 'visitor_id', key: 'visitor', why: 'their sessions (also cascades from visitors)' },
  { table: 'public.admin_hourly', action: 'scrub_hash', column: 'visitor_ids', key: 'visitor', why: 'hashed ids in the hourly distinct-count sketch; the counts stay' },
  { table: 'public.admin_hourly', action: 'scrub_hash', column: 'session_ids', key: 'session', why: 'hashed ids in the hourly distinct-count sketch; the counts stay' },
  { table: 'public.visitors', action: 'erase', column: 'id', key: 'visitor', why: 'the identity: anonymous id, email, external id, traits, first touch' },
];

/** Tables with a visitor-key column that never hold a shop's shopper, or that another step's write already clears. */
export const SHOPPER_EXCLUDED: Readonly<Record<string, string>> = {
  'public.internal_visitors': "convertlyft.example's own cookie for a Convertlyft user who signed in (0186); goes with the person erase",
  'public.signup_attributions': "a Convertlyft user's sign-up cookie and first touch (0186); goes with the person erase",
  'public.email_verifications': "a Convertlyft user's pending sign-up link: the sign-up browser's cookie and visit on our own site (0583, CVL-879); goes with the person erase",
  'public.admin_pending_actions': "session_id is an admin portal session (uuid, 0253), not a visitor's",
};

export interface ShopperTable {
  table: string;
  /** Its visitor-key columns, by name or by foreign key. */
  columns: string[];
  /** Every column, for the export. */
  allColumns: string[];
  detachedEvents: boolean;
}

/** Every table (partitions excluded) carrying a visitor key. Read from the catalogue at run time. */
export async function discoverShopperTables(db: PgDriver): Promise<ShopperTable[]> {
  const rows = await db.query<{ t: string; c: string; key: boolean }>(
    `select n.nspname || '.' || c.relname as t, a.attname as c,
            a.attname = any ($2::text[]) or exists (
              select 1 from pg_constraint k
               where k.contype = 'f' and k.conrelid = c.oid and a.attnum = any (k.conkey)
                 and k.confrelid::regclass::text = any ($3::text[])) as key
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
      where c.relkind in ('r', 'p') and not c.relispartition
        and n.nspname <> all ($1::text[]) and n.nspname not like 'pg\\_%'
      order by 1, a.attnum`,
    [UNPLANNED_SCHEMAS, SHOPPER_COLUMNS, SHOPPER_PARENTS],
  );
  const byTable = new Map<string, ShopperTable>();
  for (const r of rows) {
    let t = byTable.get(r.t);
    if (!t) byTable.set(r.t, t = { table: r.t, columns: [], allColumns: [], detachedEvents: DETACHED_EVENTS_PATTERN.test(r.t) });
    t.allColumns.push(r.c);
    if (r.key) t.columns.push(r.c);
  }
  return [...byTable.values()].filter((t) => t.columns.length > 0);
}

/** Visitor-level tables no plan entry, rule or exclusion decides. Sorted. */
export function uncoveredShopperTables(found: readonly ShopperTable[]): string[] {
  return found.filter((t) => {
    if (t.detachedEvents || SHOPPER_EXCLUDED[t.table]) return false;
    const steps = SHOPPER_PLAN.filter((e) => e.table === t.table);
    if (steps.some((e) => e.action === 'erase')) return false;
    // Scrubbed only: every key column needs its own scrub.
    return steps.length === 0 || !t.columns.every((c) => steps.some((e) => e.column === c));
  }).map((t) => t.table).sort();
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const quoteTable = (table: string) => table.split('.').map((p) => `"${p.replace(/"/g, '""')}"`).join('.');

/**
 * The visitor ids in this workspace whose external_id equals `externalId` or
 * whose identified_email equals `email` ignoring case, and every row linked to
 * them by merged_into in either direction. An empty match key matches nothing.
 */
export async function findShopperVisitors(db: PgDriver, workspaceId: string, by: { externalId?: string; email?: string }): Promise<string[]> {
  const externalId = by.externalId?.trim() || null;
  const email = by.email?.trim() || null;
  if (!externalId && !email) return [];
  const rows = await db.query<{ id: string }>(
    `with recursive person(id) as (
       select id from visitors
        where workspace_id = $1 and (external_id = $2 or lower(identified_email) = lower($3))
       union
       select v.id from person p
         join visitors m on m.id = p.id
         join visitors v on v.workspace_id = $1 and (v.merged_into = p.id or v.id = m.merged_into)
     )
     select id::text as id from person order by 1`,
    [workspaceId, externalId, email],
  );
  return rows.map((r) => r.id);
}

/** event (CVL-839 P1b): the shopper's raw event ids, read with their sessions, to tie a friction text to them. */
interface Keys { visitor: string[]; session: string[]; any: string[]; event: string[] }

/** The plan this database runs: SHOPPER_PLAN plus one erase per detached events_v2 partition. */
async function steps(db: PgDriver): Promise<ShopperStep[]> {
  const detached = (await discoverShopperTables(db)).filter((t) => t.detachedEvents && t.columns.includes('visitor_id'));
  return [
    ...detached.map((t): ShopperStep => ({ table: t.table, action: 'erase', column: 'visitor_id', key: 'visitor', why: 'events_v2 partition detached by pg_partman; not reached through the parent' })),
    ...SHOPPER_PLAN,
  ];
}

/** The visitors (checked to be this workspace's) and their session ids. */
async function keysFor(db: PgDriver, workspaceId: string, visitorIds: readonly string[], plan: readonly ShopperStep[]): Promise<Keys> {
  const ids = [...new Set(visitorIds.map((id) => id.toLowerCase()))];
  if (!UUID_RE.test(workspaceId) || ids.some((id) => !UUID_RE.test(id))) throw new Error('shopper: ids must be uuids');
  const mine = await db.query<{ n: number }>('select count(*)::int as n from visitors where workspace_id = $1 and id = any($2::uuid[])', [workspaceId, ids]);
  if (mine[0]!.n !== ids.length) throw new Error('shopper: a visitor id is not in workspace ' + workspaceId);
  // The events tables: events_v2 and any detached partition of it (steps() adds those). CVL-994: other visitor-keyed
  // tables (the workbench's day rows) carry no event or session ids.
  const events = plan.filter((e) => e.column === 'visitor_id' && (e.table === 'public.events_v2' || !SHOPPER_PLAN.includes(e))).map((e) => e.table);
  // One read of their sessions and, from the events tables, their event ids too (CVL-839 P1b: a friction text names its
  // event; a click with no visit has a null session and still counts).
  const rows = await db.query<{ s: string | null; e: string | null }>(
    [`select session_id as s, null::text as e from public.sessions where workspace_id = $1 and visitor_id = any($2::uuid[]) and session_id is not null`,
      ...events.map((t) => `select session_id as s, event_id::text as e from ${quoteTable(t)} where workspace_id = $1 and visitor_id = any($2::uuid[])`),
    ].join(' union '),
    [workspaceId, ids],
  );
  const session = [...new Set(rows.map((r) => r.s).filter((x): x is string => x !== null))].sort();
  const event = [...new Set(rows.map((r) => r.e).filter((x): x is string => x !== null))].sort();
  return { visitor: ids, session, any: [...ids, ...session], event };
}

const whereOf = (e: ShopperStep) => `workspace_id = $1 and ${e.column === 'id' ? 'id' : e.column} = any($2::${e.key === 'visitor' ? 'uuid' : 'text'}[])`;

/** Each replay's object_path for these sessions: a packed object's key (bucket `replays`, 0269), or a rec1 recording's folder (ends in `/`, CVL-384 S1). */
async function replayObjects(db: PgDriver, workspaceId: string, sessions: readonly string[]): Promise<string[]> {
  const rows = await db.query<{ p: string }>(
    'select object_path as p from replay_recordings where workspace_id = $1 and session_id = any($2::text[]) and object_path is not null order by 1',
    [workspaceId, sessions],
  );
  return rows.map((r) => r.p);
}

export interface ShopperExport {
  workspaceId: string;
  visitorIds: string[];
  /** Every row about the shopper, per table; a table with none is left out. Secrets omitted. */
  tables: Record<string, unknown[]>;
  /** Replay bytes in the private `replays` bucket, for the caller to fetch. */
  replayObjects: string[];
}

export async function exportShopper(db: PgDriver, workspaceId: string, visitorIds: readonly string[]): Promise<ShopperExport> {
  const plan = await steps(db);
  const keys = await keysFor(db, workspaceId, visitorIds, plan);
  const found = await discoverShopperTables(db);
  const cols = new Map(found.map((t) => [t.table, t.allColumns]));
  const tables: Record<string, unknown[]> = {};
  for (const e of plan) {
    if (e.action !== 'erase') continue; // admin_hourly holds only hashes among other visitors'
    // CVL-442 S3: an event row (events_v2, or a partition detached after 0449) is returned as it was stored
    // before the flag: its first_touch put back from the visitor, the flag column left out.
    const all = cols.get(e.table) ?? ['*'];
    const flagged = all.includes(FIRST_TOUCH_FLAG_COLUMN);
    const list = all.filter((c) => !EXPORT_OMIT.test(c) && c !== FIRST_TOUCH_FLAG_COLUMN)
      .map((c) => (c === '*' ? c : c === 'properties' && flagged ? `(${withFirstTouch('t')}) as "properties"` : `"${c}"`)).join(', ');
    const rows = await db.query<unknown>(`select ${list} from ${quoteTable(e.table)} t where ${whereOf(e)}`, [workspaceId, keys[e.key]]);
    if (rows.length > 0) tables[e.table] = rows;
  }
  return { workspaceId, visitorIds: keys.visitor, tables, replayObjects: await replayObjects(db, workspaceId, keys.session) };
}

export interface ShopperErase {
  /** Rows deleted (erase) or rows rewritten (scrub_hash), per table and column. */
  counts: Record<string, number>;
  /** Objects in the private `replays` bucket the caller must delete. */
  replayObjects: string[];
  /** CVL-839 P1b: ms each step took, keyed as `counts`. */
  stepMs: Record<string, number>;
  /** CVL-839 P1b: ms the day-row steps took, the sum of their stepMs (they scan the site's day rows, which grow). */
  dayStepsMs: number;
}

/**
 * CVL-462 row 14: the replay files an erase of these visitors would delete, read without erasing anything, so
 * the caller can write them down where a retry will find them BEFORE the rows that name them are gone.
 */
export async function shopperReplayObjects(db: PgDriver, workspaceId: string, visitorIds: readonly string[]): Promise<string[]> {
  const plan = await steps(db);
  const keys = await keysFor(db, workspaceId, visitorIds, plan);
  return replayObjects(db, workspaceId, keys.session);
}

/**
 * Deletes the shopper's rows in this workspace, in one transaction. Throws,
 * rolling back, if a visitor id is not this workspace's or a row is left.
 */
export async function eraseShopper(
  db: PgDriver, workspaceId: string, visitorIds: readonly string[], auditId?: string,
  /** CVL-839 P1b: the step clock (ms); tests inject one. */
  clock: () => number = () => performance.now(),
): Promise<ShopperErase> {
  return db.transaction(async (tx) => {
    // CVL-442: the watch sweep's per-site lock, before any event is deleted, so a store computed from this shopper's
    // events is either committed before this (and dropped below) or computed after (and never sees them).
    await tx.query(BASELINE_LOCK_SQL, [workspaceId]);
    const plan = await steps(tx);
    const keys = await keysFor(tx, workspaceId, visitorIds, plan);
    const objects = await replayObjects(tx, workspaceId, keys.session);
    const counts: Record<string, number> = {};
    const stepMs: Record<string, number> = {};
    for (const e of plan) {
      const t0 = clock();
      const name = e.action === 'erase' ? e.table : `${e.table}.${e.column}${e.grain === 'friction_sample' ? ':friction_sample' : ''}`;
      const params = [workspaceId, keys[e.key]];
      if (e.action === 'erase') {
        counts[name] = (await tx.query(`delete from ${quoteTable(e.table)} where ${whereOf(e)} returning 1`, params)).length;
      } else if (e.action === 'scrub_sample') {
        // CVL-388 R-S6-02: bounded by the hours their sessions (and those sessions' events) touched, a day either side
        // for the report zone, so a large site's rollup is read by (workspace_id, hour) and never whole; the events side
        // [removed when published: a note that named a real site or a private business detail]
        // CVL-839 P1b: a `whole` step (day rows) takes the site's rows of the grain unbounded.
        const c = `t."${e.column}"`;
        // u(v): its own column name, so a drop nested in a keep never reads the keep's x (jsonb_array_elements names it value).
        const drop = (arr: string) => `select v from jsonb_array_elements(coalesce(${arr}, '[]'::jsonb)) u(v) where v->>'s' = any($2::text[])`;
        const keep = (arr: string, cond: string) =>
          `coalesce((select jsonb_agg(x order by o) from jsonb_array_elements(coalesce(${arr}, '[]'::jsonb)) with ordinality y(x, o) where not coalesce(${cond}, false)), '[]'::jsonb)`;
        const friction = e.grain === 'friction_sample';
        const set = friction
          // samples: not the shopper's visit (a sample always names one); texts: not the event of a dropped sample (matched
          // within the row), nor one of the shopper's raw events ($3; the Orch, 18 Nov: a click with no visit).
          ? `${c} || jsonb_build_object('samples', ${keep(`${c}->'samples'`, `x->>'s' = any($2::text[])`)})
               || case when ${c} ? 'texts' then jsonb_build_object('texts', ${keep(`${c}->'texts'`,
                    `x->>'id' = any($3::text[]) or x->>'id' = any(array(select d->>'id' from (${drop(`${c}->'samples'`)}) z(d)))`)}) else '{}'::jsonb end`
          : `nullif(${keep(c, `x->>'s' = any($2::text[])`)}, '[]'::jsonb)`;
        const held = friction
          ? `(exists (${drop(`${c}->'samples'`)}) or exists (select 1 from jsonb_array_elements(coalesce(${c}->'texts', '[]'::jsonb)) u(v) where v->>'id' = any($3::text[])))`
          : `exists (${drop(c)})`;
        const bound = e.whole ? '' : `with b as (select min(lo) - interval '1 day' as lo, max(hi) + interval '1 day' as hi from (
               select started_at as lo, coalesce(last_at, started_at) as hi from sessions where workspace_id = $1 and session_id = any($2::text[])
               union all select min(occurred_at), max(occurred_at) from events_v2 where workspace_id = $1 and session_id = any($2::text[])) x)`;
        counts[name] = (await tx.query(
          `${bound} update ${quoteTable(e.table)} t set "${e.column}" = ${set}
             ${e.whole ? '' : 'from b'} where t.workspace_id = $1 and t.grain = '${e.grain ?? 'vital_page'}' and ${c} is not null
              ${e.whole ? '' : 'and t.hour between b.lo and b.hi'} and ${held} returning 1`,
          friction ? [workspaceId, keys.session, keys.event] : [workspaceId, keys.session],
        )).length;
      } else {
        // The 0257 sketch and the rollups' (rollup-core-sql.mjs sketchHash) hash visitor_id::text and session_id with
        // hashtextextended(…, 0).
        counts[name] = (await tx.query(
          `with h as (select array(select hashtextextended(x, 0) from unnest($2::text[]) x) as h)
           update ${quoteTable(e.table)} t set "${e.column}" = array(select x from unnest(t."${e.column}") x where x <> all(h.h))
             from h where t.workspace_id = $1 and t."${e.column}" && h.h returning 1`, params,
        )).length;
      }
      stepMs[name] = Math.round(clock() - t0);
    }
    // CVL-442 (0460): the watch sweep's stored fortnight was read from events this erase just deleted. Dropping the
    // site's rows makes its next tick recompute from what remains, so its trips are the uncached read's. Holds no id;
    // matched on the site alone (cvl_eraser: select (workspace_id), delete, from the workspace erase plan).
    // A database 0460 has not reached (or rolled back) has no store: a redact must never fail for its sake.
    const [table] = await tx.query<{ ok: boolean }>(`select to_regclass('public.watch_baselines') is not null as ok`);
    if (table?.ok) {
      counts['public.watch_baselines'] = (await tx.query('delete from watch_baselines where workspace_id = $1 returning 1', [workspaceId])).length;
    }
    for (const e of plan) {
      if (e.action !== 'erase') continue;
      const left = await tx.query<{ n: number }>(`select count(*)::int as n from ${quoteTable(e.table)} where ${whereOf(e)}`, [workspaceId, keys[e.key]]);
      if (left[0]!.n > 0) throw new Error(`shopper erase incomplete, rolled back: ${e.table}=${left[0]!.n}`);
    }
    // CVL-582 S17c (owner B2): their events in any month in the cold archive (any state) are erased there too, as
    // owed work in this transaction (erase-owed-sweep, events-read.ts eraseColdSubject); a site with no archived month
    // settles it at once. Ids only. `auditId` names the request it came from (shopify-compliance: the request's id).
    const ids = [...new Set([...keys.visitor, ...keys.session])];
    if (ids.length) {
      await tx.query(`insert into erase_owed (kind, subject, audit_id) values ('events_cold', $1::jsonb, coalesce($2::uuid, gen_random_uuid()))`,
        [JSON.stringify({ workspace_id: workspaceId, ids }), auditId ?? null]);
    }
    const dayStepsMs = Object.entries(stepMs).filter(([k]) => k.startsWith('public.rollup_local_day.')).reduce((t, [, ms]) => t + ms, 0);
    return { counts, replayObjects: objects, stepMs, dayStepsMs };
  });
}
