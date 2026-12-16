import type { PgDriver } from './driver';
import { matchesPathPatterns } from './stage-rules';

/**
 * CVL-103 S1 — THE DEAD-RULE FINDING.
 *
 * The ticket exists because `TEMPLATE_MAPPINGS` seeds fixed guesses at
 * template-pick time — Lead-gen gets `/services/`, `/pricing`, `/contact` — and
 * a customer whose site does not use those paths gets Awareness → (empty) →
 * Purchase plus an instruction to go and hand-write path rules. That is the
 * friction the epic removed everywhere else, reintroduced at the last step.
 *
 * THIS SLICE IS THE SMALLEST TRUE THING IN THAT PROBLEM, and it is deliberately
 * first: **zero is the only number that requires no judgement.** A pattern that
 * [removed when published: a note that named a real site or a private business detail]
 * clustering, no candidates, no model, nothing to argue about. It is the
 * [removed when published: a note that named a real site or a private business detail]
 * ITSELF: an empty Consideration step reads to an owner as a conversion
 * problem, not a config problem.
 *
 * IT PROPOSES NOTHING AND WRITES NOTHING. Naming a dead rule is a statement of
 * fact about the owner's own traffic. Naming a *replacement* needs the
 * clustering S2 builds, and a wrong mapping is worse than an empty funnel
 * because the customer will trust the numbers that come out of it.
 */

/**
 * The window every figure here is counted over.
 *
 * Two full weekly cycles. `TRAILING_DAYS = 7` (`digest.ts`) is right for a
 * delta detector and too short for a structural one — a B2B site's weekend is a
 * different site, and a rule that looks dead across one weekend is a rule
 * nobody visited on a Sunday.
 *
 * Every reader bounds `received_at` too, at the window start less five minutes
 * (the PR #331 rule: ingest clamps occurred_at to at most five minutes after
 * received_at, so no row in the window is dropped). events_v2 is partitioned by
 * received_at, so without it each reader scanned every month the table holds
 * (fix batch m3–4; packages/db/tests/autoconfig-received-bound.test.ts).
 */
export const AUTOCONFIG_WINDOW_DAYS = 14;

/**
 * Below this the workspace is too quiet to conclude anything, and the guard is
 * LOAD-BEARING rather than decorative: without it, "zero matches" on a
 * brand-new workspace means "no traffic yet", and we would accuse a perfectly
 * correct rule of being wrong on its first day.
 */
export const AUTOCONFIG_MIN_PAGEVIEWS = 500;

/**
 * Deliberately the same figure as `CONVERSION_MIN_ENTERING_SESSIONS = 50`
 * (`digest.ts`). The product must not hold two different opinions about what
 * "enough people" means.
 *
 * Not consulted by this slice — a pattern matching zero of 500 visits is wrong
 * however those visits are spread across sessions. It is exported here so S2's
 * clustering reads its floors from this module rather than growing a second
 * one.
 */
export const AUTOCONFIG_MIN_SESSIONS = 50;

/** A five-page site has no cluster structure to find, so S2 says nothing about
 *  one. Same note as above: exported here, used there. */
export const AUTOCONFIG_MIN_DISTINCT_PATHS = 8;

/** The stage rule types whose `patterns` are paths. `href_pattern` matches
 *  contact links and `secret_key` matches an authentication mode — neither is
 *  a path, and asking whether they matched a pageview is a category error. */
export const PATH_RULE_TYPES = ['path_pattern', 'session_lookback'] as const;

export interface ActiveStageRule {
  stageKey: string;
  /** What the owner calls this step, in their own funnel. */
  stageLabel: string;
  type: string;
  patterns: readonly string[];
}

/** One normalised path and how many non-internal VISITS read it in the window
 *  (CVL-759: `pageviews` keeps its name, and holds visits since then; see
 *  `pageviewPathCounts`). Counted rather than streamed: a site has hundreds of
 *  distinct paths and can have hundreds of thousands of visits. */
export interface PathPageviews {
  path: string;
  pageviews: number;
}

export interface DeadRuleFinding {
  stageKey: string;
  stageLabel: string;
  /** The patterns on the rule, exactly as stored — this is what the owner has
   *  to go and find in the editor, so it is quoted rather than paraphrased. */
  patterns: readonly string[];
  /** Always 0. It is on the finding so the sentence reads off the shape rather
   *  than off a constant, and so a caller cannot construct a "dead" finding
   *  that matched something. */
  matched: 0;
  /** The window's non-internal pageview total the zero is out of. */
  totalPageviews: number;
  sentence: string;
}

const plural = (n: number, one: string, many: string): string => (n === 1 ? one : many);

/** Thousands separators, because "0 of 4312" is a number an owner has to decode
 *  and "0 of 4,312" is one they can read. */
const count = (n: number): string => n.toLocaleString('en-US');

const quote = (patterns: readonly string[]): string =>
  patterns.map((pattern) => pattern.trim()).filter((pattern) => pattern.length > 0).join(', ');

/**
 * Which of this workspace's own stage rules matched nothing at all.
 *
 * PURE, AND OVER ROWS A CALLER HAS ALREADY READ — so the whole decision is
 * testable offline against a fixture, with no database and no clock, which is
 * this ticket's own last acceptance criterion for the deterministic path.
 *
 * THE MATCHER IS THE PRODUCT'S OWN, NOT A SECOND ONE. `matchesPathPatterns` is
 * what `resolveStage` runs on every ingested event, including `normalizePath`'s
 * case and trailing-slash handling and its refusal of a bare `/`. A second
 * implementation here would let this finding and the matcher disagree, and the
 * finding would print a number the rule cannot reproduce — which is the one
 * thing a surface built to expose a wrong rule may not do.
 *
 * A rule is reported dead ONLY when it matched ZERO. There is no "low" and no
 * threshold: one visit is evidence the pattern is live, and judging "3 matches
 * out of 4,000" needs the clustering S2 builds.
 */
export function deadRuleFindings(input: {
  rules: readonly ActiveStageRule[];
  paths: readonly PathPageviews[];
}): DeadRuleFinding[] {
  const totalPageviews = input.paths.reduce((sum, row) => sum + row.pageviews, 0);
  // THE FLOOR, FIRST AND WITHOUT EXCEPTION. Below it every rule looks dead and
  // none of them is.
  if (totalPageviews < AUTOCONFIG_MIN_PAGEVIEWS) return [];

  const findings: DeadRuleFinding[] = [];
  for (const rule of input.rules) {
    if (!(PATH_RULE_TYPES as readonly string[]).includes(rule.type)) continue;
    const patterns = rule.patterns.filter((pattern) => pattern.trim().length > 0);
    if (patterns.length === 0) continue;
    // `matchesPathPatterns` refuses a bare `/` itself, so a rule that is only
    // `/` matches nothing and is reported dead. That is the honest answer: it
    // stages every pageview at the matcher's mercy and the product already
    // treats it as unusable.
    const matched = input.paths.some(
      (row) => row.pageviews > 0 && matchesPathPatterns(row.path, [...patterns]),
    );
    if (matched) continue;
    findings.push({
      stageKey: rule.stageKey,
      stageLabel: rule.stageLabel,
      patterns,
      matched: 0,
      totalPageviews,
      // THE SENTENCE HAS TO NEGATE, and both earlier drafts of it did not:
      // [removed when published: a note that named a real site or a private business detail]
      // finding, and "none of those matched any" is a double negative that
      // reads the same way. This is the only sentence in the ticket an owner
      // acts on, so it says the zero outright in whichever number it is in.
      sentence:
        `Your ${rule.stageLabel} step counts pages matching ${quote(patterns)}. In the last ` +
        `${AUTOCONFIG_WINDOW_DAYS} days ` +
        `${plural(patterns.length, 'it matched none', 'none of them matched any')} ` +
        `of your ${count(totalPageviews)} visits, so nothing has been counted at that step.`,
    });
  }
  return findings;
}

/**
 * CVL-759: the window's non-internal visits, one row per visit and page path it read (session_paths, 0407, the raw
 * path ingest wrote), windowed by the visit's start. Every page read of the suggestions goes through this, never
 * [removed when published: a note that named a real site or a private business detail]
 *
 * BOUNDED BY THE WINDOW, NOT THE SITE'S HISTORY (Orchestrator, review of 6f7decef1; nothing purges either table). The
 * window's visits are a fenced subquery (`OFFSET 0`), so Postgres walks idx_sessions_ws_started over the window
 * [removed when published: a note that named a real site or a private business detail]
 * filter). session_paths has no time column, so its side is the site's own rows (index-only, its primary key), named
 * by `sp.workspace_id = $1` because the fence hides the visits' workspace from it.
 */
export const WINDOW_VISIT_PATHS = `(SELECT session_id, visitor_id FROM sessions
              WHERE workspace_id = $1
                AND is_internal = false
                AND started_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval
                AND started_at <= COALESCE($3::timestamptz, now())
             OFFSET 0) s
       JOIN session_paths sp ON sp.workspace_id = $1 AND sp.session_id = s.session_id`;

/**
 * The window's non-internal visits, per normalised path they read.
 *
 * VISITS, FROM session_paths (CVL-759). This read took every page view's path
 * [removed when published: a note that named a real site or a private business detail]
 * views and 355k buffers read from disk, over 150 s cold, so funnel-daily timed
 * out before it suggested anything. session_paths (0407) holds one row per
 * visit and path, written at ingest; joined to the window's visits it took
 * [removed when published: a note that named a real site or a private business detail]
 * once per normalised path however often it read it: PT14's "sessions, not
 * page views". The window is the visit's start, the unit counted.
 *
 * THE NORMALISATION IS THE MATCHER'S, TRANSCRIBED INTO SQL, and it is the same
 * expression `ruleMatches` already uses one module over
 * (`mappings.ts` — `regexp_replace(split_part(split_part(lower(path), '?', 1),
 * '#', 1), '/+$', '')`). It has to be: `normalizePath` lower-cases, strips the
 * query and hash, and collapses trailing slashes, and a GROUP BY that did any
 * of those differently would hand `deadRuleFindings` a path the matcher would
 * never see.
 *
 * GROUPED, NOT STREAMED. A site has hundreds of distinct paths and can have
 * hundreds of thousands of pageviews in a fortnight; the matcher only needs to
 * see each distinct path once, and the counts are what the owner is shown.
 *
 * `is_internal = false` is how every other store here excludes our own traffic
 * (`analytics.ts`, `digest.ts`), so a rule is never called dead on the strength
 * of visits we made ourselves.
 */
export async function pageviewPathCounts(
  db: PgDriver,
  workspaceId: string,
  opts?: { windowDays?: number; now?: string },
): Promise<PathPageviews[]> {
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  return db.query<PathPageviews>(
    `SELECT regexp_replace(split_part(split_part(lower(sp.path), '?', 1), '#', 1), '/+$', '')
              AS path,
            count(DISTINCT s.session_id)::int AS pageviews
       FROM ${WINDOW_VISIT_PATHS}
      GROUP BY 1`,
    [workspaceId, String(windowDays), opts?.now ?? null],
  );
}

// ── S2: path clustering, which is arithmetic and nothing else ──────────────

/**
 * Per-candidate floors. Below any of these a candidate is dropped, and none of
 * them is a judgement call — each is a count.
 */
/** The pattern must carry real traffic, not a tail: visits summed over its paths
 *  (CVL-759: was AUTOCONFIG_MIN_PATTERN_PAGEVIEWS, the same 100, counted in page views). */
export const AUTOCONFIG_MIN_PATTERN_VISITS = 100;
/** Half the workspace floor: one stage's evidence should be at least half the
 *  site's. Sessions rather than pageviews, because a candidate is a claim about
 *  what PEOPLE do and one visitor refreshing a page is not a section. */
export const AUTOCONFIG_MIN_PATTERN_SESSIONS = 25;
/** A prefix with two children is not a template, it is two pages. */
export const AUTOCONFIG_MIN_PATTERN_CHILDREN = 5;
/** A pattern matching most of the site is not a stage, it is the site. */
export const AUTOCONFIG_MAX_PATTERN_SHARE = 0.6;
/**
 * PT14 — THE MAIN SECTION IS NOT "THE SITE".
 *
 * [removed when published: a note that named a real site or a private business detail]
 * `/products` was 60.8% of a fortnight's page views, the 0.6 cap dropped it, and
 * a single product page took its place. For suggestions (`exemptMainSection`)
 * the busiest section with at least `AUTOCONFIG_MIN_PATTERN_CHILDREN` pages under
 * it is exempt from the cap — unless it is at or over this share, where it
 * really is the whole site (a locale prefix like `/en`) and a funnel through
 * it would measure nothing.
 */
export const AUTOCONFIG_MAIN_SECTION_MAX_SHARE = 0.9;
/** The cap on what may be handed downstream — S4's model input bound. */
export const AUTOCONFIG_MAX_CANDIDATES = 30;

export interface PathCandidateOptions {
  /** Default `AUTOCONFIG_MIN_PATTERN_VISITS`. Suggestions pass the session
   *  floor here instead: a pattern with N sessions has at least N path visits, so
   *  the real gate becomes the session count `survivingCandidates` applies. */
  minPatternPageviews?: number;
  /** See `AUTOCONFIG_MAIN_SECTION_MAX_SHARE`. Off by default. */
  exemptMainSection?: boolean;
}

export interface PathCandidate {
  /** A `path_pattern` string, ready for `validateStageRule`. */
  pattern: string;
  pageviews: number;
  /** Distinct concrete paths beneath it in the window. */
  children: number;
  /** Of all non-internal pageviews in the window, 0..1. */
  share: number;
}

export interface CandidatePeople {
  pattern: string;
  visitors: number;
  sessions: number;
}

export interface MeasuredCandidate extends PathCandidate {
  visitors: number;
  sessions: number;
}

/** `/a/b/c` -> ['a','b','c']. The empty path (what `/` normalises to) has no
 *  segments, which is why the root can never become a pattern. */
const segments = (path: string): string[] => path.split('/').filter((part) => part.length > 0);

/**
 * THE CANDIDATE PATTERNS THIS SITE'S OWN TRAFFIC SUGGESTS, from counting alone.
 *
 * The rule the design sets: anything decidable by counting is decided by
 * counting. `/products/<handle>` versus `/products` is the whole of the
 * variable-segment question and it is a distinct-value count — a position is
 * VARIABLE when many different values appear under one prefix, and a prefix
 * whose next segment is variable is a section rather than a page.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * page this entire ticket is named after. Requiring a variable child would have
 * missed the one case that motivated the work.
 *
 * `/` IS NEVER PROPOSABLE, AT ANY EVIDENCE LEVEL, and it falls out of the shape
 * rather than being special-cased at the end: `normalizePath('/')` is the empty
 * string, which has no segments, so it can never be a prefix of anything. That
 * matters because `matchesPathPatterns` refuses a bare `/` — a rule of "/"
 * stages nothing while looking like it stages everything — and on most sites
 * the root carries the largest single count on the page.
 *
 * NOTHING HERE LABELS A CANDIDATE WITH A STAGE. Counting cannot say what a path
 * MEANS: `/shop/item/…` and `/shop/category/…` have identical statistical
 * shape. Assignment is S3's job and the classifier that improves it is S4's.
 */
export function pathCandidates(
  paths: readonly PathPageviews[],
  opts: PathCandidateOptions = {},
): PathCandidate[] {
  const minPageviews = opts.minPatternPageviews ?? AUTOCONFIG_MIN_PATTERN_VISITS;
  const total = paths.reduce((sum, row) => sum + row.pageviews, 0);
  // A five-page site has no cluster structure to find. The seeds are as good as
  // anything we could derive from it, so we say nothing rather than something.
  if (paths.length < AUTOCONFIG_MIN_DISTINCT_PATHS || total <= 0) return [];

  /** prefix -> its own evidence, and the distinct values seen one segment on. */
  const byPrefix = new Map<
    string,
    { pageviews: number; children: Set<string>; next: Set<string> }
  >();
  const at = (prefix: string) => {
    let node = byPrefix.get(prefix);
    if (!node) {
      node = { pageviews: 0, children: new Set<string>(), next: new Set<string>() };
      byPrefix.set(prefix, node);
    }
    return node;
  };

  for (const row of paths) {
    const parts = segments(row.path);
    for (let depth = 1; depth <= parts.length; depth += 1) {
      const prefix = `/${parts.slice(0, depth).join('/')}`;
      const node = at(prefix);
      node.pageviews += row.pageviews;
      // The concrete page this row is, counted once under every prefix that
      // covers it — this is `children`, the "34 pages" on the card.
      if (row.path !== prefix) node.children.add(row.path);
      const nextSegment = parts[depth];
      if (nextSegment !== undefined) node.next.add(nextSegment);
    }
  }

  // The main section: the busiest section that is not the whole site. Ties go
  // to the shorter pattern, then the alphabet, so the answer is stable.
  let main: string | null = null;
  if (opts.exemptMainSection) {
    let best = -1;
    for (const [pattern, node] of byPrefix) {
      if (node.next.size < AUTOCONFIG_MIN_PATTERN_CHILDREN) continue;
      if (node.pageviews / total >= AUTOCONFIG_MAIN_SECTION_MAX_SHARE) continue;
      if (
        node.pageviews > best ||
        (node.pageviews === best &&
          main !== null &&
          (pattern.length < main.length || (pattern.length === main.length && pattern < main)))
      ) {
        best = node.pageviews;
        main = pattern;
      }
    }
  }

  const candidates: PathCandidate[] = [];
  for (const [pattern, node] of byPrefix) {
    const isSection = node.next.size >= AUTOCONFIG_MIN_PATTERN_CHILDREN;
    // A constant leaf: nothing was ever seen below it, and it is a real page.
    const isLeaf = node.next.size === 0 && node.children.size === 0;
    if (!isSection && !isLeaf) continue;
    if (node.pageviews < minPageviews) continue;
    const share = node.pageviews / total;
    if (share > AUTOCONFIG_MAX_PATTERN_SHARE && pattern !== main) continue;
    candidates.push({ pattern, pageviews: node.pageviews, children: node.children.size, share });
  }

  // SUBSUMPTION: keep the BROAD pattern and drop what it already covers.
  //
  // `matchesPathPatterns` is a segment-prefix match, so `/products` already
  // matches every `/products/winter/*`; offering both shows the owner two rows
  // that mean one thing, and accepting both writes a pattern that can never
  // fire.
  //
  // DECLARED DISAGREEMENT WITH `docs/design/AUTO-CONFIG.md` (Status:
  // design-only). Its D8 says "drop any candidate that is a segment-prefix of
  // another proposed candidate", which drops the BROAD one — `/products` would
  // be discarded in favour of `/products/winter` and every other product page
  // would stop being staged. Read against its own next sentence ("same
  // predicate as `matchesPathPatterns`, applied to the candidates themselves")
  // the intent is to remove the redundancy, and the redundant one is the one
  // already matched. Inverted deliberately, and said out loud rather than
  // quietly.
  const covered = (pattern: string): boolean =>
    candidates.some(
      (other) => other.pattern !== pattern && pattern.startsWith(`${other.pattern}/`),
    );
  return candidates
    .filter((candidate) => !covered(candidate.pattern))
    .sort((a, b) => b.pageviews - a.pageviews || a.pattern.localeCompare(b.pattern));
}

/**
 * The candidates that survive the floors only DISTINCT counts can apply, with
 * those counts carried through.
 *
 * WHY THIS IS A SECOND PASS AND NOT A FIELD ON THE FIRST. Distinct visitors and
 * sessions cannot be summed from per-path counts — one visitor spans many paths
 * and adding them up counts them once per page they read. A "312 people" that
 * is really "312 page-visits by 40 people" is an invented number on a card
 * whose whole purpose is to show the owner real ones, so the counts come from a
 * SELECT over the candidate itself (`candidatePeople`) and are passed in.
 *
 * A candidate with NO measured row is dropped. That is not zero and it is not a
 * pass: nobody counted it, so there is no evidence to put in front of an owner.
 */
export function survivingCandidates(
  candidates: readonly PathCandidate[],
  people: readonly CandidatePeople[],
): MeasuredCandidate[] {
  const byPattern = new Map(people.map((row) => [row.pattern, row]));
  const measured: MeasuredCandidate[] = [];
  for (const candidate of candidates) {
    const counts = byPattern.get(candidate.pattern);
    if (!counts) continue;
    if (counts.sessions < AUTOCONFIG_MIN_PATTERN_SESSIONS) continue;
    measured.push({ ...candidate, visitors: counts.visitors, sessions: counts.sessions });
  }
  // The cap bounds what goes downstream, and the busiest sections are the ones
  // an owner is most likely to recognise, so it truncates the tail rather than
  // sampling. `pathCandidates` has already sorted by pageviews.
  return measured.slice(0, AUTOCONFIG_MAX_CANDIDATES);
}

/**
 * Distinct people and sessions per candidate pattern, one SELECT for all of
 * them.
 *
 * THE PREDICATE IS THE MATCHER'S, IN SQL, and it is the same expression
 * `ruleMatches` uses one module over: `path = $n OR starts_with(path, $n ||
 * '/')`. A candidate whose evidence was gathered under a different predicate
 * from the one the rule will run under is evidence for a different rule — the
 * owner would accept a figure the funnel then fails to reproduce.
 *
 * IT IS A SEPARATE PASS BECAUSE DISTINCT COUNTS DO NOT ADD UP. One visitor
 * spans many paths, so summing per-path counts reports them once per page they
 * read: six product pages read by one person becomes "6 people". A card whose
 * whole purpose is to show real numbers cannot be built from that, so the
 * counts come from a SELECT over the candidate itself.
 */
export async function candidatePeople(
  db: PgDriver,
  workspaceId: string,
  patterns: readonly string[],
  opts?: { windowDays?: number; now?: string },
): Promise<CandidatePeople[]> {
  if (patterns.length === 0) return [];
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  const params: unknown[] = [workspaceId, String(windowDays), opts?.now ?? null];
  const branches = patterns.map((pattern) => {
    params.push(pattern);
    const i = params.length;
    return `SELECT $${i}::text AS pattern,
                   count(DISTINCT n.visitor_id)::int AS visitors,
                   count(DISTINCT n.session_id)::int AS sessions
              FROM norm n
             WHERE n.path = $${i} OR starts_with(n.path, $${i} || '/')`;
  });
  // [removed when published: a note that named a real site or a private business detail]
  // where the page-view read passed 150 s.
  return db.query<CandidatePeople>(
    `WITH norm AS (
       SELECT regexp_replace(split_part(split_part(lower(sp.path), '?', 1), '#', 1), '/+$', '')
                AS path,
              s.visitor_id, s.session_id
         FROM ${WINDOW_VISIT_PATHS}
     )
     ${branches.join(' UNION ALL ')}`,
    params,
  );
}

// ── S3: deterministic assignment ───────────────────────────────────────────

/**
 * The stage a candidate is proposed for. `ignore` exists so the classifier S4
 * adds has a closed set to answer in — the model returns labels for strings we
 * gave it, and any label outside this set is dropped, which is what makes it
 * structurally incapable of inventing a path.
 */
export const CANDIDATE_STAGES = ['interest', 'consideration', 'ignore'] as const;
export type CandidateStage = (typeof CANDIDATE_STAGES)[number];

export interface CandidateLift {
  pattern: string;
  /** Sessions in the window containing at least one matching pageview. */
  sessions: number;
  /** ...of which also contain an Intent-stage event. */
  intentSessions: number;
}

export interface AssignedCandidate extends MeasuredCandidate {
  stage: CandidateStage;
  /**
   * Share of this pattern's sessions that also reached Intent, 0..1, or null
   * when nobody measured it. NULL IS NOT ZERO: "no sessions reached intent" and
   * "we did not count" are different facts, and only one of them is evidence.
   */
  intentRate: number | null;
}

/** Depth in path segments. `/products` is 1, `/products/winter` is 2. */
const depthOf = (pattern: string): number =>
  pattern.split('/').filter((part) => part.length > 0).length;

/**
 * WHICH STAGE EACH CANDIDATE IS PROPOSED FOR, WITHOUT A MODEL.
 *
 * The design's fallback, and it is the shipped mechanism rather than a
 * stand-in: **the broadest sections go to Interest, and the narrowest candidate
 * with the strongest pull towards Intent goes to Consideration.**
 *
 *   - INTEREST takes every SECTION at the shallowest depth any section reaches.
 *     A section is a prefix with a variable child — a template — and the
 *     shallowest ones are the site's own top-level divisions. On an ecommerce
 *     shape that is `/products` AND `/collections`, which is why this returns a
 *     set rather than a single winner.
 *   - CONSIDERATION takes the ONE remaining candidate whose sessions most often
 *     go on to reach Intent. That is the deciding evidence because Consideration
 * [removed when published: a note that named a real site or a private business detail]
 *     is a constant leaf that would lose every popularity contest on that site
 *     and wins this one.
 *   - Everything else is `ignore`. It is a real answer, not a leftover bin: a
 *     candidate we cannot place is a candidate we do not propose.
 *
 * WHERE IT IS KNOWN TO INVERT, stated rather than discovered: a single-product
 * SaaS whose `/pricing` outdraws everything gets `/pricing` at Interest and
 * something quieter at Consideration. That inversion is exactly the value S4's
 * classifier adds, and it is why S4 is a slice rather than the mechanism.
 *
 * A CANDIDATE WITH NO MEASURED LIFT IS NEVER PROMOTED TO CONSIDERATION. Its
 * `intentRate` is null and null does not compare — treating "not counted" as
 * zero would rank an unmeasured page against measured ones and sometimes win.
 */
export function assignCandidates(
  candidates: readonly MeasuredCandidate[],
  lift: readonly CandidateLift[],
): AssignedCandidate[] {
  const byPattern = new Map(lift.map((row) => [row.pattern, row]));
  const rate = (pattern: string): number | null => {
    const row = byPattern.get(pattern);
    if (!row || row.sessions <= 0) return null;
    return row.intentSessions / row.sessions;
  };

  // A SECTION IS A CANDIDATE WITH PAGES UNDER IT. `children` is the count of
  // distinct concrete paths beneath the pattern, so a constant leaf has zero
  // and a template has many — the same distinction `pathCandidates` made, read
  // back off the evidence rather than recomputed from the string.
  const sections = candidates.filter((candidate) => candidate.children > 0);
  const shallowest = sections.length
    ? Math.min(...sections.map((candidate) => depthOf(candidate.pattern)))
    : null;
  const interest = new Set(
    sections
      .filter((candidate) => depthOf(candidate.pattern) === shallowest)
      .map((candidate) => candidate.pattern),
  );

  // The narrowest candidate with the highest measured lift. "Narrowest" breaks
  // ties and nothing more: it is the tie-break the design names, and on a tie
  // the more specific pattern is the safer proposal because it stages less.
  const consideration = candidates
    .filter((candidate) => !interest.has(candidate.pattern) && rate(candidate.pattern) !== null)
    .sort(
      (a, b) =>
        rate(b.pattern)! - rate(a.pattern)! ||
        depthOf(b.pattern) - depthOf(a.pattern) ||
        a.pattern.localeCompare(b.pattern),
    )[0]?.pattern;

  return candidates.map((candidate) => ({
    ...candidate,
    intentRate: rate(candidate.pattern),
    stage: interest.has(candidate.pattern)
      ? 'interest'
      : candidate.pattern === consideration
        ? 'consideration'
        : 'ignore',
  }));
}

/**
 * CVL-759: the window's sessions with an event on the site's Intent stage. The stage ids are read first
 * (`= ANY (ARRAY(…))`), so the (workspace_id, stage_id) indexes (0517) take them as an index condition. Joined to
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
export const INTENT_SESSIONS_SQL = `
       SELECT DISTINCT e.session_id
         FROM events_v2 e
        WHERE e.workspace_id = $1
          AND e.is_internal = false
          AND e.session_id IS NOT NULL
          AND e.stage_id = ANY (ARRAY(SELECT st.id FROM stages st JOIN funnels f ON f.id = st.funnel_id
                                       WHERE f.workspace_id = $1 AND st.key = $4))
          AND e.occurred_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval
          AND e.received_at >= COALESCE($3::timestamptz, now()) - ($2 || ' days')::interval - interval '5 minutes'
          AND e.occurred_at <= COALESCE($3::timestamptz, now())`;

/**
 * Sessions per candidate that went on to reach Intent.
 *
 * D7, and it is a SQL join rather than a heuristic: of the sessions containing
 * at least one pageview matching the pattern, how many also contain an event
 * this workspace has mapped to its Intent stage. The predicate is the matcher's
 * own, exactly as in `candidatePeople`.
 *
 * INTENT IS READ FROM THE WORKSPACE'S OWN FUNNEL, not from a constant. A tenant
 * who renamed or re-keyed their stages still has an Intent step, and a hard
 * coded `'intent'` would silently measure nothing for them — which would read
 * as "nobody converts from this page" rather than as "we did not look".
 */
export async function candidateIntentLift(
  db: PgDriver,
  workspaceId: string,
  patterns: readonly string[],
  opts?: { windowDays?: number; now?: string; intentStageKey?: string },
): Promise<CandidateLift[]> {
  if (patterns.length === 0) return [];
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  const params: unknown[] = [
    workspaceId,
    String(windowDays),
    opts?.now ?? null,
    opts?.intentStageKey ?? 'intent',
  ];
  const branches = patterns.map((pattern) => {
    params.push(pattern);
    const i = params.length;
    return `SELECT $${i}::text AS pattern,
                   count(DISTINCT n.session_id)::int AS sessions,
                   count(DISTINCT n.session_id) FILTER (WHERE n.session_id IN (
                     SELECT session_id FROM intent_sessions
                   ))::int AS "intentSessions"
              FROM norm n
             WHERE n.path = $${i} OR starts_with(n.path, $${i} || '/')`;
  });
  // CVL-759: the pages are the window's visits and their page paths (WINDOW_VISIT_PATHS); only the Intent sessions
  // still read events_v2, by the site's own Intent stage ids (INTENT_SESSIONS_SQL).
  return db.query<CandidateLift>(
    `WITH intent_sessions AS (${INTENT_SESSIONS_SQL}
     ), norm AS (
       SELECT regexp_replace(split_part(split_part(lower(sp.path), '?', 1), '#', 1), '/+$', '')
                AS path,
              s.session_id
         FROM ${WINDOW_VISIT_PATHS}
     )
     ${branches.join(' UNION ALL ')}`,
    params,
  );
}

// ── S3b: the proposal, and which stages may receive one ────────────────────

/**
 * What accepting this proposal DOES to the rule that is there now.
 *
 * `new`     — the stage has no page rule; accepting creates one.
 * `replace` — the stage has a rule and that rule matched nothing over the
 *             window. Accepting drops its patterns, which is the point.
 * `update`  — the stage has a WORKING rule that is missing pages its own
 *             traffic shows. Accepting keeps every pattern it has and adds the
 *             ones it does not.
 *
 * The owner reads a different sentence for each, so this is not decoration: a
 * card that said "these look like your Interested step" over a rule that is
 * already staging traffic would be describing a replacement it is not making.
 */
export const PROPOSAL_KINDS = ['new', 'replace', 'update'] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

/** One candidate counting could not place, as it is offered to a classifier. */
export interface AmbiguousCandidate {
  pattern: string;
  pageviews: number;
  visitors: number;
  /** Distinct concrete pages beneath it. `/shop/item` has many; a leaf has 0. */
  children: number;
}

/**
 * THE INJECTABLE SEAM THE LLM BRANCH SITS BEHIND.
 *
 * A function, not a client: nothing here knows about a network, a vendor or a
 * budget, so a test injects a plain function and there is no transport to
 * stub. The model (S4) is one implementation of this type and is not in this
 * ticket; the seam ships wired and unspent so the branch exists where it
 * belongs and the default — no classifier at all — is the path under test.
 */
export type CandidateClassifier = (
  ambiguous: readonly AmbiguousCandidate[],
) => Promise<Array<{ pattern: string; stage: CandidateStage }>>;

/**
 * FILL THE GAPS COUNTING LEFT, AND NOTHING ELSE.
 *
 * The ticket's own line: the model is the classifier for ambiguous cases, not
 * a dependency. `/shop/item/…` is a product page or a category and counting
 * genuinely cannot tell you which — but everything counting CAN decide has
 * already been decided by `assignCandidates` before this is reached.
 *
 * THE MODEL CANNOT OVERRULE COUNTED EVIDENCE. It is offered only the
 * candidates left at `ignore`. A verdict about a candidate that counting
 * decided is discarded, a verdict about a pattern that was never offered is
 * discarded, and a stage name that is not one of ours is discarded. The worst
 * a wrong answer can do is fill a gap wrongly; it can never move a
 * number-backed decision, and it can never introduce a rule out of nothing.
 *
 * A FAILURE DEGRADES TO THE COUNTED ANSWER. A model outage, a timeout or a
 * budget refusal must not throw on the one page whose job is to let the owner
 * fix their rules.
 *
 * NOTHING IS SPENT WHEN THERE IS NO QUESTION. No ambiguous candidate means the
 * classifier is not called at all.
 */
export async function resolveAmbiguous(
  assigned: readonly AssignedCandidate[],
  classify?: CandidateClassifier,
): Promise<AssignedCandidate[]> {
  if (!classify) return [...assigned];
  const ambiguous = assigned.filter((candidate) => candidate.stage === 'ignore');
  if (ambiguous.length === 0) return [...assigned];

  let verdicts: Array<{ pattern: string; stage: CandidateStage }>;
  try {
    verdicts = await classify(
      ambiguous.map((candidate) => ({
        pattern: candidate.pattern,
        pageviews: candidate.pageviews,
        visitors: candidate.visitors,
        children: candidate.children,
      })),
    );
  } catch {
    return [...assigned];
  }

  const offered = new Set(ambiguous.map((candidate) => candidate.pattern));
  const accepted = new Map<string, CandidateStage>();
  for (const verdict of verdicts ?? []) {
    if (!offered.has(verdict.pattern)) continue;
    if (!CANDIDATE_STAGES.includes(verdict.stage)) continue;
    accepted.set(verdict.pattern, verdict.stage);
  }
  return assigned.map((candidate) =>
    accepted.has(candidate.pattern)
      ? { ...candidate, stage: accepted.get(candidate.pattern)! }
      : { ...candidate },
  );
}

export interface StageProposal {
  stageKey: string;
  stageLabel: string;
  kind: ProposalKind;
  /** Patterns carried through from the live rule, verbatim and unmeasured. */
  kept: string[];
  /** The complete final pattern list for the stage, ready for the editor. */
  patterns: string[];
  /** Per pattern, the evidence the card shows. Never derived, never rounded
   *  into a claim — each figure is a count from the window. */
  evidence: Array<{
    pattern: string;
    pageviews: number;
    visitors: number;
    /** Distinct concrete pages beneath it, or 0 for a constant leaf. */
    children: number;
    /** Share of this pattern's sessions that went on to reach Intent, or null
     *  when nobody measured it. Null renders as nothing at all. */
    intentRate: number | null;
  }>;
}

/**
 * WHICH ASSIGNED CANDIDATES ACTUALLY REACH AN OWNER.
 *
 * A proposal is only offered for a stage that is **not already working**:
 * either its rule matched nothing over the window (S1's dead-rule finding) or
 * it has no page rule at all. Proposing a replacement for a rule that is
 * currently staging real traffic is presumptuous — the owner did not ask, the
 * evidence does not say their configuration is wrong, and "here is a better
 * idea" beside a working funnel is exactly the nag the design bans.
 *
 * That also ties the two halves of this ticket together: S1 says a rule is
 * dead, and this is the only thing allowed to say what to put in its place.
 *
 * S5 — A WORKING RULE STILL GETS TOLD WHAT IT IS MISSING, and that is the one
 * case where "say nothing" would be the wrong answer. A site that adds a
 * `/solutions` section keeps a perfectly live `/services` rule and quietly
 * stops counting half its traffic; nothing about that rule is dead, so S1 will
 * never speak for it. The update is offered only when there is a candidate the
 * rule does NOT already cover — no missing pattern, no card.
 *
 * REPLACE, NEVER MERGE. `patterns` is the COMPLETE final list for the stage, so
 * accepting writes exactly what was shown. No union arithmetic at write time,
 * so a pattern can never accumulate duplicates across two accepted proposals —
 * and what the owner reads is what the rule becomes.
 *
 * COVERAGE IS THE MATCHER'S, NOT STRING EQUALITY. `matchesPathPatterns` is what
 * `resolveStage` runs on every ingested event, so asking it whether the current
 * rule already stages a candidate is asking the only authority there is. It
 * also catches the duplicate string comparison cannot see: a rule of
 * [removed when published: a note that named a real site or a private business detail]
 * child beside it would add a pattern matching pages that are already counted.
 * The relation is deliberately one-way — a BROADER candidate is genuinely new,
 * [removed when published: a note that named a real site or a private business detail]
 */
export function proposalFor(input: {
  assigned: readonly AssignedCandidate[];
  /** Stage keys whose current rule matched nothing over the window. */
  deadStageKeys: readonly string[];
  /** Stage keys that currently carry any page rule at all. */
  ruledStageKeys: readonly string[];
  /** The stage's current patterns, in the order the rule carries them. */
  currentPatternsOf: (stageKey: string) => readonly string[];
  /** The owner's own name for each stage, from their funnel. */
  labelOf: (stageKey: string) => string;
}): StageProposal[] {
  const dead = new Set(input.deadStageKeys);
  const ruled = new Set(input.ruledStageKeys);
  const proposals: StageProposal[] = [];
  for (const stageKey of ['interest', 'consideration']) {
    const live = ruled.has(stageKey) && !dead.has(stageKey);
    const forStage = input.assigned.filter((candidate) => candidate.stage === stageKey);
    if (forStage.length === 0) continue;

    // A live rule keeps what it has; a dead or absent one starts from nothing.
    const kept = live ? [...new Set(input.currentPatternsOf(stageKey))] : [];
    const added: AssignedCandidate[] = [];
    const seen = new Set(kept);
    for (const candidate of forStage) {
      if (seen.has(candidate.pattern)) continue;
      if (kept.length > 0 && matchesPathPatterns(candidate.pattern, kept)) continue;
      seen.add(candidate.pattern);
      added.push(candidate);
    }
    // Nothing the rule does not already stage. There is no update to make and
    // no card to show — a proposal that reappears beside a working rule every
    // night is how an owner learns to ignore the surface.
    if (added.length === 0) continue;

    proposals.push({
      stageKey,
      stageLabel: input.labelOf(stageKey),
      kind: live ? 'update' : ruled.has(stageKey) ? 'replace' : 'new',
      kept,
      patterns: [...kept, ...added.map((candidate) => candidate.pattern)],
      // MEASURED ROWS ONLY. A kept pattern was not counted by this run, so it
      // carries no figure rather than a borrowed one.
      evidence: added.map((candidate) => ({
        pattern: candidate.pattern,
        pageviews: candidate.pageviews,
        visitors: candidate.visitors,
        children: candidate.children,
        intentRate: candidate.intentRate,
      })),
    });
  }
  return proposals;
}

/**
 * Distinct sessions over the window — the workspace floor `AUTOCONFIG_MIN_
 * SESSIONS` is applied against.
 *
 * Its own query because distinct sessions cannot be summed out of
 * `pageviewPathCounts`: one session spans many paths, and adding per-path
 * counts would clear a floor that measures whether enough PEOPLE have been to
 * the site at all.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * the page-view read passed 150 s.
 */
export async function windowSessionCount(
  db: PgDriver,
  workspaceId: string,
  opts?: { windowDays?: number; now?: string },
): Promise<number> {
  const windowDays = opts?.windowDays ?? AUTOCONFIG_WINDOW_DAYS;
  const rows = await db.query<{ sessions: number }>(
    `SELECT count(DISTINCT s.session_id)::int AS sessions
       FROM ${WINDOW_VISIT_PATHS}`,
    [workspaceId, String(windowDays), opts?.now ?? null],
  );
  return rows[0]?.sessions ?? 0;
}

/**
 * Is this workspace above every floor a proposal needs?
 *
 * THIN MEANS SILENT, and the design is explicit that silence is the whole
 * behaviour: not a partial proposal, not a "we think", not an empty card
 * explaining itself. The dead-rule finding is the one thing that still speaks
 * below these floors, because it needs no clustering, no candidates and no
 * model — only the pageview floor, which it applies itself.
 */
export function aboveProposalFloors(input: {
  pageviews: number;
  sessions: number;
  distinctPaths: number;
}): boolean {
  return (
    input.pageviews >= AUTOCONFIG_MIN_PAGEVIEWS &&
    input.sessions >= AUTOCONFIG_MIN_SESSIONS &&
    input.distinctPaths >= AUTOCONFIG_MIN_DISTINCT_PATHS
  );
}

/**
 * WHY THIS WORKSPACE GETS NO PROPOSAL — the second half of the criterion, and
 * the half that was missing.
 *
 * Thin still means NO CARD: no half proposal, no "we think", no confidence
 * score. It does not mean no explanation. An owner looking at a funnel with an
 * empty middle and no word from us cannot tell "we looked, and your own
 * traffic does not say anything yet" from "this is broken" or "it never ran",
 * and both of those readings are worse than the truth.
 *
 * ORDERED, NOT ENUMERATED. A workspace short on all three floors is short on
 * traffic — the other two follow from it — and three sentences would read as
 * three separate problems to go and solve.
 *
 * EVERY FIGURE IS AN INPUT OR A FLOOR. It does not estimate when the workspace
 * will clear the floor: that is a prediction about someone else's marketing.
 *
 * Null exactly when `aboveProposalFloors` is true, which is what stops an
 * explanation appearing beside a proposal, or a silence appearing with none.
 */
export function thinEvidenceReason(input: {
  pageviews: number;
  sessions: number;
  distinctPaths: number;
}): string | null {
  const window = `the last ${AUTOCONFIG_WINDOW_DAYS} days`;
  if (input.pageviews < AUTOCONFIG_MIN_PAGEVIEWS) {
    return (
      `We cannot suggest page rules from your traffic yet: ${count(input.pageviews)} ` +
      `${plural(input.pageviews, 'visit', 'visits')} in ${window}, and we look at ` +
      `${count(AUTOCONFIG_MIN_PAGEVIEWS)} before saying anything about what your pages are.`
    );
  }
  if (input.sessions < AUTOCONFIG_MIN_SESSIONS) {
    return (
      `We cannot suggest page rules from your traffic yet: those visits came from ` +
      `${count(input.sessions)} ${plural(input.sessions, 'session', 'sessions')} in ${window}, ` +
      `and we look at ${count(AUTOCONFIG_MIN_SESSIONS)} — fewer than that describes one ` +
      `person's browsing, not your site.`
    );
  }
  if (input.distinctPaths < AUTOCONFIG_MIN_DISTINCT_PATHS) {
    return (
      `We cannot suggest page rules from your traffic yet: ${count(input.distinctPaths)} ` +
      `${plural(input.distinctPaths, 'page', 'pages')} were visited in ${window}, and we look ` +
      `at ${count(AUTOCONFIG_MIN_DISTINCT_PATHS)} — below that there is no shape to find, and ` +
      `the seeded rules are as good as anything we could derive.`
    );
  }
  return null;
}
