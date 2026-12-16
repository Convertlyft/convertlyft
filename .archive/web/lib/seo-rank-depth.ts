import 'server-only';
import {
  REPRICE_TOLERANCE,
  SERP_PAGE_SIZE,
  SERP_PRICE_PINNED_AT,
  SERP_TASK_POST_USD_PER_PAGE_PINNED,
  checkSerpReprice,
  normaliseDepth,
  pagesForDepth,
  quoteSerpBatch,
} from './dataforseo-rank';
import { usd } from './dataforseo-rank-preflight';

/**
 * CVL-96 S8b seam 3 — THE TENANT-FACING DEPTH SETTING, AND THE QUOTE THAT
 * HAS TO SURVIVE THE BUTTON.
 *
 * Everything here is pure. It composes sentences and nothing else: no vendor
 * call, no database, no clock. The route (`app/api/seo/rank-depth`) does the
 * two reads and hands them in.
 *
 * A QUOTE IS A PROMISE ABOUT A CHARGE THAT HAS NOT HAPPENED YET, which makes
 * this the sharpest instance of the rule the whole module exists for: a
 * sentence about money must be composed from something the code READ, and
 * must still be true at the moment it is said. So there are two gates, not
 * one:
 *
 *  1. `depthBoard` prices every offered depth from ONE price read, so the
 *     figure the owner watches change as they move the control traces to a
 *     single instant and cannot silently mix two rates;
 *  2. `confirmDepthPrice` re-reads at confirm time and refuses to write when
 *     the price the owner was shown is no longer the price. The owner is
 *     re-quoted instead of quietly charged a number they never saw.
 *
 * Nothing here originates a rate. `SERP_TASK_POST_USD_PER_PAGE_PINNED` and
 * the ±2% ladder are seam 1's, the arithmetic is `quoteSerpBatch`, and the
 * live figure arrives as an argument from the account's free price map.
 */

/**
 * The depths on offer, every one a whole number of pages — the vendor sells
 * pages of 10, and a request for 35 is billed and returned as 40, so an
 * off-boundary choice would quote one number and bill another.
 *
 * ponytail: a fixed list rather than a free number field. Five choices span
 * the entire useful range (one page to ten) and every one of them is a
 * boundary by construction, which is a whole class of quote-vs-bill mismatch
 * that cannot happen. The upgrade path, the day someone genuinely wants 40,
 * is a number input snapped through `normaliseDepth` — the snapping already
 * exists, only the control would be new.
 */
export const DEPTH_CHOICES = [10, 20, 30, 50, 100] as const;
export type DepthChoice = (typeof DEPTH_CHOICES)[number];

/**
 * The window a monthly figure is quoted over, and it is a CALENDAR
 * ASSUMPTION rather than anything the vendor said — so the sentence says
 * "over 30 nights" and never "a month", which would be wrong in seven months
 * of twelve. The batch itself runs once a night (packages/db seo-rank.ts,
 * RANK_BATCH_HOUR).
 */
export const NIGHTS_QUOTED = 30;

/**
 * THE MEASURED FLOOR, and the only figure on this surface that did not come
 * from the price map.
 *
 * Source: CVL-96's own amendment of 2026-08-11 — ~$0.42/month/tenant of
 * DataForSEO spend at trial cadence, 19 tracked keywords, nightly Labs plus
 * live SERP pulls. Evidence class: MEASURED. It is one site, and it covers
 * more than the position checks this setting prices, so the sentence says
 * both rather than letting an owner read it as their own bill.
 *
 * IT USED TO END "Your own figure is the one above, from your own list." Two
 * things were wrong with that, and both render every time:
 *
 *   - the figure above is the depth the owner has SELECTED, which while a
 *     change is pending is not their settings and not their bill; after a
 *     refusal it is a price we have just declined to apply, so the panel
 *     would say "we have not changed anything" and then call the number it
 *     refused the owner's own;
 *   - $0.42 is all-in and the figure above is the position checks alone, so
 *     the clause invited an owner to read $0.342 as the whole of a bill that
 *     also carries the search-database lookups.
 *
 * So the line now points at nothing and states its own scope instead. The
 * price line already names the keyword count and the depth it priced.
 *
 * The ticket's $6 / $22 / $52 bands are PROJECTIONS and are deliberately not
 * on this surface at all: a projection printed beside a quote is read as a
 * quote, and there is no wording that reliably undoes that.
 */
export const MEASURED_TRIAL_USD_PER_MONTH = 0.42;
export const MEASURED_TRIAL_KEYWORDS = 19;

/**
 * WHEN IT WAS MEASURED, ON THE FACE OF IT — every other non-live figure on
 * this surface carries its date ("pinned 2026-08-13") and this one did not.
 *
 * A blind critic (2026-08-18, F4) also found the line claiming the measurement
 * was taken "at this cadence". It was not: the trial ran the search-database
 * lookups NIGHTLY, and the shipped product runs them WEEKLY
 * (`dataforseo-competitors-report.ts`, `secondaryDueOn`). Half of what the
 * $0.42 covers is therefore bought seven times less often here, so "at this
 * cadence" was false about the shipped product in the same breath as offering
 * the figure as a scale for it. The clause is gone, the difference is stated,
 * and the line now says out loud that it is not a quote.
 */
export const MEASURED_TRIAL_AT = '2026-08-11';

// "about", because the source says "~$0.42/mo/tenant" and the tilde is part
// of the figure. This is the one number on the surface that is MEASURED
// rather than quoted, so the precision it claims to an owner has to be the
// precision of the measurement — an approximation restated as an exact
// monthly bill is the same defect as a quote with no basis, in the other
// direction.
export const MEASURED_TRIAL_LINE =
  `For scale: the one site we have measured came to about ` +
  `${usd(MEASURED_TRIAL_USD_PER_MONTH)} a month for all of its search data — ` +
  `${MEASURED_TRIAL_KEYWORDS} keywords checked nightly, position checks and ` +
  `search-database lookups together, measured on ${MEASURED_TRIAL_AT} with the ` +
  `search database looked up nightly too. This product looks that up weekly, so ` +
  `that site's figure is not a quote for yours. The figures on this page cover ` +
  `the position checks alone.`;

/** Said when the workspace has no tracked-position row at all. Not an error:
 *  a site that tracks nothing is a real state and costs nothing. */
export const NOT_TRACKING_LINE =
  'We are not checking search positions for this site yet, so there is no depth to set.';

/**
 * What the free pre-flight came back with. The three cases are three
 * different sentences, and collapsing them is how a quote ends up claiming
 * to be measured when nobody measured anything:
 *   live        — the map answered and carried the SERP task_post line;
 *   missing     — the map answered and did NOT carry it (contract drift);
 *   unreachable — we never got a map at all.
 */
export type SerpPriceRead =
  | { kind: 'live'; usdPerPage: number }
  | { kind: 'missing' }
  | { kind: 'unreachable' };

export interface DepthOption {
  depth: number;
  pages: number;
  /** Null when nothing could be priced — never 0, which reads as free. */
  usdPerNight: number | null;
  usdPerNights: number | null;
  priceLine: string | null;
  /** What this depth can and cannot see. True with or without a price. */
  reachLine: string;
}

export interface DepthQuoteBoard {
  keywords: number;
  nights: number;
  currentDepth: number;
  /** The rate every priceLine below was built from. Null when unpriceable. */
  usdPerPage: number | null;
  /** True only when `usdPerPage` came from the vendor's map, not the pin. */
  live: boolean;
  basisLine: string | null;
  /** Present instead of a basis when we refused to quote at all. */
  blockedLine: string | null;
  options: DepthOption[];
}

const PRICE_LIST_DRIFT =
  "The search-data provider's price list no longer shows what a position check costs";

export const PRICE_LIST_DRIFT_LINE =
  `${PRICE_LIST_DRIFT}, so we cannot quote you a depth change today. ` +
  `Nothing here has changed.`;

/**
 * WHAT DEPTH ACTUALLY DECIDES — the ticket's central point, and the reason
 * this control exists at all rather than a constant in a config file.
 *
 * At the vendor's default of 10 a site sitting at 40 reports "not in the top
 * 10" every night forever, and an owner reading that has no way to know
 * whether they are at 11 or at 400. That is not a nuance to bury under the
 * price: it is the thing the setting is FOR, so it is said at every depth,
 * above the money.
 */
export function reachLine(depth: number): string {
  const base =
    `We buy the first ${depth} results for each keyword and stop there. Anything below ` +
    `${depth} reads as "not seen in the top ${depth}" every night — a page just outside it ` +
    `and a page far below it look identical to us, because we did not buy either.`;
  // One page is the vendor's own default, and the depth at which the product
  // stops working: almost every site a new owner brings us is below it.
  return pagesForDepth(depth) === 1
    ? `${base} At the top ${depth} you would also not see a page climbing towards it — every ` +
        `night below ${depth} reads the same.`
    : base;
}

function priceLine(keywords: number, depth: number, perNight: number, perNights: number): string {
  // A site with no keywords is priced at nothing, and "costs $0.00 a night"
  // is a true figure under a false impression — it is not a cheap plan, there
  // is simply nothing on it yet.
  if (keywords === 0) {
    return `No keywords are on file for this site yet, so there is nothing to price at the top ${depth}.`;
  }
  const noun = keywords === 1 ? 'keyword' : 'keywords';
  return (
    `Checking your ${keywords} ${noun} to the top ${depth} costs ${usd(perNight)} a night, ` +
    `and ${usd(perNights)} over ${NIGHTS_QUOTED} nights.`
  );
}

/**
 * Every offered depth priced from ONE read of the price map.
 *
 * One read, because the number an owner watches change as they move the
 * control has to come from a single instant: two rates behind one control
 * would let the same page show a cheaper depth quoted at yesterday's price
 * beside a dearer one quoted at today's, and the comparison — which is the
 * entire purpose of the surface — would be between two different worlds.
 */
export function depthBoard(input: {
  keywords: number;
  currentDepth: number;
  price: SerpPriceRead;
}): DepthQuoteBoard {
  const keywords = Number.isFinite(input.keywords) ? Math.max(0, Math.floor(input.keywords)) : 0;
  const priceable = input.price.kind !== 'missing';
  const usdPerPage = !priceable
    ? null
    : input.price.kind === 'live'
      ? input.price.usdPerPage
      : SERP_TASK_POST_USD_PER_PAGE_PINNED;

  /**
   * THE DEPTH THE SITE IS ACTUALLY ON, EVEN WHEN IT IS NOT ONE WE OFFER.
   *
   * `seo_rank_targets.depth` is a bare `integer not null` (migration 0044)
   * with no CHECK, and the batch runner snaps whatever it finds through
   * `normaliseDepth` — so 40 is a legal stored value that no offered choice
   * matches. The panel picks its row by matching the selection against this
   * list; with no match the browser fell back to the first <option> and told
   * the owner their site was checked to the top 10 while the row said 40,
   * with no price line, no reach line, and a provenance sentence underneath
   * for a figure that was not on the page.
   *
   * So the stored depth is offered as its own row, priced and explained from
   * the same read as the rest. It is snapped first, because a stored 35 is
   * bought and billed as 40 and quoting 35 would name a page we do not buy.
   */
  const current = normaliseDepth(input.currentDepth);
  const offered: number[] = (DEPTH_CHOICES as readonly number[]).includes(current)
    ? [...DEPTH_CHOICES]
    : [...DEPTH_CHOICES, current].sort((a, b) => a - b);

  const options = offered.map((depth) => {
    const reach = reachLine(depth);
    if (usdPerPage === null) {
      return {
        depth,
        pages: pagesForDepth(depth),
        usdPerNight: null,
        usdPerNights: null,
        priceLine: null,
        reachLine: reach,
      };
    }
    const quote = quoteSerpBatch({
      keywords,
      depth,
      runsPerMonth: NIGHTS_QUOTED,
      // Only a LIVE read may claim to be live; the pinned path passes nothing
      // so `quoteSerpBatch` composes its own "not re-checked today" basis.
      usdPerPage: input.price.kind === 'live' ? input.price.usdPerPage : null,
    });
    return {
      depth: quote.depth,
      pages: quote.pages,
      usdPerNight: quote.usdPerRun,
      usdPerNights: quote.usdPerMonth,
      priceLine: priceLine(keywords, quote.depth, quote.usdPerRun, quote.usdPerMonth),
      reachLine: reach,
    };
  });

  // The basis travels with the price and is composed from the same read.
  // `quoteSerpBatch` owns the wording of the rate itself (seam 1); what is
  // added here is why we are on a pinned one, which only this file knows.
  const sample = quoteSerpBatch({
    keywords,
    depth: SERP_PAGE_SIZE,
    runsPerMonth: NIGHTS_QUOTED,
    usdPerPage: input.price.kind === 'live' ? input.price.usdPerPage : null,
  });
  //
  // [removed when published: a note that named a real site or a private business detail]
  // says "there is nothing to price"; a provenance sentence under that is
  // provenance for a figure that was never composed, and the two sentences
  // contradict each other on the same screen.
  const basisLine =
    usdPerPage === null || keywords === 0
      ? null
      : input.price.kind === 'live'
        ? // ponytail: "today" is composed at this read and the panel fetches
          // once per mount, so a tab left open across midnight keeps saying it.
          // The MONEY consequence is already caught — `confirmDepthPrice`
          // re-reads and refuses past ±2%, so nobody is charged an old price —
          // and the upgrade path is a re-read when the tab regains focus.
          `Priced from ${sample.basis}.`
        : `We could not read the provider's price list just now, so this is priced from what ` +
          `we last confirmed — ${sample.basis}.`;

  return {
    keywords,
    nights: NIGHTS_QUOTED,
    currentDepth: current,
    usdPerPage,
    live: input.price.kind === 'live',
    basisLine,
    blockedLine: usdPerPage === null ? PRICE_LIST_DRIFT_LINE : null,
    options,
  };
}

export type DepthConfirmVerdict =
  | { action: 'write'; note: string | null }
  | { action: 'refuse'; sentence: string };

const LADDER_PCT = (REPRICE_TOLERANCE * 100).toFixed(0);

export function keywordCount(n: number): string {
  return `${n} ${n === 1 ? 'keyword' : 'keywords'}`;
}

export type EchoedQuote =
  | { ok: true; depth: DepthChoice; usdPerPage: number; live: boolean; keywords: number }
  | { ok: false; error: string };

/**
 * THE QUOTE THE OWNER SAW, ECHOED BACK AND CHECKED — ONCE, FOR BOTH WRITES.
 *
 * Two routes take a confirmation now: PATCH changes what the nightly charge
 * costs, and POST creates it. Both need the same four things off the wire and
 * both refuse on the same conditions, so this is one function rather than two
 * copies — money is not duplicated on this board, and a validator that drifts
 * between two callers is a promise kept on one of them.
 *
 * Every field is a 400 when absent rather than a default, because on all four
 * the default IS the bug:
 *   - a depth that was never on the board was never quoted;
 *   - without the rate there is nothing to compare today's price against;
 *   - without `live` the refusal cannot tell a measured quote from a pinned
 *     one — the pin and today's price are the same number today — so it
 *     narrated the gap between the 2026-08-13 pin and today as a movement it
 *     had watched;
 *   - without the count, checking the rate alone let a list that grew from 19
 *     to 200 turn a confirmed $0.684 into $7.20.
 */
export function readEchoedQuote(body: {
  depth?: unknown;
  quoted_usd_per_page?: unknown;
  quoted_live?: unknown;
  quoted_keywords?: unknown;
} | null): EchoedQuote {
  const depth = body?.depth;
  if (!DEPTH_CHOICES.includes(depth as DepthChoice)) {
    return { ok: false, error: `depth must be one of ${DEPTH_CHOICES.join(', ')}` };
  }
  const usdPerPage = body?.quoted_usd_per_page;
  if (typeof usdPerPage !== 'number' || !Number.isFinite(usdPerPage) || usdPerPage <= 0) {
    return { ok: false, error: 'quoted_usd_per_page must be the price this depth was quoted at' };
  }
  const live = body?.quoted_live;
  if (typeof live !== 'boolean') {
    return {
      ok: false,
      error: 'quoted_live must say whether the quoted price was read from the provider',
    };
  }
  // The one direction that is checkable: a quote we did not read from the
  // provider is the pin, by definition, so a claim of "pinned" at any other
  // rate is not a quote this surface ever composed.
  //
  // ponytail: the other direction is not checkable here — a browser claiming
  // `live` when the board was pinned would earn the stronger sentence, and
  // only its own owner reads it. The upgrade path, if this ever matters, is a
  // signed quote rather than an echoed one.
  if (!live && usdPerPage !== SERP_TASK_POST_USD_PER_PAGE_PINNED) {
    return { ok: false, error: 'a quote not read from the provider is the price we have on file' };
  }
  const keywords = body?.quoted_keywords;
  if (typeof keywords !== 'number' || !Number.isInteger(keywords) || keywords < 0) {
    return {
      ok: false,
      error: 'quoted_keywords must be the keyword count this depth was quoted for',
    };
  }
  return { ok: true, depth: depth as DepthChoice, usdPerPage, live, keywords };
}

/**
 * THE GATE BETWEEN THE QUOTE AND THE WRITE.
 *
 * The owner read a price, then went and made a cup of tea. The vendor
 * repriced by ~20% on 2026-07-01 and will again. So the price map is read
 * once more here, and the depth is written only if the number the owner was
 * SHOWN is still the number they would be charged.
 *
 * THE NUMBER THEY WERE SHOWN IS NOT THE RATE. It is the price line, which is
 * rate × keywords × pages, and only the rate used to be echoed and re-checked
 * — so a keyword list that grew from 19 to 200 between the render and the
 * button passed silently: quoted $0.684 over 30 nights, written and replied to
 * as $7.20, with the success sentence identical in both worlds. Both
 * multipliers the owner did not choose are now gates; the third, pages, is
 * fixed by the depth they are confirming.
 *
 * AND THE VERDICT KNOWS WHERE THE QUOTE CAME FROM. A board priced off the pin
 * says so on its face ("pinned 2026-08-13, not re-checked today"), and a
 * refusal that then reports the provider's price as having "changed while this
 * page was open" narrates a movement across an interval holding ONE
 * observation — the other end is a figure from 2026-08-13 that may have been
 * stale for weeks. `quotedLive` is the provenance the board already computed
 * and published; without it this function cannot tell a measured quote from a
 * pinned one, because the pin and today's live price are the same number
 * today.
 *
 * The ±2% ladder is seam 1's `REPRICE_TOLERANCE`, and the unreachable branch
 * is `checkSerpReprice` itself — that function's question ("is this rate
 * still the one we pinned?") is exactly the question to ask about a quoted
 * rate when today's price cannot be reached at all.
 */
export function confirmDepthPrice(input: {
  depth: number;
  /** The rate the board was built from, echoed back by the browser. */
  quotedUsdPerPage: number;
  /**
   * Whether that rate was READ from the provider, or taken from the pin
   * because the map could not be reached when the board was built. It decides
   * which of two different true sentences may be said about a price move.
   */
  quotedLive: boolean;
  /** The keyword count the quoted price line was multiplied by... */
  quotedKeywords: number;
  /** ...and the count on file now, read for this confirmation. */
  keywords: number;
  /** Read AGAIN, now, for this confirmation — never the quote's read. */
  price: SerpPriceRead;
}): DepthConfirmVerdict {
  if (input.keywords !== input.quotedKeywords) {
    // THE INVITATION IS ONLY EXTENDED WHEN THERE IS SOMETHING TO ACCEPT.
    //
    // This gate fires ahead of the price gate, so a request where the list
    // grew AND the price map lost its SERP line was refused with "The figures
    // here are for the list as it is now — confirm again if you still want the
    // top 20" beside a board carrying `options: [null, null, null, null, null]`
    // and a blocked line saying we cannot quote a depth change today. Two
    // clauses, one telling the owner to read figures the other says do not
    // exist. Found by a blind critic against the real route (2026-08-18, F5),
    // and it is the same one-answer-per-question defect this seam fixed a
    // level up in the run summary.
    //
    // `live` and nothing else: it is the only read under which the board is
    // built from the provider's list as it is right now, which is what "the
    // figures here" claims them to be.
    const invitation =
      input.price.kind === 'live'
        ? ` The figures here are for the list as it is now — confirm again if you still want ` +
          `the top ${input.depth}.`
        : '';
    return {
      action: 'refuse',
      sentence:
        `The keywords on this site changed while this page was open: you were quoted for ` +
        `${keywordCount(input.quotedKeywords)}, and the list now has ` +
        `${keywordCount(input.keywords)}. We have not changed anything.${invitation}`,
    };
  }

  if (input.price.kind === 'missing') {
    return { action: 'refuse', sentence: PRICE_LIST_DRIFT_LINE };
  }

  if (input.price.kind === 'unreachable') {
    const verdict = checkSerpReprice(input.quotedUsdPerPage);
    if (verdict.action === 'proceed') {
      // NO NOTE. The board this write is replied with is built from the same
      // unreachable read, so its basis line already says we could not read the
      // provider's list and is quoting the pin. A note here said the same fact
      // in different words ("could not reach" beside "could not read") three
      // rows apart, which reads as two separate incidents.
      return { action: 'write', note: null };
    }
    return {
      action: 'refuse',
      sentence:
        `We could not reach the provider's price list just now, and the price you were quoted ` +
        `is not the one we have on file from ${SERP_PRICE_PINNED_AT}. We have not changed ` +
        `anything.`,
    };
  }

  const now = input.price.usdPerPage;
  const drift = Math.abs(now - input.quotedUsdPerPage) / input.quotedUsdPerPage;
  const perPage = `per keyword per page of ${SERP_PAGE_SIZE} results`;
  if (drift > REPRICE_TOLERANCE) {
    return {
      action: 'refuse',
      // NO "above" AND NO "below". These sentences are composed here and
      // placed by a component that does not exist yet at this line; the
      // refusal was drafted as "check the figures below" and rendered ABOVE
      // the figures it was pointing at.
      sentence: input.quotedLive
        ? `The provider's price changed while this page was open: you were quoted ` +
          `${usd(input.quotedUsdPerPage)} ${perPage}, and it is ${usd(now)} now. We have not ` +
          `changed anything. The prices shown are today's — confirm again if you still want ` +
          `the top ${input.depth}.`
        : // ONE OBSERVATION, SO ONE CLAIM. We never read the provider when we
          // quoted; the figure the owner saw was the pin. Today's read is the
          // only measurement, so the limit is said with the finding: we cannot
          // date the move.
          `We could not read the provider's price list when we quoted you, so the ` +
          `${usd(input.quotedUsdPerPage)} ${perPage} you were shown was the price we have on ` +
          `file from ${SERP_PRICE_PINNED_AT}. We can read it today, and it is ${usd(now)} — we ` +
          `cannot say when it moved. We have not changed anything. The prices shown are ` +
          `today's — confirm again if you still want the top ${input.depth}.`,
    };
  }
  // INSIDE THE LADDER IS NOT THE SAME AS UNCHANGED. The sentence that follows
  // this write is composed from TODAY's rate, so an owner who was quoted
  // $0.0006 and is now shown $0.000609 gets told why the figure moved rather
  // than reading a different number with no explanation.
  if (now === input.quotedUsdPerPage) return { action: 'write', note: null };
  return {
    action: 'write',
    note: input.quotedLive
      ? `The provider's price moved from ${usd(input.quotedUsdPerPage)} to ${usd(now)} per ` +
        `keyword per page while this page was open — inside the ${LADDER_PCT}% we allow ` +
        `without asking again, so the figures here are today's.`
      : `You were quoted ${usd(input.quotedUsdPerPage)} per keyword per page from the price we ` +
        `have on file from ${SERP_PRICE_PINNED_AT}, because we could not read the provider's ` +
        `list at the time. It is ${usd(now)} today — inside the ${LADDER_PCT}% we allow ` +
        `without asking again, so the figures here are today's.`,
  };
}
