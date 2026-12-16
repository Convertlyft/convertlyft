import 'server-only';
import { usd } from './dataforseo-rank-preflight';

/**
 * CVL-96 S8b seam 4 — THE OFF-SITE PROFILE: reading it, pricing it, and
 * deciding whether it may be compared with the last one.
 *
 * Everything in this file is pure, so the two decisions that matter — do we
 * buy, and what may we say — are testable without a vendor, a database or a
 * clock. Nothing here originates a number: every figure arrives as an
 * argument, sourced from the vendor's own live price map or its own reply.
 *
 * TWO THINGS WERE MEASURED AGAINST THE VENDOR ON 2026-08-18, and they decide
 * most of what follows.
 *
 * 1. `/backlinks/summary/live` `result[0]` carries {backlinks,
 *    backlinks_spam_score, broken_backlinks, broken_pages, crawled_pages,
 *    external_links_count, first_seen, info, internal_links_count, lost_date,
 *    rank, referring_domains, referring_domains_nofollow, referring_ips,
 *    referring_links_*, referring_main_domains, referring_main_domains_nofollow,
 *    referring_pages, referring_pages_nofollow, referring_subnets, target}
 *    — and **no `last_updated_time`, no crawl date, no index date at all**.
 *    Nor is there a free status endpoint for the backlinks index, the way
 *    `/dataforseo_labs/status` exists for Labs. So the age of a backlink claim
 *    is genuinely unknown, and the only date this seam may print is the day WE
 *    asked. Every sentence below says that is what the date is.
 *
 * 2. The price map's backlinks branch has **no `google` level**, like Labs and
 *    unlike the endpoint path: `price.backlinks.summary.live.priority_normal`
 *    = per_request `$0.024`, per_result `$0.000036`. That independently
 *    confirms the two backlinks rates the manual's own confidence note (§2)
 *    flags as "vendor documentation only and unverified by a live call".
 *
 * WHAT THIS FILE REFUSES TO READ. `rank` and `backlinks_spam_score` are the
 * vendor's own arithmetic — the manual classes both "modelled, not Google
 * signals" — and a modelled figure may only be rendered carrying "estimated"
 * and its model owner (manual §5(d)). This ticket asks for neither number, and
 * the cheapest way to keep a promise about a figure is not to hold it: both are
 * dropped here, before anything can persist or print them.
 */

export const BACKLINKS_SUMMARY_PATH = '/backlinks/summary/live';

/**
 * THE CADENCE, AND IT IS AN HONESTY RULE RATHER THAN A COST SAVING.
 *
 * The manual §2: SERP daily, **backlinks MONTHLY**, "a weekly backlink pull
 * returns unchanged data three weeks in four, and reporting 'no new referring
 * domains' as a *finding* is noise dressed as insight." The ticket says the
 * same thing in the same words. 28 days rather than "a month" because the
 * comparison below is arithmetic on two dates and a calendar month is not a
 * fixed quantity of them.
 *
 * It bounds TWO different things, and that is the point: whether we buy, and —
 * separately — whether two rows we already hold may be subtracted from each
 * other at all. A pull forced early by a re-attempt must still not produce a
 * change clause.
 */
export const BACKLINKS_CADENCE_DAYS = 28;

/** One target per request, so one result row per request. The quote is built
 *  from that rather than from a limit nobody sets. */
export const BACKLINK_ROWS_PER_PULL = 1;

// ── The price, from the vendor's own live map ──────────────────────────────

interface PriceEntry {
  cost_type: string;
  cost: number;
}

export interface BacklinksQuote {
  /** The most this call can cost: the per-request charge plus one result row. */
  usdMax: number;
  perRequestUsd: number;
  perResultUsd: number;
}

/**
 * WHY THE BACKLINK PULL SAYS ITS OWN WORDS.
 *
 * This seam first imported `competitorStopSentence` on the reasoning that the
 * refusal ladder is about a DataForSEO refusal rather than about competitors.
 * That is true of `competitorMeteringSentence` and `chargedAnywayClause`, which
 * take the call's own description as an argument — and **false** of
 * `competitorStopSentence`, which takes only a status and hardcodes competitor
 * wording. A blind critic caught the result (2026-08-18): a `40210` on the
 * backlink pull delivered *"we did not look up who else ranks for this site
 * today"* inside the same paragraph as a successful competitor scan's own
 * report, so the owner read a run that reported its competitors and then denied
 * looking for them — while the thing that actually failed, their backlink
 * profile, went unmentioned.
 *
 * Both halves run on the same weekly slot, so that collision is the normal case
 * rather than a corner.
 *
 * Copy is per-surface here, exactly as the two pre-flight sentences are: a
 * shared sentence for two different failures is how an owner gets sent looking
 * for the wrong missing thing.
 */
export function backlinkStopSentence(
  status: 'halted_tenant' | 'contract_drift' | 'metering_failure' | 'failed',
): string {
  switch (status) {
    case 'halted_tenant':
      return (
        'The search-data account would not accept our request, so we did not look at the links ' +
        'pointing to this site today. Treat today as missing rather than as a day nothing changed.'
      );
    case 'contract_drift':
      return (
        'The search-data provider’s interface no longer answers the way we depend on, so we did ' +
        'not look at the links pointing to this site today.'
      );
    case 'metering_failure':
      return (
        'The provider’s reply did not say what that call cost, so we stopped rather than record ' +
        'a spend we cannot read. We did not look at the links pointing to this site today, and ' +
        'today is missing rather than a day nothing changed.'
      );
    default:
      return (
        'We could not look at the links pointing to this site today, so today is missing rather ' +
        'than a day nothing changed.'
      );
  }
}

/**
 * The pull's price, read from the account's own live map — same discipline as
 * the SERP and Labs quotes: a table may be consulted for a prediction, and the
 * ledger is written only from the envelope the vendor returns.
 *
 * Null when the path is absent. That is contract drift to be paged, per the
 * manual's ladder, and never a reason to fall back to a pinned number quietly —
 * which matters more here than anywhere, because this is the one endpoint whose
 * published rate had never been checked against the live map until this seam
 * checked it.
 */
export function backlinksSummaryPrice(
  price: Record<string, unknown> | null,
): BacklinksQuote | null {
  const node = (
    price as {
      backlinks?: { summary?: { live?: { priority_normal?: PriceEntry[] } } };
    } | null
  )?.backlinks?.summary?.live?.priority_normal;
  if (!Array.isArray(node)) return null;
  const at = (type: string): number | null => {
    const entry = node.find((row) => row?.cost_type === type);
    return typeof entry?.cost === 'number' && Number.isFinite(entry.cost) ? entry.cost : null;
  };
  const perRequestUsd = at('per_request');
  const perResultUsd = at('per_result');
  if (perRequestUsd === null || perResultUsd === null) return null;
  // NO `basis` STRING. There was one — a composed, owner-facing price sentence
  // with no renderer anywhere, asserted only by its own test. Owner-facing copy
  // that reaches no owner is copy nobody proof-reads and that drifts out of
  // step with the surface it claims to describe; the depth panel's basis line
  // is composed where it is rendered, and this quote is consumed only by the
  // ceiling gate, which needs the number.
  return { usdMax: perRequestUsd + perResultUsd * BACKLINK_ROWS_PER_PULL, perRequestUsd, perResultUsd };
}

// ── Reading one reply ─────────────────────────────────────────────────────

export interface BacklinkCounts {
  target: string;
  /** Counted by the provider's crawler. Fail-closed: absent means no row. */
  referringDomains: number;
  backlinks: number;
  /** Nullable, and null is "the reply did not say" — never zero. */
  referringMainDomains: number | null;
  brokenBacklinks: number | null;
  referringPages: number | null;
  /** `YYYY-MM-DD`, or null when the vendor's timestamp did not parse. */
  firstSeen: string | null;
}

/** `www.` is the same site, not a different one — the owner's typed domain and
 *  the vendor's echo have to compare without a normalising join. */
const host = (value: string): string =>
  value.trim().toLowerCase().replace(/\.$/, '').replace(/^www\./, '');

const count = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : null;

/**
 * A vendor date, kept only if it is one. MEASURED: `first_seen` arrives as
 * `'2019-04-02 11:20:14 +00:00'`, which `Date.parse` handles — but an
 * unparseable string is not a date, and storing the raw text would put the
 * vendor's formatting in front of an owner the first time it changes.
 */
const day = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? null : new Date(parsed).toISOString().slice(0, 10);
};

/**
 * Read the reply, or refuse it.
 *
 * §5(b) APPLIES HERE EXACTLY AS IT DOES TO A SERP. Any valid target we did not
 * ask for answers a real question that is not ours, and nothing errors — so the
 * echo is asserted and a reply about another site is dropped rather than
 * stored. There is no locale on this endpoint, so the target IS the whole echo.
 *
 * FAIL CLOSED ON THE TWO HEADLINE COUNTS, and only on those. "Nobody links to
 * you" and "we do not know how many sites link to you" are different sentences
 * to an owner, and coercing a missing field to zero makes the second one
 * impossible to say. Every other count stays nullable and is simply not
 * narrated when absent.
 */
export function readBacklinkSummary(result: unknown, expectedTarget: string): BacklinkCounts | null {
  if (result === null || typeof result !== 'object') return null;
  const row = result as Record<string, unknown>;
  if (typeof row.target !== 'string' || host(row.target) !== host(expectedTarget)) return null;
  const referringDomains = count(row.referring_domains);
  const backlinks = count(row.backlinks);
  if (referringDomains === null || backlinks === null) return null;
  return {
    target: host(row.target),
    referringDomains,
    backlinks,
    referringMainDomains: count(row.referring_main_domains),
    brokenBacklinks: count(row.broken_backlinks),
    referringPages: count(row.referring_pages),
    firstSeen: day(row.first_seen),
  };
}

// ── The cadence ───────────────────────────────────────────────────────────

const gapDays = (from: string, to: string): number | null => {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.floor((b - a) / 86_400_000);
};

/** Is a paid pull due? Never having looked is due; anything inside the index's
 *  own refresh window is not. An unreadable stored date is treated as NOT due,
 *  because spending on a date we cannot parse is the wrong way to fail. */
export function backlinksDueOn(input: { lastTakenOn: string | null; runDate: string }): boolean {
  if (input.lastTakenOn === null) return true;
  const gap = gapDays(input.lastTakenOn, input.runDate);
  return gap !== null && gap >= BACKLINKS_CADENCE_DAYS;
}

export interface BacklinkDelta {
  referringDomains: number;
  backlinks: number;
  gapDays: number;
}

/**
 * THE CHANGE, OR NOTHING — and "nothing" is the answer far more often than a
 * caller expects.
 *
 * This returns null, meaning *no change may be stated at all*, when there is no
 * earlier row or when the two rows are closer together than the index's own
 * refresh. That second case is the manual's warning made executable: across a
 * fortnight the vendor's index has not moved, so a subtraction yielding zero is
 * a fact about our timing and not about the site, and printing it as "no new
 * referring domains" is the noise-as-insight the ticket names.
 *
 * NULL IS NOT "NO CHANGE". The caller must say nothing rather than say nothing
 * changed, and `backlinkSentence` is built so that it cannot do otherwise.
 */
export function backlinkDelta(
  current: { referringDomains: number; backlinks: number; takenOn: string },
  previous: { referringDomains: number; backlinks: number; takenOn: string } | null,
): BacklinkDelta | null {
  if (previous === null) return null;
  const gap = gapDays(previous.takenOn, current.takenOn);
  if (gap === null || gap < BACKLINKS_CADENCE_DAYS) return null;
  return {
    referringDomains: current.referringDomains - previous.referringDomains,
    backlinks: current.backlinks - previous.backlinks,
    gapDays: gap,
  };
}

// ── What the owner is told ────────────────────────────────────────────────

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/**
 * The profile in the owner's language.
 *
 * IT NAMES THE PROVIDER'S CRAWL AND NEVER GOOGLE. `data-sources.md` classes a
 * vendor crawl as `indexed`: it is one company's spider's view of the web, not
 * Google's index and not our pixel. An owner who reads "Google knows of 34
 * sites linking to you" has been told something nobody measured, and the
 * difference between the two is the entire product.
 *
 * IT PRINTS ONE DATE AND SAYS WHOSE IT IS. The reply carries no crawl date
 * (MEASURED, above), so the date here is the day we asked and the clause says
 * exactly that — never "as of", which would read as the crawl's own currency.
 *
 * IT IS SILENT ABOUT CHANGE UNLESS HANDED ONE. `delta === null` covers both
 * "nothing to compare with" and "compared too soon to see anything", and only
 * the first has a sentence — because the second's honest content is nothing at
 * all. `first` is what separates them, and it comes from the caller's own
 * SELECT rather than from the absence of a delta, which cannot tell them apart.
 */
export function backlinkSentence(input: {
  counts: Pick<
    BacklinkCounts,
    'referringDomains' | 'backlinks' | 'brokenBacklinks'
  >;
  delta: BacklinkDelta | null;
  /** The day we asked — the only date this claim may carry. */
  takenOn: string;
  /** True when this site has never been looked at before. */
  first: boolean;
}): string {
  const { referringDomains, backlinks, brokenBacklinks } = input.counts;
  const parts: string[] = [];

  if (referringDomains === 0) {
    parts.push(
      `We could find no other website linking to this site: the search-data provider's own ` +
        `crawl of the web knew of none when we asked on ${input.takenOn}.`,
    );
  } else {
    parts.push(
      `${backlinks} ${plural(backlinks, 'link', 'links')} to this site from ` +
        `${referringDomains} other ${plural(referringDomains, 'website', 'websites')}, as the ` +
        `search-data provider's own crawl of the web had it when we asked on ${input.takenOn}. ` +
        `That is one company's crawl, not Google's index — Google may know of more or fewer.`,
    );
  }

  if (brokenBacklinks !== null && brokenBacklinks > 0) {
    parts.push(
      `${brokenBacklinks} of ${plural(brokenBacklinks, 'them points', 'those point')} at a page ` +
        `on this site that no longer answers.`,
    );
  }

  if (input.delta !== null) {
    const moved = input.delta.referringDomains;
    // "the same number ... AS when we last looked", not "than" — the comparative
    // only governs the moved case, and one sentence cannot take both.
    const change =
      moved === 0
        ? `the same number of linking websites as`
        : `${Math.abs(moved)} ${moved > 0 ? 'more' : 'fewer'} linking ` +
          `${plural(Math.abs(moved), 'website', 'websites')} than`;
    parts.push(`That is ${change} when we last looked, ${input.delta.gapDays} days earlier.`);
  } else if (input.first) {
    parts.push(
      `This is the first time we have looked, so there is nothing to compare it with yet. ` +
        `We look again about every ${BACKLINKS_CADENCE_DAYS} days, because that is roughly how ` +
        `often the provider's own index moves.`,
    );
  }
  // AND OTHERWISE, NOTHING. A pull that happened too soon to see a change says
  // no third sentence at all. Saying "no new referring domains" here is exactly
  // the finding the manual and this ticket both refuse.

  return parts.join(' ');
}
