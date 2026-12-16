import {
  listCompetitors,
  readCompetitorSightings,
  type CompetitorRow,
  type CompetitorSightingRow,
  type CompetitorTier,
  type PgDriver,
} from '@convertlyft/db';
import { LABS_STALE_AFTER_DAYS, etvClaim, stampLabsClaim } from './dataforseo-rank';

/**
 * CVL-96 S8b seam 2 — WHAT MAY BE SAID ABOUT A COMPETITOR, and on which day.
 *
 * Split from the runner for the reason `dataforseo-rank-report.ts` gives: the
 * runner decides what to spend and this decides what may be said afterwards.
 * Everything below is READ FROM THE DATABASE — the sightings, the tiers, the
 * Labs figures and the date they carry. Nothing is carried in from a run.
 *
 * TWO RULES DO ALL THE WORK HERE.
 *
 * 1. THERE IS NO "NOT RANKING". We bought N results and looked at N, so a
 *    competitor we did not find is "not seen in the top N" and what lies past
 *    N is something we did not buy rather than something we observed. A
 *    keyword with no sighting row at all is a third thing again — we did not
 *    look — and it is never merged into the second.
 *
 * 2. A LABS FIGURE AND A SERP POSITION ARE NOT THE SAME AGE. The rank is hours
 *    old; the Labs database refreshes weekly and the row we hold may be older
 *    still. Rendering them side by side without saying which is which
 *    manufactures movement that never happened (manual §5(d)), so a Labs claim
 *    older than one refresh cycle — or carrying no date at all — is withheld
 *    and the withholding is stated.
 */

/**
 * The UTC weekday the rank batch fires on, 0 = Sunday: `rank-cron` is
 * `0 2 * * 1` in scripts/railway-fleet.mjs, and
 * `tests/rank-addons-batch-day.test.ts` holds the two equal.
 */
export const RANK_BATCH_WEEKDAY = 1;

/**
 * Secondary competitors are reported WEEKLY, and the weekly paid add-ons (the
 * competitor scan, the backlink profile, the link gap, AI visibility) ride the
 * same slot: THE RANK BATCH'S OWN DAY, for every site.
 *
 * IT WAS HASHED FROM THE WORKSPACE ID onto any day of the week, to spread
 * tenants across seven nightly batches. S20 made the batch weekly, Mondays
 * only, and a slot on any other day was then never due on a day the batch ran:
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * the batch day IS the weekly slot — once a week, never twice.
 *
 * `workspaceId` is no longer read; it stays so every caller still asks about
 * one site.
 *
 * THE SIGHTINGS ARE STORED EVERY DAY REGARDLESS, and that is deliberate. The
 * SERP was already bought for the tenant's own position, so reading a
 * secondary competitor off it costs nothing; skipping the write would throw
 * away history to honour a reporting cadence. What the tier decides is what the
 * owner is SHOWN, because a competitor reported every day is a primary one
 * whatever the column says.
 */
export function secondaryDueOn(_workspaceId: string, runDate: string): boolean {
  const day = new Date(`${runDate}T00:00:00Z`).getUTCDay();
  return Number.isNaN(day) ? false : day === RANK_BATCH_WEEKDAY;
}

export interface CompetitorLine {
  domain: string;
  tier: CompetitorTier;
  /** Keywords where we looked and found them inside the purchased depth. */
  seen: number;
  /** Keywords where we looked and did not find them inside that depth. */
  notSeen: number;
  /** Keywords we could not measure at all — no sighting row exists. */
  unmeasured: number;
  bestPosition: number | null;
  sentence: string;
}

/**
 * One competitor's line, composed from rows and from nothing else.
 *
 * `totalKeywords` is the day's keyword count from `seo_rank_intents`; the
 * difference between it and the rows present is `unmeasured`, which is how a
 * keyword we never collected is prevented from reading as an absence we
 * observed.
 */
export function competitorLine(input: {
  competitor: CompetitorRow;
  sightings: readonly CompetitorSightingRow[];
  totalKeywords: number;
  depth: number;
  nowIso: string;
}): CompetitorLine {
  const { competitor, sightings, totalKeywords, depth } = input;
  const ranked = sightings.filter((row) => row.status === 'ranked');
  const notSeen = sightings.filter((row) => row.status === 'not_seen').length;
  const unmeasured = Math.max(0, totalKeywords - sightings.length);
  const bestPosition = ranked.reduce<number | null>(
    (best, row) =>
      row.position === null ? best : best === null || row.position < best ? row.position : best,
    null,
  );

  const parts: string[] = [];
  if (ranked.length > 0 && bestPosition !== null) {
    parts.push(
      `${competitor.domain} is showing in the top ${depth} for ${ranked.length} of your ` +
        `${totalKeywords} ${totalKeywords === 1 ? 'keyword' : 'keywords'}, best position ` +
        `${bestPosition}.`,
    );
  }
  if (notSeen > 0) {
    parts.push(
      ranked.length > 0
        ? `Not seen in the top ${depth} for the other ${notSeen} — we did not look further.`
        : `${competitor.domain} was not seen in the top ${depth} for ${notSeen} of your ` +
            `${totalKeywords} ${totalKeywords === 1 ? 'keyword' : 'keywords'} — we did not look ` +
            `further.`,
    );
  }
  if (unmeasured > 0) {
    // WHO THIS IS ABOUT, when nothing else in the line has said. A competitor
    // with no sighting at all produced only this clause, so a report on three
    // rivals read as three identical sentences about "N keywords" with no
    // domain in any of them. The two clauses above name the domain because they
    // are the only place it appeared; this one has to when they are absent.
    parts.push(
      parts.length > 0
        ? `${unmeasured} ${unmeasured === 1 ? 'keyword' : 'keywords'} we could not measure ` +
            `today, so those are missing rather than unchanged.`
        : `We could not measure ${unmeasured} of your ${totalKeywords} ` +
            `${totalKeywords === 1 ? 'keyword' : 'keywords'} for ${competitor.domain} today, so ` +
            `those are missing rather than unchanged.`,
    );
  }
  if (parts.length === 0) {
    parts.push(`We have nothing measured for ${competitor.domain} today.`);
  }
  parts.push(labsClause(competitor, input.nowIso));
  return {
    domain: competitor.domain,
    tier: competitor.tier,
    seen: ranked.length,
    notSeen,
    unmeasured,
    bestPosition,
    sentence: parts.join(' '),
  };
}

/**
 * THE LABS HALF, AND THE ONE PLACE IT IS ALLOWED TO APPEAR.
 *
 * `stampLabsClaim` computes the age from the date the row carries and returns
 * `stale` for anything past one refresh cycle — including a NULL date, which
 * arrives as an unparseable timestamp and is therefore never `fresh`. That is
 * the whole guard: a stale or undated figure is not printed beside today's
 * positions, and the sentence says why rather than falling silent, because an
 * owner who sees a competitor's average position on Monday and not on Tuesday
 * will read the silence as a change.
 *
 * `etvClaim` is the only way an ETV reaches this file, and it returns the
 * value together with "estimated", the model owner and the age — so the label
 * cannot be dropped on the way to the sentence.
 */
function labsClause(competitor: CompetitorRow, nowIso: string): string {
  const stamp = competitor.labsUpdatedAt ?? '';
  // FRESHNESS IS A FACT ABOUT THE DATE, and only about the date. Deriving it
  // from `avgPosition === null` folded two different facts into one branch —
  // "the vendor never sent this figure" and "this figure is older than one
  // refresh cycle" — and the withholding sentence only knows how to say the
  // second. A row THIS run's scan wrote minutes ago, from a vendor item that
  // simply carried no average position, was withheld with "it was last updated
  // <today>, and the two would look like movement that nobody watched": the
  // date printed inside the clause refuted the claim the clause was making.
  // Stamping the date alone asks the question the sentence actually answers.
  const dated = stampLabsClaim<null>(null, stamp, nowIso);
  if (dated.freshness === 'stale') {
    const age =
      competitor.labsUpdatedAt === null
        ? 'we cannot tell how old it is'
        : `it was last updated ${competitor.labsUpdatedAt}`;
    return (
      `We are not putting the provider's wider figures for them next to today's positions: ` +
      `${age}, and the two would look like movement that nobody watched.`
    );
  }
  // Fresh. Each figure now speaks for itself, so a missing one cannot take a
  // present one down with it — the old early return dropped a fresh ETV with
  // no clause at all, which is the silence the rest of this file exists to
  // prevent.
  const parts: string[] = [];
  if (competitor.avgPosition === null) {
    parts.push(`The provider did not send an average position for them this time.`);
  } else {
    const claim = stampLabsClaim(competitor.avgPosition, stamp, nowIso, 'indexed');
    const shared =
      competitor.intersections === null
        ? 'the keywords you both rank for'
        : `the ${competitor.intersections} keywords you both rank for`;
    parts.push(`Across ${shared} they average position ${round(claim.value)} — ${claim.label}.`);
  }
  if (competitor.etvModelled !== null) {
    const etv = etvClaim(competitor.etvModelled, stamp, nowIso);
    parts.push(`Their whole site's ${etv.label}: ${round(etv.value)}.`);
  }
  return parts.join(' ');
}

const round = (value: number): string =>
  Math.abs(value) >= 10 ? String(Math.round(value)) : value.toFixed(1);

export interface CompetitorReport {
  lines: CompetitorLine[];
  /** Promoted, but weekly and not due today. Named, never silently dropped. */
  heldUntilWeekly: number;
  sentence: string;
}

/**
 * THE OWNER-FACING READ. Every figure below came out of a SELECT.
 *
 * `depth` scopes it for manual §5(a)'s reason: observations taken at different
 * depths may not be compared, and "showing in the top 20" over rows bought at
 * two depths is that comparison written as one sentence.
 *
 * `market` scopes it for the same reason one level out. A site can be tracked
 * [removed when published: a note that named a real site or a private business detail]
 * its position in New York are two observations of two different searches — so
 * this report is ABOUT ONE MARKET and says so through the market it was given,
 * rather than merging both into a single standing.
 */
export async function competitorReport(
  db: PgDriver,
  opts: {
    workspaceId: string;
    runDate: string;
    depth: number;
    /** Which market the report is about. Never merged across markets. */
    market: { locationCode: number; languageCode: string; device: string };
    /** The day's keyword count, from the rank intents the report already read. */
    totalKeywords: number;
    nowIso: string;
  },
): Promise<CompetitorReport> {
  const competitors = (await listCompetitors(db, opts.workspaceId)).filter(
    (row) => row.tier !== 'suggested',
  );
  const sightings = await readCompetitorSightings(
    db,
    opts.workspaceId,
    opts.runDate,
    opts.depth,
    opts.market,
  );
  const weeklyDue = secondaryDueOn(opts.workspaceId, opts.runDate);
  const due = competitors.filter((row) => row.tier === 'primary' || weeklyDue);
  const held = competitors.length - due.length;

  const byDomain = new Map<string, CompetitorSightingRow[]>();
  for (const row of sightings) {
    const list = byDomain.get(row.domain);
    if (list) list.push(row);
    else byDomain.set(row.domain, [row]);
  }

  const lines = due.map((competitor) =>
    competitorLine({
      competitor,
      sightings: byDomain.get(competitor.domain) ?? [],
      totalKeywords: opts.totalKeywords,
      depth: opts.depth,
      nowIso: opts.nowIso,
    }),
  );

  const parts = lines.map((line) => line.sentence);
  if (held > 0) {
    parts.push(
      `${held} other ${held === 1 ? 'competitor is' : 'competitors are'} on your weekly list ` +
        `and ${held === 1 ? 'is' : 'are'} not in today's report. We keep reading ` +
        `${held === 1 ? 'it' : 'them'} off the same searches, which cost nothing extra.`,
    );
  }
  return {
    lines,
    heldUntilWeekly: held,
    sentence:
      parts.length > 0
        ? parts.join(' ')
        : 'No competitors are being tracked for this site yet. Promote one and we read its ' +
          'position off the same searches we already run, at no extra cost.',
  };
}

/** Re-exported so a caller reading a Labs claim's age does not have to reach
 *  into the rank module for the cycle length it is measured against. */
export { LABS_STALE_AFTER_DAYS };
