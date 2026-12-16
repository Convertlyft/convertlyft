import type { PgDriver } from './driver';

/**
 * CVL-96 S8b seam 2 — the competitor loop's store (migration 0048).
 *
 * TWO TABLES, TWO SUBJECTS. `seo_competitors` is WHO the owner tracks and the
 * vendor evidence they were offered when they chose; `seo_competitor_sightings`
 * is WHERE those domains were on the SERP the tenant already paid for.
 *
 * NOTHING HERE PROMOTES ANYTHING. `recordCompetitorSuggestions` can only ever
 * create a `suggested` row and refresh its evidence; the tier moves on one
 * call, `promoteCompetitor`, which exists to be driven by the owner. A loop
 * that promoted its own suggestions would be choosing a tenant's competitors
 * for them and then reporting on the choice as though they had made it.
 *
 * THERE IS NO CEILING AND NO LEDGER HERE, exactly as in `seo-rank.ts`: the
 * per-tenant ceiling is `workspaces.operator_daily_cost_cap_usd` and the ledger
 * is `operator_runs.cost_usd`, metered through `addRunCostWithinBudget`.
 */

export const COMPETITOR_TIERS = ['suggested', 'primary', 'secondary'] as const;
export type CompetitorTier = (typeof COMPETITOR_TIERS)[number];

/**
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * reports the same site twice and finds neither.
 */
export function normaliseCompetitorDomain(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, '').replace(/^www\./, '');
}

export interface CompetitorSuggestionInput {
  domain: string;
  /** Keywords this domain and the tenant both rank for. Counted, not modelled. */
  intersections: number | null;
  /** Their average position across those keywords. Indexed, weekly-refreshed. */
  avgPosition: number | null;
  /** MODELLED. Stored bare; renderable only through `etvClaim`. */
  etv: number | null;
  /**
   * The Labs database's own update date (`/dataforseo_labs/status`). NULL when
   * the vendor did not say — which is read back as "we cannot tell how old this
   * is", never as fresh. MEASURED 2026-08-16: `competitors_domain` items carry
   * no timestamp of their own, so this is the only date there is.
   */
  labsUpdatedAt: string | null;
}

export interface CompetitorRow extends Omit<CompetitorSuggestionInput, 'etv'> {
  tier: CompetitorTier;
  /**
   * MODELLED, AND NAMED SO A SURFACE CANNOT RENDER IT AS A MEASUREMENT BY
   * ACCIDENT. It is `etv` on the way IN — that is the vendor's field — and
   * `etvModelled` on the way out, because what comes out of this store is what
   * a page reaches for, and CVL uniquely holds the site's real pixel sessions
   * one column away. `etvClaim()` is still the only thing that may turn it into
   * words; the name is what makes reaching past it a deliberate act rather than
   * an autocomplete. S8a closed this same door on `ETV_LABEL` and the store
   * reopened it one layer down.
   */
  etvModelled: number | null;
  /** When we last READ those figures — a different fact from how old they are. */
  labsReadAt: string | null;
  promotedAt: string | null;
}

interface RawCompetitor {
  domain: string;
  tier: CompetitorTier;
  labs_intersections: number | null;
  labs_avg_position: number | null;
  labs_etv: number | null;
  labs_updated_at: string | null;
  labs_read_at: string | null;
  promoted_at: string | null;
}

// `::float8` on every numeric, because `numeric` arrives as a STRING and an
// average position compared or formatted as text is the shape of bug seam 1
// spent a migration closing.
const COMPETITOR_COLUMNS =
  `domain, tier, labs_intersections, labs_avg_position::float8 AS labs_avg_position, ` +
  `labs_etv::float8 AS labs_etv, labs_updated_at::text AS labs_updated_at, ` +
  `labs_read_at::text AS labs_read_at, promoted_at::text AS promoted_at`;

const shapeCompetitor = (row: RawCompetitor): CompetitorRow => ({
  domain: row.domain,
  tier: row.tier,
  intersections: row.labs_intersections,
  avgPosition: row.labs_avg_position,
  etvModelled: row.labs_etv,
  labsUpdatedAt: row.labs_updated_at,
  labsReadAt: row.labs_read_at,
  promotedAt: row.promoted_at,
});

/**
 * Store what Labs suggested, WITHOUT touching what the owner decided.
 *
 * `tier` is absent from the UPDATE clause on purpose. A refresh that reset a
 * promoted competitor to `suggested` would silently drop it out of the daily
 * report the owner asked for, and the owner would read the absence as the
 * competitor having gone quiet.
 *
 * Returns how many rows the statement actually touched — read back, not
 * counted from the input, because the caller's sentence names the number.
 */
export async function recordCompetitorSuggestions(
  db: PgDriver,
  workspaceId: string,
  suggestions: readonly CompetitorSuggestionInput[],
): Promise<number> {
  if (suggestions.length === 0) return 0;
  const byDomain = new Map<string, CompetitorSuggestionInput>();
  for (const suggestion of suggestions) {
    const domain = normaliseCompetitorDomain(suggestion.domain);
    if (domain) byDomain.set(domain, { ...suggestion, domain });
  }
  if (byDomain.size === 0) return 0;
  const rows = [...byDomain.values()];
  const written = await db.query<{ domain: string }>(
    `INSERT INTO seo_competitors
       (workspace_id, domain, labs_intersections, labs_avg_position, labs_etv,
        labs_updated_at, labs_read_at)
     SELECT $1, s.domain, s.intersections, s.avg_position::numeric, s.etv::numeric,
            s.updated_at::date, now()
       FROM unnest($2::text[], $3::int[], $4::text[], $5::text[], $6::text[])
         AS s(domain, intersections, avg_position, etv, updated_at)
     ON CONFLICT (workspace_id, domain) DO UPDATE SET
       labs_intersections = excluded.labs_intersections,
       labs_avg_position = excluded.labs_avg_position,
       labs_etv = excluded.labs_etv,
       labs_updated_at = excluded.labs_updated_at,
       labs_read_at = excluded.labs_read_at
     RETURNING domain`,
    [
      workspaceId,
      rows.map((r) => r.domain),
      rows.map((r) => r.intersections),
      // Numbers cross as text and are cast, so a NULL stays NULL rather than
      // becoming a zero the report would render as a measured figure.
      rows.map((r) => (r.avgPosition === null ? null : String(r.avgPosition))),
      rows.map((r) => (r.etv === null ? null : String(r.etv))),
      rows.map((r) => r.labsUpdatedAt),
    ],
  );
  return written.length;
}

/**
 * THE OWNER'S DECISION, and the only thing in this module that moves a tier.
 *
 * Returns false when no row moved — an unknown domain, which the caller must
 * report as such rather than creating a competitor nobody suggested and no
 * evidence stands behind.
 *
 * CVL-246 — NO PRODUCTION CALLER. It is reached only through the barrel, and
 * the surface that would drive it is the competitor-approval step of
 * **CVL-96** (SEO S8, In Review and `owner-gate`) — Lane B's subject on Lane
 * A's path. It is deliberately not wired here: a promotion is an owner
 * decision, and inventing a caller for it in a cleanup ticket would create the
 * one thing this module's header says it must never do — a competitor nobody
 * suggested. Not deleted for the same reason: CVL-96 needs exactly this
 * function, and it is not ours to remove from under an In Review ticket.
 *
 * (Do not confuse it with `apps/web/lib/dataforseo-competitors*.ts`. Those are
 * different files with similar names and they ARE wired — the grep for this is
 * easy to get wrong.)
 */
export async function promoteCompetitor(
  db: PgDriver,
  workspaceId: string,
  domain: string,
  tier: CompetitorTier,
): Promise<boolean> {
  const rows = await db.query<{ domain: string }>(
    `UPDATE seo_competitors
        SET tier = $3,
            promoted_at = CASE WHEN $3 = 'suggested' THEN NULL ELSE now() END
      WHERE workspace_id = $1 AND domain = $2
      RETURNING domain`,
    [workspaceId, normaliseCompetitorDomain(domain), tier],
  );
  return rows.length > 0;
}

export async function listCompetitors(
  db: PgDriver,
  workspaceId: string,
): Promise<CompetitorRow[]> {
  const rows = await db.query<RawCompetitor>(
    `SELECT ${COMPETITOR_COLUMNS} FROM seo_competitors
      WHERE workspace_id = $1
      ORDER BY labs_intersections DESC NULLS LAST, domain`,
    [workspaceId],
  );
  return rows.map(shapeCompetitor);
}

/**
 * The domains a SERP is scanned for during collection — the promoted ones and
 * nothing else.
 *
 * ponytail: the SERP carries every domain on the page and we keep only these.
 * Storing all of them would be up to `depth` rows per keyword per day (100
 * [removed when published: a note that named a real site or a private business detail]
 * question nobody has asked, and Labs already answers "who else is out there"
 * for $0.012. The upgrade path, if discovery from our own SERPs ever beats
 * buying it, is a rollup table of domain→appearances written from the same
 * loop, not this filter getting wider.
 */
export async function trackedCompetitorDomains(
  db: PgDriver,
  workspaceId: string,
): Promise<string[]> {
  const rows = await db.query<{ domain: string }>(
    `SELECT domain FROM seo_competitors
      WHERE workspace_id = $1 AND tier IN ('primary', 'secondary') ORDER BY domain`,
    [workspaceId],
  );
  return rows.map((row) => row.domain);
}

export interface CompetitorSightingInput {
  domain: string;
  /** 'ranked' with a position, or 'not_seen' within the depth we PAID for.
   *  'untracked' (SEO room rebuild S5a): a domain nobody chose, kept off the same page. */
  status: 'ranked' | 'not_seen' | 'untracked';
  position: number | null;
  url: string | null;
  /** Its map-pack position on the same page, when it had one. */
  localPosition?: number | null;
  /** CVL-382: the organic result's own title and snippet on that page. */
  title?: string | null;
  snippet?: string | null;
}

/**
 * Land what one already-paid-for SERP said about the tracked domains.
 *
 * Written from the same reply, in the same collection pass, as the tenant's own
 * position — after that reply has passed the locale check, the keyword check
 * and the parse-failure check, because a competitor position read off the wrong
 * market is exactly as wrong as the tenant's own would be.
 *
 * The upsert replaces, so a re-collection of the same task cannot leave two
 * conflicting positions for one domain on one keyword.
 */
export async function recordCompetitorSightings(
  db: PgDriver,
  workspaceId: string,
  opts: { tag: string; runDate: string; depth: number },
  sightings: readonly CompetitorSightingInput[],
): Promise<void> {
  if (sightings.length === 0) return;
  await db.query(
    `INSERT INTO seo_competitor_sightings
       (workspace_id, tag, domain, run_date, depth, status, position, url, local_position, title, snippet, observed_at)
     SELECT $1, $2, s.domain, $3::date, $4, s.status, s.position, s.url, s.local_position, s.title, s.snippet, now()
       FROM unnest($5::text[], $6::text[], $7::int[], $8::text[], $9::int[], $10::text[], $11::text[])
         AS s(domain, status, position, url, local_position, title, snippet)
     ON CONFLICT (workspace_id, tag, domain) DO UPDATE SET
       status = excluded.status,
       position = excluded.position,
       url = excluded.url,
       local_position = excluded.local_position,
       title = excluded.title,
       snippet = excluded.snippet,
       run_date = excluded.run_date,
       depth = excluded.depth,
       observed_at = now()`,
    [
      workspaceId,
      opts.tag,
      opts.runDate,
      opts.depth,
      sightings.map((s) => normaliseCompetitorDomain(s.domain)),
      sightings.map((s) => s.status),
      sightings.map((s) => s.position),
      sightings.map((s) => s.url),
      sightings.map((s) => s.localPosition ?? null),
      sightings.map((s) => s.title ?? null),
      sightings.map((s) => s.snippet ?? null),
    ],
  );
}

export interface CompetitorSightingRow {
  domain: string;
  tier: CompetitorTier;
  keyword: string;
  status: 'ranked' | 'not_seen';
  position: number | null;
  depth: number;
}

/**
 * WHAT THE DAY ACTUALLY HOLDS, read off the database — the report's only
 * source, for the reason `dataforseo-rank-report.ts` opens with: what a runner
 * remembers is not evidence.
 *
 * Joined to `seo_competitors` so a demoted domain drops out of the report
 * without its history being deleted, and to `seo_rank_intents` for the keyword,
 * which lives there because the `tag` is a hash and cannot be read back.
 *
 * DEPTH-SCOPED, like `readRankIntents`: manual §5(a) refuses to compare
 * observations taken at different depths, and "seen in the top 20" over rows
 * bought at two depths is that comparison written as one owner sentence.
 *
 * AND MARKET-SCOPED SINCE 0114, WHICH DEPTH ALONE DID NOT DELIVER. A site may
 * now be tracked in several markets, and the two rows production carries are
 * BOTH at depth 100 — so "same workspace, same day, same depth" stopped
 * identifying one SERP the moment a second country could exist. A rival at
 * [removed when published: a note that named a real site or a private business detail]
 * rows for one keyword and been read as two positions in one place.
 *
 * The market is taken from `seo_rank_intents`, which already carries
 * location_code, language_code and device on every row (migration 0060) — the
 * sighting is keyed on that intent's tag, so the join is the market. Nothing
 * needed to be added to `seo_competitor_sightings` itself.
 *
 * WHAT IS STILL NOT MARKET-SCOPED, said here because it is the next thing to
 * go wrong: `seo_competitors` is keyed `(workspace_id, domain)` and its Labs
 * evidence columns — `labs_avg_position`, `labs_etv`, `labs_updated_at` — carry
 * no market at all. Two suggestion scans in two countries would overwrite each
 * other's figures with no error raised, which is why the runner scans for one
 * market only (`primaryMarket`, apps/web/lib/rank-market-plan.ts).
 */
export async function readCompetitorSightings(
  db: PgDriver,
  workspaceId: string,
  runDate: string,
  depth: number,
  market: { locationCode: number; languageCode: string; device: string },
): Promise<CompetitorSightingRow[]> {
  return db.query<CompetitorSightingRow>(
    `SELECT s.domain, c.tier, i.keyword, s.status, s.position, s.depth
       FROM seo_competitor_sightings s
       JOIN seo_competitors c
         ON c.workspace_id = s.workspace_id AND c.domain = s.domain
       JOIN seo_rank_intents i
         ON i.workspace_id = s.workspace_id AND i.tag = s.tag
      WHERE s.workspace_id = $1 AND s.run_date = $2::date AND s.depth = $3
        AND i.location_code = $4 AND i.language_code = $5 AND i.device = $6
        AND c.tier IN ('primary', 'secondary') AND s.status <> 'untracked'
      ORDER BY c.tier, s.domain, i.keyword`,
    [workspaceId, runDate, depth, market.locationCode, market.languageCode, market.device],
  );
}
