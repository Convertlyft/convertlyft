import { createHash } from 'node:crypto';
import type { PgDriver } from './driver';
import type { ReplayObjectStore } from './replay-store';
import { coldDayPath, dayPathOf, encodeColdDay, readColdDay, type ColdDayMeta, type ColdRow } from './events-cold';
import { EVENTS_HOT_MONTHS } from './events-archive';

/**
 * CVL-582 S17b — THE MONTHLY EVENTS EXPORTER (the S17a contract, 2026-10-30). One month of events, per site per day, in
 * the cold format (events-cold.ts), with a manifest per site-month and a registry row (0521 events_archive_months).
 * Four separate steps; nothing is dropped in the step that writes:
 *   exportMonth   every site's days → `events/<site>/<YYYY-MM>/<DD>.jsonl.gz` + `manifest.json`; registry `exported`.
 *                 Idempotent: the same rows give the same bytes (ordered by received_at, event_id), so a re-run rewrites
 *                 the same objects. A site with no rows that month is a registry row with rows 0 and no manifest.
 *   verifyMonth   re-reads the bucket (size, sha256, every row) and re-counts Postgres per site-day; registry `verified`
 *                 only for a site where everything matches. A site with rows and no registry row is named.
 *   dropMonth     BY HAND ONLY (no cron calls it): refuses unless the caller confirms the month, the month is outside the
 *                 hot window, every site with rows is verified, and the newest verify is older than the PITR hold. Then
 *                 0269's cvl_events_partition_drop (which re-checks the hot window in the database); registry `dropped`.
 *   restoreMonth  re-creates the partition (cvl_events_partition_attach) and loads the archived rows back, checked
 *                 against the manifest; registry back to `verified`.
 * Owner defaults until told otherwise (S17b plan, 2026-10-30): the PITR hold is 14 days (Supabase's PITR is 7); the
 * hot window and the 200 GB trigger are 0269's. Erasing one subject from cold days rides S17c (owed work).
 */

/** Days a verified month waits before its partition may go: twice Supabase's 7-day PITR window. */
export const EVENTS_DROP_HOLD_DAYS = 14;
/** CVL-582 S17c (review #1836 r3, carried into #1825 by its review): `drop` is OFF until every events reader refuses an
 *  archived window in plain words. A missing row is off. */
export const EVENTS_MONTH_DROP_FLAG = 'events_month_drop';
const PAGE = 10_000;
/**
 * Review #1825 (HIGH): export, verify and drop read every site's month on production, so they run only in the night
 * window (LEARNINGS §5, 02:00-04:00 UTC) and every read carries its own SET LOCAL statement_timeout in a transaction.
 * export stops cleanly at 04:00; a re-run carries on with the sites not yet exported.
 */
const NIGHT_FROM_HOUR = 2;
const NIGHT_TO_HOUR = 4;
const READ_TIMEOUT = '60s';
/** The drop's own count of the partition table, per site: one scan of the month, by hand, at night. */
const PARTITION_COUNT_TIMEOUT = '600s';
/** How long the drop and an attach wait for their locks on events_v2 before they give up (and roll back). */
const LOCK_TIMEOUT = '5s';
const inNight = (at: Date) => at.getUTCHours() >= NIGHT_FROM_HOUR && at.getUTCHours() < NIGHT_TO_HOUR;
function refuseOutsideNight(step: string, at: Date): void {
  if (!inNight(at)) throw new Error(`refused: ${step} reads every site's month from production; it runs only between 0${NIGHT_FROM_HOUR}:00 and 0${NIGHT_TO_HOUR}:00 UTC`);
}
/** One read with its own statement timeout. SET LOCAL ends with the transaction, so nothing stays on a pooled session. */
async function timed<T>(db: PgDriver, sql: string, params: unknown[] = [], timeout = READ_TIMEOUT): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.exec(`set local statement_timeout = '${timeout}'`);
    return tx.query<T>(sql, params);
  });
}
/** Review #1825 (BLOCKING): partman DETACHES partitions older than 24 months (0015 retention_keep_table), and a
 *  detached month reads as empty through events_v2. Every step that reads or drops a month attaches it first, as
 *  0269's archiver did. */
const attach = (db: PgDriver, month: string) => db.transaction(async (tx) => {
  // Review #1825 r2: an attach that creates the partition takes ACCESS EXCLUSIVE on events_v2; every ingest insert
  // queues behind a request that waits. It waits at most LOCK_TIMEOUT, then fails and the operator re-runs.
  await tx.exec(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
  return tx.query('select public.cvl_events_partition_attach($1)', [partitionOf(month)]);
});
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** `generation`: how many shopper erases rewrote the month since export (S17c eraseColdSubject); 0 or absent: none. */
export interface MonthManifest { site: string; month: string; exported_at: string; rows: number; days: ColdDayMeta[]; generation?: number }
export const manifestPath = (site: string, month: string): string => `events/${site}/${month}/manifest.json`;
export const partitionOf = (month: string): string => `events_v2_p${month.replace('-', '')}01`;

function bounds(month: string): { lower: string; upper: string; days: string[] } {
  if (!MONTH_RE.test(month)) throw new Error(`not a month (YYYY-MM): ${month}`);
  const lo = new Date(`${month}-01T00:00:00Z`);
  const hi = new Date(Date.UTC(lo.getUTCFullYear(), lo.getUTCMonth() + 1, 1));
  const days: string[] = [];
  for (let d = lo.getTime(); d < hi.getTime(); d += 86_400_000) days.push(new Date(d).toISOString().slice(0, 10));
  return { lower: lo.toISOString(), upper: hi.toISOString(), days };
}
const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const nextDay = (day: string) => new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000).toISOString();

/** One site-day's rows in (received_at, event_id) order, keyset-paged; received_at as UTC text with microseconds. */
async function* dayRows(db: PgDriver, site: string, day: string): AsyncGenerator<ColdRow> {
  let after: { at: string; id: string } | null = null;
  for (;;) {
    const page: Array<{ j: ColdRow; k_at: string; k_id: string }> = await timed(db,
      `select to_jsonb(e) || jsonb_build_object('received_at', to_char(e.received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) as j,
              e.received_at::text as k_at, e.event_id::text as k_id
         from events_v2 e
        where e.workspace_id = $1 and e.received_at >= $2::timestamptz and e.received_at < $3::timestamptz
          -- Review #1825: the cursor bounds the index range too, so a page never re-reads the day before it.
          and e.received_at >= coalesce($4::timestamptz, $2::timestamptz)
          and ($4::timestamptz is null or (e.received_at, e.event_id::text) > ($4::timestamptz, $5::text))
        order by e.received_at, e.event_id::text
        limit ${PAGE}`,
      [site, `${day}T00:00:00Z`, nextDay(day), after?.at ?? null, after?.id ?? null]);
    for (const r of page) yield r.j;
    if (page.length < PAGE) return;
    after = { at: page[page.length - 1]!.k_at, id: page[page.length - 1]!.k_id };
  }
}

const sitesOf = async (db: PgDriver) => (await db.query<{ id: string }>('select id::text as id from workspaces order by id')).map((r) => r.id);
/** One site-day's rows in Postgres: a count on the (workspace, received_at) range, never a month-wide GROUP BY. */
const dayCount = async (db: PgDriver, site: string, day: string) => Number((await timed<{ n: string }>(db,
  `select count(*)::text as n from events_v2 where workspace_id = $1 and received_at >= $2::timestamptz and received_at < $3::timestamptz`,
  [site, `${day}T00:00:00Z`, nextDay(day)]))[0]?.n ?? 0);
type RegRow = { site: string; state: string; rows: string; manifest_path: string | null; manifest_sha256: string | null; verified_at: Date | string | null };
const registryOf = async (db: PgDriver, month: string) => new Map((await db.query<RegRow>(
  `select workspace_id::text as site, state, rows::text as rows, manifest_path, manifest_sha256, verified_at
     from events_archive_months where month = $1::date`, [`${month}-01`])).map((r) => [r.site, r]));
/** The clock a long step checks against 04:00: `now` plus the time the step has taken (`now` is the real time in production). */
const stepClock = (now: Date) => { const started = Date.now(); return () => new Date(now.getTime() + (Date.now() - started)); };

export interface ExportOptions {
  /** Export these sites again even though the registry has them exported or verified (a re-export after a failed verify). */
  again?: boolean;
  /** Only this site. */
  site?: string | null;
  /** Test seam: the clock checked against 04:00 between sites. */
  clock?: () => Date;
}

/**
 * Every site's month into the bucket, with its manifest and registry row. Writes; never drops. A site the registry has
 * exported or verified is skipped unless `again` (or named by `site`); a dropped one is never touched (the archive is
 * its only copy). Review #1825 (MEDIUM): a re-export removes the day objects (and the manifest) the site's previous
 * manifest named and this run did not write, so a row deleted from Postgres (an erased shopper's) does not survive in
 * the bucket. The previous manifest, not a listing, names them: a concurrent erase's own files are never touched.
 */
export async function exportMonth(db: PgDriver, store: ReplayObjectStore, month: string, now: Date = new Date(), opts: ExportOptions = {}): Promise<{ sites: number; rows: number; objects: number; skipped: number; stopped: boolean }> {
  const { days } = bounds(month);
  refuseOutsideNight('export', now);
  const clock = opts.clock ?? stepClock(now);
  await attach(db, month);
  let rows = 0;
  let objects = 0;
  let skipped = 0;
  let stopped = false;
  const sites = (await sitesOf(db)).filter((s) => !opts.site || s === opts.site);
  const reg = await registryOf(db, month);
  for (const site of sites) {
    if (!inNight(clock())) { stopped = true; break; }
    const prev = reg.get(site);
    if (prev?.state === 'dropped' || (prev && !opts.again && !opts.site)) { skipped += 1; continue; }
    // What the previous export wrote, read before anything is overwritten. Review #1825 r2: when a run wrote its new
    // manifest and failed before the registry moved, the bucket's copy no longer matches the registry's sha256; it is
    // read anyway, ONLY to name what to remove, and only paths under this site and month are taken from it.
    // Review of #1978: from the first object this run writes or removes, the month the registry calls verified is
    // gone; a run that fails part way must leave it unverified, so the drop refuses until a verify passes again.
    // Review of #1978 r2: and it is the gate. The state is read in the same statement, after any drop that committed
    // since the registry was read above: a month now dropped is skipped untouched (its archive is the only copy).
    const [gate] = await db.query<{ state: string }>(
      `update events_archive_months set state = case when state = 'verified' then 'exported' else state end,
              verified_at = case when state = 'verified' then null else verified_at end
        where workspace_id = $1 and month = $2::date returning state`, [site, `${month}-01`]);
    if (gate?.state === 'dropped') { skipped += 1; continue; }
    const before = prev?.manifest_path ? await previousManifest(store, prev.manifest_path) : null;
    const metas: ColdDayMeta[] = [];
    for (const day of days) {
      const cold = await encodeColdDay(dayRows(db, site, day), day);
      if (!cold) continue;
      const path = coldDayPath(site, day);
      await store.put(path, cold.body, 'application/gzip');
      const size = await store.size(path);
      if (size !== cold.meta.bytes) throw new Error(`${path} is ${size ?? 'missing'} bytes in the bucket, ${cold.meta.bytes} were written`);
      metas.push(cold.meta);
      objects += 1;
    }
    const siteRows = metas.reduce((n, m) => n + m.rows, 0);
    rows += siteRows;
    const path = siteRows > 0 ? manifestPath(site, month) : null;
    // Review #1825 r2: the stale objects go BEFORE the new manifest is written. A failed removal then leaves the old
    // manifest and the registry in step, and the re-run removes them again.
    if (before) {
      // The previous manifest's own object names (an erase writes a day under a name of its own, dayPathOf), so a day
      // this run wrote back under its plain name leaves no older copy behind either.
      const written = new Set(metas.map((m) => coldDayPath(site, m.day)));
      const under = `events/${site}/${month}/`;
      const stale = before.days.map((m) => dayPathOf(site, m)).filter((p) => !written.has(p) && p.startsWith(under));
      if (prev!.manifest_path !== path && prev!.manifest_path!.startsWith(under)) stale.push(prev!.manifest_path!); // none rewritten, or the erase's own name
      if (stale.length) await store.removeMany(stale);
    }
    let digest: string | null = null;
    if (path) {
      const manifest: MonthManifest = { site, month, exported_at: now.toISOString(), rows: siteRows, days: metas };
      const body = new TextEncoder().encode(JSON.stringify(manifest));
      digest = sha(body);
      await store.put(path, body, 'application/json');
    }
    await db.exec(
      `insert into events_archive_months (workspace_id, month, state, rows, manifest_path, manifest_sha256, exported_at)
       values ($1, $2::date, 'exported', $3, $4, $5, $6::timestamptz)
       on conflict (workspace_id, month) do update set state = 'exported', rows = excluded.rows, manifest_path = excluded.manifest_path,
         manifest_sha256 = excluded.manifest_sha256, exported_at = excluded.exported_at, verified_at = null, dropped_at = null
       where events_archive_months.state <> 'dropped'`,
      [site, `${month}-01`, siteRows, path, digest, now.toISOString()]);
  }
  return { sites: sites.length, rows, objects, skipped, stopped };
}

/** A month's manifest, checked against the sha256 the registry holds (S17c's reader reads it too). */
export async function readManifest(store: ReplayObjectStore, path: string, digest: string | null): Promise<MonthManifest> {
  const body = await store.get(path);
  if (!body) throw new Error(`${path} is not in the bucket`);
  if (digest && sha(body) !== digest) throw new Error(`${path} is not the manifest that was written (sha256)`);
  return JSON.parse(new TextDecoder().decode(body)) as MonthManifest;
}

/** Review #1825 r2: the manifest a re-export replaces, only to name what to remove. Read without the sha256 check (a run
 *  that wrote its new manifest and failed before the registry moved leaves the two apart); the caller takes only paths
 *  under the site's month from it. Missing: nothing to remove. */
async function previousManifest(store: ReplayObjectStore, path: string): Promise<MonthManifest | null> {
  const body = await store.get(path);
  return body ? JSON.parse(new TextDecoder().decode(body)) as MonthManifest : null;
}

/** Re-read the bucket and re-count Postgres; a site is `verified` only when every day matches. */
export async function verifyMonth(db: PgDriver, store: ReplayObjectStore, month: string, now: Date = new Date()): Promise<{ verified: number; failed: string[] }> {
  const { days } = bounds(month);
  refuseOutsideNight('verify', now);
  await attach(db, month);
  const failed: string[] = [];
  let verified = 0;
  const reg = await registryOf(db, month);
  // Postgres re-counted per site-day (review #1825: never one month-wide scan of every site in one statement).
  const counted = new Map<string, Map<string, number>>();
  for (const site of await sitesOf(db)) {
    if (reg.get(site)?.state === 'dropped') continue;
    const perDay = new Map<string, number>();
    for (const day of days) {
      const n = await dayCount(db, site, day);
      if (n) perDay.set(day, n);
    }
    counted.set(site, perDay);
  }
  const total = (site: string) => [...(counted.get(site)?.values() ?? [])].reduce((a, b) => a + b, 0);
  for (const site of counted.keys()) if (!reg.has(site) && total(site) > 0) failed.push(`${site}: ${total(site)} rows in Postgres and no registry row`);
  for (const r of reg.values()) {
    if (r.state === 'dropped') continue;
    try {
      const inDb = total(r.site);
      if (Number(r.rows) !== inDb) throw new Error(`registry says ${r.rows} rows, Postgres has ${inDb}`);
      if (r.manifest_path) {
        const m = await readManifest(store, r.manifest_path, r.manifest_sha256);
        for (const d of m.days) {
          const body = await store.get(dayPathOf(r.site, d));
          if (!body) throw new Error(`${d.day} is not in the bucket`);
          if (body.length !== d.bytes || sha(body) !== d.sha256) throw new Error(`${d.day} is not the object that was written`);
          const buf = Buffer.from(body);
          let n = 0;
          for await (const _ of readColdDay(async (o, l) => buf.subarray(o, o + l), d, {})) n += 1;
          const inDay = counted.get(r.site)?.get(d.day) ?? 0;
          if (n !== d.rows || inDay !== d.rows) throw new Error(`${d.day}: ${n} rows in the bucket, ${inDay} in Postgres, ${d.rows} in the manifest`);
        }
      }
      await db.exec(`update events_archive_months set state = 'verified', verified_at = $3::timestamptz where workspace_id = $1 and month = $2::date`,
        [r.site, `${month}-01`, now.toISOString()]);
      verified += 1;
    } catch (error) {
      failed.push(`${r.site}: ${String((error as Error)?.message ?? error).slice(0, 200)}`);
    }
  }
  return { verified, failed };
}

/**
 * Drop the month's partition. BY HAND ONLY, at night. Refuses (throws, nothing changed) unless `confirm` names the month,
 * the runtime flag is on, the month is outside the hot window, every site with rows is verified, the newest verify is
 * older than `holdDays`, and (review #1825, BLOCKING) the partition table itself, counted per site, holds exactly the
 * rows each site's verified registry row says: a row that landed after the verify, or a site with rows and no registry
 * row, refuses the drop. The registry says `dropped` only once the partition is gone.
 */
export async function dropMonth(db: PgDriver, month: string, opts: { confirm?: string | null; now?: Date; holdDays?: number } = {}): Promise<{ dropped: boolean }> {
  const { upper } = bounds(month);
  const now = opts.now ?? new Date();
  const holdDays = opts.holdDays ?? EVENTS_DROP_HOLD_DAYS;
  if (opts.confirm !== month) throw new Error(`refused: confirm the month (--confirm ${month})`);
  // CVL-582 S17c (review #1836 r3, Orchestrator): OFF until every reader of events refuses a window over an archived month
  // in plain words (the list is the S17c follow-up on CVL-582). Until then a month cannot leave Postgres, so no reader
  // can count one as zero. Read straight from runtime_flags (a by-hand step: no cached reader).
  const [gate] = await db.query<{ on: boolean }>(`select coalesce((select enabled from runtime_flags where name = '${EVENTS_MONTH_DROP_FLAG}'), false) as on`);
  if (gate?.on !== true) throw new Error(`refused: dropping a month is off (runtime flag ${EVENTS_MONTH_DROP_FLAG}) until every events reader refuses an archived window`);
  refuseOutsideNight('drop', now);
  const hot = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - EVENTS_HOT_MONTHS, now.getUTCDate()));
  if (new Date(upper) > hot) throw new Error(`refused: ${month} is inside the ${EVENTS_HOT_MONTHS}-month hot window`);
  await attach(db, month);
  const reg = await registryOf(db, month);
  const open = [...reg.values()].filter((r) => Number(r.rows) > 0 && r.state !== 'verified' && r.state !== 'dropped');
  if (open.length) throw new Error(`refused: ${open.length} site(s) not verified (${open.slice(0, 3).map((r) => r.site).join(', ')})`);
  // CVL-582 S17c (review #1836): a site rebuilding its rollups (or draining for one) would finish without this month once
  // it is gone, and its rollups are then the month's only figures. The drop waits until every such site is ready; after
  // it, rollup-writer.mjs keeps a site with a dropped month from any rebuild. Review r2: a site held for a moved rule
  // (ready, held_since) waits too: its night drain is next. One already held for an earlier dropped month does not
  // (it is never drained, and would otherwise block every later drop).
  const [busy] = await db.query<{ n: number }>(
    `select count(*)::int as n from rollup_state s join events_archive_months a on a.workspace_id = s.workspace_id
      where a.month = $1::date and a.rows > 0
        and (s.status = 'building' or (s.held_since is not null and not exists (
             select 1 from events_archive_months d where d.workspace_id = s.workspace_id and d.state = 'dropped')))`, [`${month}-01`]);
  if ((busy?.n ?? 0) > 0) throw new Error(`refused: ${busy!.n} site(s) with rows that month are rebuilding their rollups or held for one; drop once they are ready`);
  const newest = Math.max(0, ...[...reg.values()].filter((r) => r.verified_at).map((r) => new Date(r.verified_at!).getTime()));
  if (!reg.size || now.getTime() - newest < holdDays * 86_400_000) throw new Error(`refused: the newest verify is inside the ${holdDays}-day PITR hold`);
  // Review #1825 r2 (HIGH): the count, the drop and the registry update are ONE transaction. The partition is locked
  // first (SHARE: no row can land in it between the count and the drop), every lock waits at most LOCK_TIMEOUT (the
  // drop's ACCESS EXCLUSIVE on events_v2 would otherwise queue every ingest insert behind it), and a timeout rolls the
  // whole step back for a re-run. Nothing is marked dropped unless the partition went in the same transaction.
  const dropped = await db.transaction(async (tx) => {
    await tx.exec(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
    await tx.exec(`set local statement_timeout = '${PARTITION_COUNT_TIMEOUT}'`);
    await tx.exec(`lock table public."${partitionOf(month)}" in share mode`);
    // Review of #1978 r2: the registry as it stands now, its rows held until the commit: a re-export's demotion that
    // committed since the checks above is a clean refusal here, not a mark over a month being rewritten.
    const fresh = new Map((await tx.query<RegRow>(
      `select workspace_id::text as site, state, rows::text as rows, manifest_path, manifest_sha256, verified_at
         from events_archive_months where month = $1::date for update`, [`${month}-01`])).map((r) => [r.site, r]));
    reg.clear();
    for (const [k, v] of fresh) reg.set(k, v);
    // The partition table itself, attached or not: exactly what the drop takes with it.
    const held = await tx.query<{ site: string; n: string }>(
      `select workspace_id::text as site, count(*)::text as n from public."${partitionOf(month)}" group by 1`);
    for (const h of held) {
      const r = reg.get(h.site);
      if (!r) throw new Error(`refused: ${h.site} has ${h.n} rows in ${partitionOf(month)} and no registry row`);
      if (r.state !== 'verified' || Number(r.rows) !== Number(h.n)) {
        throw new Error(`refused: ${h.site} has ${h.n} rows in ${partitionOf(month)}; its registry row (${r.state}) says ${r.rows}`);
      }
    }
    // Every verified site with rows must be in it, an empty partition included: rows deleted since the verify would
    // otherwise leave the archive as "the only copy" of rows Postgres no longer has.
    for (const r of reg.values()) {
      if (r.state === 'verified' && Number(r.rows) > 0 && !held.some((h) => h.site === r.site)) {
        throw new Error(`refused: ${r.site}'s registry row says ${r.rows} rows; ${partitionOf(month)} holds none of them`);
      }
    }
    const [r] = await tx.query<{ dropped: boolean }>('select public.cvl_events_partition_drop($1, $2::interval) as dropped', [partitionOf(month), `${EVENTS_HOT_MONTHS} months`]);
    if (r?.dropped !== true) throw new Error(`refused: no partition ${partitionOf(month)} was dropped; nothing marked dropped`);
    await tx.exec(`update events_archive_months set state = 'dropped', dropped_at = $2::timestamptz where month = $1::date and rows > 0`, [`${month}-01`, now.toISOString()]);
    return true;
  });
  return { dropped };
}

/** Load an archived month back into its re-created partition (all sites, or one), checked against the manifests. */
export async function restoreMonth(db: PgDriver, store: ReplayObjectStore, month: string, opts: { site?: string | null } = {}): Promise<{ rows: number }> {
  const { lower, upper } = bounds(month);
  // CVL-582 S17c: a shopper erase still owed on the cold archive would come back with the month. Erase first.
  const site = opts.site ? opts.site.toLowerCase() : null;
  const [owed] = await db.query<{ n: number; at: string }>(
    `select count(*) filter (where done_at is null)::int as n, now()::text as at from erase_owed
      where kind = 'events_cold' and ($1::text is null or lower(subject->>'workspace_id') = $1)`, [site]);
  if ((owed?.n ?? 0) > 0) throw new Error(`refused: ${owed!.n} shopper erase(s) still owed on the cold archive; run erase-owed-sweep first`);
  // Review #1836 r2: the late delete reaches back to when each site's month left Postgres (dropped_at, still set after a
  // failed restore), not to this restore's start: a redact whose transaction began earlier and committed later, or one
  // that landed during a restore that failed and was run again, is still taken out.
  const since = new Map((await db.query<{ site: string; at: string }>(
    `select workspace_id::text as site, least(coalesce(dropped_at, verified_at, exported_at), now())::text as at from events_archive_months
      where month = $1::date and ($2::uuid is null or workspace_id = $2::uuid)`, [`${month}-01`, site])).map((r) => [r.site.toLowerCase(), r.at]));
  await attach(db, month); // its own transaction, with the lock timeout (review #1825 r2)
  const reg = await db.query<{ site: string; manifest_path: string; manifest_sha256: string | null }>(
    `select workspace_id::text as site, manifest_path, manifest_sha256 from events_archive_months
      where month = $1::date and manifest_path is not null and ($2::uuid is null or workspace_id = $2::uuid)`, [`${month}-01`, opts.site ?? null]);
  let rows = 0;
  for (const r of reg) {
    const m = await readManifest(store, r.manifest_path, r.manifest_sha256);
    let siteRows = 0;
    for (const d of m.days) {
      const body = await store.get(dayPathOf(r.site, d));
      if (!body) throw new Error(`${dayPathOf(r.site, d)} is not in the bucket`);
      const buf = Buffer.from(body);
      let batch: ColdRow[] = [];
      const flush = async () => {
        if (!batch.length) return;
        await db.exec(`insert into events_v2 select x.* from jsonb_array_elements($1::jsonb) r,
                         lateral jsonb_populate_record(null::events_v2, '{"first_touch_from_visitor": false}'::jsonb || r) x on conflict do nothing`,
          [JSON.stringify(batch)]);
        siteRows += batch.length;
        batch = [];
      };
      for await (const row of readColdDay(async (o, l) => buf.subarray(o, o + l), d, {})) {
        batch.push(row);
        if (batch.length >= PAGE) await flush();
      }
      await flush();
    }
    if (siteRows !== m.rows) throw new Error(`${r.site}: ${siteRows} rows restored, the manifest says ${m.rows}`);
    // Review #1836: a shopper erase queued while this month loaded deleted only the rows loaded by then; the days loaded
    // after it brought the rest back. Take them out again (the queued item erases the archive copy, in any state).
    const late = (await db.query<{ ids: string[] }>(
      `select array(select jsonb_array_elements_text(subject->'ids')) as ids from erase_owed
        where kind = 'events_cold' and lower(subject->>'workspace_id') = $1 and created_at >= $2::timestamptz`,
      [r.site.toLowerCase(), since.get(r.site.toLowerCase()) ?? owed?.at ?? new Date().toISOString()])).flatMap((x) => x.ids);
    if (late.length) {
      await db.exec(`delete from events_v2 where workspace_id = $1 and received_at >= $2::timestamptz and received_at < $3::timestamptz
                       and (visitor_id::text = any($4::text[]) or session_id = any($4::text[]))`, [r.site, lower, upper, late]);
    }
    await db.exec(`update events_archive_months set state = 'verified', dropped_at = null where workspace_id = $1 and month = $2::date`, [r.site, `${month}-01`]);
    rows += siteRows;
  }
  return { rows };
}
