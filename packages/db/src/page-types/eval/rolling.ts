import type { PgDriver } from '../../driver';
import type { PageFacts, Platform } from '../page-facts';
import { pagePathKey } from '../path-key';
import type { PageType } from '../types';
import { siteTypeForEval } from '../site-type';
import type { EvalPage, Snapshot } from './eval';
import { hostHash, labelOf, redactContent, redactPath, siteIdentity } from './redact';
import { folderOf, pageLang, samplePages, siteKey, siteTypeOf, EVAL_WORKSPACE_CAP, type EvalLang, type SamplingRow, type SiteType } from './sample';

/**
 * THE ROLLING EVALUATION SET (Page types PT6; 0317 page_type_eval_pages).
 *
 * After a workspace's first typed crawl its pages join the global set, sampled exactly as the seed
 * was (sample.ts: capped, home first, every folder, seeded by the workspace id). A workspace that
 * already has rows — sampled by an earlier crawl, or SEEDED (importSeed) — is never sampled again,
 * so a re-crawl changes nothing and labels already given stay with their pages. The check and the
 * insert run under a per-workspace advisory lock, so two passes typing the same workspace at once
 * sample it once. Each row keeps PUBLIC PAGE CONTENT only, its text redacted (redact.ts).
 *
 * Returns the rows written (0 when the workspace was already in the set).
 */
export async function sampleIntoEval(db: PgDriver, ws: string, rows: readonly SamplingRow[]): Promise<number> {
  const sampled = samplePages(rows, { cap: EVAL_WORKSPACE_CAP, seed: ws });
  if (sampled.length === 0) return 0;
  // PT27: the site's stored type (Confirmed or Estimated) stratifies it; the sample's own reading only without one.
  const siteType: SiteType = (await siteTypeForEval(db, ws)) ?? siteTypeOf(sampled.map((s) => s.row)).siteType;
  const identity = siteIdentity(sampled[0]!.row.url, sampled.map((s) => s.row.title));
  return db.transaction(async (tx) => {
    await tx.query(`select pg_advisory_xact_lock(hashtext('page_type_eval_pages:' || $1))`, [ws]);
    const held = await tx.query('select 1 from page_type_eval_pages where workspace_id = $1 limit 1', [ws]);
    if (held.length > 0) return 0;
    let written = 0;
    for (const s of sampled) {
      const r = s.row;
      const content = redactContent({ title: r.title ?? null, h1: r.h1 ?? null, description: r.description ?? null, pageFacts: r.pageFacts ?? null }, identity);
      const snapshot = { title: content.title, h1: content.h1, description: content.description, linkCount: r.linkCount ?? null, pageFacts: content.pageFacts };
      const out = await tx.query(
        `insert into page_type_eval_pages (workspace_id, path_key, url, site_type, lang, sample_reason, snapshot)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb)
         on conflict (workspace_id, path_key) do nothing
         returning 1`,
        [ws, s.pathKey, r.url, siteType, pageLang(r), s.reason, JSON.stringify(snapshot)],
      );
      written += out.length;
    }
    return written;
  });
}

/**
 * THE SEED INTO THE TABLE (code review B1). The frozen snapshot's pages, with both labellers' labels,
 * the owner's, and the site types they settled, become rows of page_type_eval_pages, keyed by the
 * [removed when published: a note that named a real site or a private business detail]
 * matched to the workspace whose id hashes to it. Seeded workspaces are then never re-sampled, and a
 * later freeze keeps their gold labels. Re-running writes the same rows (the seed wins over a row the
 * job sampled first). Returns the rows written — or, with `dryRun`, the rows it would write, each
 * handed to `onPlan`, with nothing written.
 */
export async function importSeed(db: PgDriver, input: {
  snapshot: Snapshot;
  a: ReadonlyMap<string, PageType>;
  b: ReadonlyMap<string, PageType>;
  owner: ReadonlyMap<string, PageType>;
  urls: Readonly<Record<string, string>>;
  /** Write nothing: hand each row that WOULD be written to onPlan, and return how many. */
  dryRun?: boolean;
  onPlan?: (row: SeedPlanRow) => void;
}): Promise<number> {
  const workspaces = await db.query<{ id: string }>('select id::text as id from workspaces');
  const bySite = new Map(workspaces.map((w) => [siteKey(w.id), w.id]));
  const rows = input.snapshot.pages.map((p) => {
    const ws = bySite.get(p.site);
    const url = input.urls[p.id];
    if (!ws) throw new Error(`importSeed: no workspace hashes to ${p.site}`);
    if (!url) throw new Error(`importSeed: no URL for ${p.id} in the private map`);
    return { p, ws, url };
  });
  for (const { p, ws, url } of rows) {
    const labelA = input.a.get(p.id) ?? null;
    const labelB = input.b.get(p.id) ?? null;
    const labelOwner = input.owner.get(p.id) ?? null;
    input.onPlan?.({
      workspaceId: ws, pathKey: pagePathKey(url), siteType: p.siteType, lang: p.lang, labelA, labelB, labelOwner,
      settled: labelOwner !== null || (labelA !== null && labelA === labelB),
    });
  }
  if (input.dryRun) return rows.length;
  let written = 0;
  await db.transaction(async (tx) => {
    for (const { p, ws, url } of rows) {
      const a = input.a.get(p.id) ?? null;
      const b = input.b.get(p.id) ?? null;
      const owner = input.owner.get(p.id) ?? null;
      const snapshot = { title: p.title, h1: p.h1, description: p.description, linkCount: p.linkCount, pageFacts: p.pageFacts };
      const out = await tx.query(
        `insert into page_type_eval_pages (workspace_id, path_key, url, site_type, lang, sample_reason, snapshot, label_a, label_b, label_owner, settled_at)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, case when $10::text is not null or ($8::text is not null and $8::text = $9::text) then now() end)
         on conflict (workspace_id, path_key) do update
           set url = excluded.url, site_type = excluded.site_type, lang = excluded.lang, sample_reason = excluded.sample_reason,
               snapshot = excluded.snapshot, label_a = excluded.label_a, label_b = excluded.label_b, label_owner = excluded.label_owner,
               settled_at = coalesce(page_type_eval_pages.settled_at, excluded.settled_at)
         returning 1`,
        [ws, pagePathKey(url), url, p.siteType, p.lang, p.sampleReason ?? 'seed', JSON.stringify(snapshot), a, b, owner],
      );
      written += out.length;
    }
  });
  return written;
}

/** One row the seed import writes (or, in a dry run, would write). */
export interface SeedPlanRow {
  workspaceId: string;
  pathKey: string;
  siteType: SiteType;
  lang: EvalLang;
  labelA: PageType | null;
  labelB: PageType | null;
  labelOwner: PageType | null;
  /** Gold known: the owner's label, or A == B (settled_at is set). */
  settled: boolean;
}

/** The labelled set as the eval reads it, straight from page_type_eval_pages (recompute.ts, freeze.ts). */
export interface EvalSet {
  pages: EvalPage[];
  a: Map<string, PageType>;
  b: Map<string, PageType>;
  owner: Map<string, PageType>;
  /** The second reading the job recorded on the store row (page_types.asked_type), by page id. */
  answers: Map<string, PageType | null>;
  /** id → full URL: never written to a committed file. */
  urls: Map<string, string>;
  visitsWindow: string;
}

export const EVAL_VISIT_DAYS = 30;

/** Every row of the set with its labels, its store reading and its aggregate pageviews (last EVAL_VISIT_DAYS full days). */
export async function loadEvalSet(db: PgDriver): Promise<EvalSet> {
  const rows = await db.query<{
    workspace_id: string; path_key: string; url: string; site_type: SiteType; lang: EvalLang; sample_reason: string;
    snapshot: { title: string | null; h1: string | null; description: string | null; linkCount: number | null; pageFacts: PageFacts | null };
    label_a: PageType | null; label_b: PageType | null; label_owner: PageType | null; asked_type: PageType | null;
  }>(
    `select e.workspace_id::text as workspace_id, e.path_key, e.url, e.site_type, e.lang, e.sample_reason, e.snapshot,
            e.label_a, e.label_b, e.label_owner, t.asked_type
       from page_type_eval_pages e
       left join page_types t on t.workspace_id = e.workspace_id and t.path_key = e.path_key
      order by e.workspace_id, e.path_key`,
  );
  const [w] = await db.query<{ from: string; to: string }>(`select (current_date - $1::int)::text as "from", (current_date - 1)::text as "to"`, [EVAL_VISIT_DAYS]);
  const visits = new Map<string, number>();
  for (const v of await db.query<{ workspace_id: string; k1: string; m: string }>(
    // K4: the hourly rollup, its UTC hours over the same UTC dates current_date counts.
    `select workspace_id::text as workspace_id, k1, sum(m)::text as m from rollup_hour
      where grain = 'path' and hour >= (current_date - $1::int)::timestamp and hour < current_date::timestamp and k1 is not null
        and workspace_id in (select distinct workspace_id from page_type_eval_pages)
      group by 1, 2`, [EVAL_VISIT_DAYS],
  )) {
    const k = `${v.workspace_id}|${pagePathKey(v.k1)}`;
    visits.set(k, (visits.get(k) ?? 0) + Number(v.m));
  }
  const platforms = new Map<string, Map<Platform, number>>();
  for (const r of rows) {
    const p = r.snapshot.pageFacts?.platform;
    if (!p || p === 'other') continue;
    const m = platforms.get(r.workspace_id) ?? new Map<Platform, number>();
    m.set(p, (m.get(p) ?? 0) + 1);
    platforms.set(r.workspace_id, m);
  }
  const top = (ws: string) => [...(platforms.get(ws) ?? new Map<Platform, number>()).entries()].sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0]))[0]?.[0] ?? null;
  const set: EvalSet = { pages: [], a: new Map(), b: new Map(), owner: new Map(), answers: new Map(), urls: new Map(), visitsWindow: `${w!.from}..${w!.to} (${EVAL_VISIT_DAYS} days, pageviews, rollup_hour grain path)` };
  for (const r of rows) {
    const id = `${siteKey(r.workspace_id)}:${r.path_key}`;
    set.pages.push({
      id, site: siteKey(r.workspace_id), siteType: r.site_type, lang: r.lang, path: new URL(r.url).pathname, folder: folderOf(r.path_key),
      sampleReason: r.sample_reason, title: r.snapshot.title, h1: r.snapshot.h1, description: r.snapshot.description,
      linkCount: r.snapshot.linkCount, pageFacts: r.snapshot.pageFacts, visits30d: visits.get(`${r.workspace_id}|${r.path_key}`) ?? 0, sitePlatform: top(r.workspace_id),
    });
    if (r.label_a) set.a.set(id, r.label_a);
    if (r.label_b) set.b.set(id, r.label_b);
    if (r.label_owner) set.owner.set(id, r.label_owner);
    set.answers.set(id, r.asked_type);
    set.urls.set(id, r.url);
  }
  return set;
}

/**
 * A FROZEN SNAPSHOT from the rolling set (freeze.ts): every page with labels from both labellers or
 * the owner, its text redacted again (idempotent: rows are stored redacted), and the labels — the gold
 * ones of seeded workspaces included. `crawled` is null: the table never held the crawl's size.
 */
export function frozenFrom(set: EvalSet, meta: { frozenAt: string; pinnedSecondReading: string }): {
  snapshot: Snapshot; a: Map<string, PageType>; b: Map<string, PageType>; owner: Map<string, PageType>; urls: Map<string, string>;
} {
  const kept = set.pages.filter((p) => set.owner.has(p.id) || (set.a.has(p.id) && set.b.has(p.id)));
  const ids = new Set(kept.map((p) => p.id));
  const sites = [...new Set(kept.map((p) => p.site))].sort();
  const identities = new Map(sites.map((site) => {
    const ps = set.pages.filter((p) => p.site === site);
    return [site, siteIdentity(set.urls.get(ps[0]!.id)!, ps.map((p) => p.title))] as const;
  }));
  const pages = kept.map((p) => {
    const id = identities.get(p.site)!;
    return { ...redactContent(p, id), path: redactPath(p.path, id) };
  });
  const only = (m: Map<string, PageType>) => new Map([...m].filter(([id]) => ids.has(id)));
  const snapshot: Snapshot = {
    version: 1, frozenAt: meta.frozenAt, source: 'frozen from page_type_eval_pages (rolling set)',
    pinnedSecondReading: meta.pinnedSecondReading, cap: EVAL_WORKSPACE_CAP, visitsWindow: set.visitsWindow, skipped: {},
    sites: sites.map((site) => {
      const ps = pages.filter((p) => p.site === site);
      return {
        site, hostHash: hostHash(identities.get(site)!.host), labelHash: hostHash(labelOf(identities.get(site)!.host)), siteType: ps[0]!.siteType, siteTypeReason: 'as sampled (0317 site_type)',
        crawled: null, sampled: set.pages.filter((p) => p.site === site).length, kept: ps.length, sitePlatform: ps[0]!.sitePlatform,
      };
    }),
    pages,
  };
  return { snapshot, a: only(set.a), b: only(set.b), owner: only(set.owner), urls: new Map([...set.urls].filter(([id]) => ids.has(id))) };
}
