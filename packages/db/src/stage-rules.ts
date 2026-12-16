/**
 * CVL-65 / S3 — stage-rule predicates on event_mappings.rule (jsonb) and the
 * funnel-template default seeds (PRD "Stage rules"). One source of truth for
 * rule shapes, validation, and matching: ingest resolution, the mappings
 * write seam, and the path-rule editor all import from here.
 *
 * Path-pattern semantics (spec-pinned, PRD panel v2 H5): case-insensitive
 * path-SEGMENT prefix match against the URL pathname only — query string and
 * hash ignored, trailing slashes normalized. "/pricing" matches "/pricing"
 * and "/pricing/team", never "/pricing-plans". No glob/regex. Patterns must
 * start with "/".
 */

export type StageRule =
  /** Pageview path matches one of the patterns. */
  | { type: 'path_pattern'; patterns: string[] }
  /** 2nd-or-later matching pageview within the SAME session (Ecommerce
   *  Consideration): the session's prior events on these paths are counted
   *  at ingest; a new session resets the count. */
  | { type: 'session_lookback'; patterns: string[] }
  /** Click href matches a scheme prefix ("tel:") or host ("wa.me") — the
   *  lead-gen Intent fallback for trackers without first-class contact_click. */
  | { type: 'href_pattern'; patterns: string[] }
  /** Resolves only for events posted with the workspace SECRET key — the
   *  lead-gen Purchase contract (public-key `purchase` stores, never stages). */
  | { type: 'secret_key' };

export const STAGE_RULE_TYPES = [
  'path_pattern',
  'session_lookback',
  'href_pattern',
  'secret_key',
] as const;

const PATTERN_MAX_LENGTH = 200;

/** Lowercase, strip query/hash, collapse trailing slashes ("/Products/" -> "/products"). */
export function normalizePath(path: string): string {
  return path.split('?')[0]!.split('#')[0]!.toLowerCase().replace(/\/+$/, '');
}

/** Segment-prefix match of a pathname against normalized patterns. */
export function matchesPathPatterns(path: string, patterns: string[]): boolean {
  const p = normalizePath(path);
  return patterns.some((pattern) => {
    const pat = normalizePath(pattern);
    // CVL-106: "/" (and "//", and "/?x") normalize to the EMPTY string, and
    // `p.startsWith("" + "/")` is true for every pathname there is — one
    // pattern would silently own the whole site. validateStageRule keeps that
    // out of a row, but a rule can also arrive via a template seed, a
    // migration or a direct db write, so the match refuses it too.
    if (pat === '') return false;
    return p === pat || p.startsWith(pat + '/');
  });
}

/**
 * Contact-href match: "tel:"-style patterns are scheme prefixes; bare-host
 * patterns ("wa.me") match the URL's host (with or without protocol/www).
 */
export function matchesHrefPatterns(href: string, patterns: string[]): boolean {
  const h = href.trim().toLowerCase();
  const host = h.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split(/[/?#]/)[0]!.replace(/^www\./, '');
  return patterns.some((pattern) => {
    const pat = pattern.trim().toLowerCase();
    return pat.endsWith(':') ? h.startsWith(pat) : host === pat;
  });
}

export interface RuleValidation {
  ok: boolean;
  errors: string[];
}

/**
 * What the owner sees when they ask a page rule to cover the whole site
 * (CVL-106). It has to redirect, not just refuse — "/" is a real intention,
 * and a bare rejection reads as a bug in the editor.
 */
export const SITE_WIDE_PATTERN_MESSAGE =
  'a rule of "/" would match every page — name the section, e.g. /products';

/** Boundary validation for a rule payload (write seam + template integrity). */
export function validateStageRule(rule: unknown): RuleValidation {
  if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
    return { ok: false, errors: ['rule must be a JSON object'] };
  }
  const type = (rule as { type?: unknown }).type;
  if (typeof type !== 'string' || !STAGE_RULE_TYPES.includes(type as (typeof STAGE_RULE_TYPES)[number])) {
    return { ok: false, errors: [`rule.type must be one of: ${STAGE_RULE_TYPES.join(', ')}`] };
  }
  if (type === 'secret_key') {
    return { ok: true, errors: [] };
  }
  const patterns = (rule as { patterns?: unknown }).patterns;
  if (!Array.isArray(patterns) || patterns.length === 0) {
    return { ok: false, errors: ['rule.patterns must be a non-empty array of strings'] };
  }
  const errors: string[] = [];
  for (const pattern of patterns) {
    if (typeof pattern !== 'string' || pattern.trim().length === 0) {
      errors.push('every pattern must be a non-empty string');
    } else if (pattern.length > PATTERN_MAX_LENGTH) {
      errors.push(`pattern too long (max ${PATTERN_MAX_LENGTH} chars): ${pattern.slice(0, 40)}…`);
    } else if (type === 'path_pattern' || type === 'session_lookback') {
      if (!pattern.startsWith('/')) {
        errors.push(`path patterns must start with "/": ${pattern}`);
      } else if (normalizePath(pattern) === '') {
        // CVL-106. Typing "/" is not a mistake — it means "the whole site",
        // an intention this rule shape cannot express (it would stage every
        // pageview, permanently, since stamping is forward-only). Refusing
        // alone just sends the owner back to retype "/" as "//", so the
        // message names what to write instead.
        errors.push(SITE_WIDE_PATTERN_MESSAGE);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Contact-action hrefs the lead-gen Intent fallback matches (PRD A9c). */
export const CONTACT_HREF_PATTERNS: readonly string[] = [
  'tel:',
  'mailto:',
  'wa.me',
  'm.me',
  't.me',
];

/**
 * PT14 — THE ORDER EVENTS HAPPEN IN, WITHIN ONE STAGE.
 *
 * `event_mappings` says which stage an event belongs to and nothing about
 * order inside it: add_to_cart, checkout_start and checkout all sit in Intent.
 * [removed when published: a note that named a real site or a private business detail]
 * although checkout_start, one step deeper, also fired. These are the same two
 * ladders the insight signals already read (insight/signals.ts: the ecommerce
 * ladder and the form ladder), in the order a visitor climbs them.
 */
export const EVENT_LADDERS: readonly (readonly string[])[] = [
  ['add_to_cart', 'checkout_start', 'checkout', 'payment_info', 'purchase'],
  ['form_start', 'form_submit'],
];

/** Which ladder an event is on, or -1. */
export const ladderIndex = (eventKey: string): number =>
  EVENT_LADDERS.findIndex((ladder) => ladder.includes(eventKey));

/** 1-based place on its ladder (deeper is higher), 0 for an event on none. */
export function ladderRank(eventKey: string): number {
  for (const ladder of EVENT_LADDERS) {
    const i = ladder.indexOf(eventKey);
    if (i >= 0) return i + 1;
  }
  return 0;
}

export type FunnelTemplate = 'ecommerce' | 'lead_gen';

export interface TemplateMapping {
  event_key: string;
  stage_key: string;
  rule: StageRule | null;
}

const ECOMMERCE_PATHS = ['/products/', '/collections/'];

/**
 * Template default seeds (S2's picker consumes these; applyTemplateMappings
 * writes them). Applying a template REPLACES all existing mappings for the
 * event keys it names and leaves every other key (referral, review, ...)
 * untouched. Forward-only: seeds affect only events ingested afterwards.
 */
export const TEMPLATE_MAPPINGS: Record<FunnelTemplate, readonly TemplateMapping[]> = {
  ecommerce: [
    { event_key: 'pageview', stage_key: 'awareness', rule: null },
    { event_key: 'pageview', stage_key: 'interest', rule: { type: 'path_pattern', patterns: [...ECOMMERCE_PATHS] } },
    // Consideration = 2nd-or-later product-path view in the SAME session.
    { event_key: 'pageview', stage_key: 'consideration', rule: { type: 'session_lookback', patterns: [...ECOMMERCE_PATHS] } },
    { event_key: 'add_to_cart', stage_key: 'intent', rule: null },
    { event_key: 'checkout_start', stage_key: 'intent', rule: null },
    // CVL-51 ecommerce autocapture emits `checkout` (A9).
    { event_key: 'checkout', stage_key: 'intent', rule: null },
    { event_key: 'purchase', stage_key: 'purchase', rule: null },
  ],
  lead_gen: [
    { event_key: 'pageview', stage_key: 'awareness', rule: null },
    { event_key: 'pageview', stage_key: 'interest', rule: { type: 'path_pattern', patterns: ['/services/'] } },
    { event_key: 'pageview', stage_key: 'consideration', rule: { type: 'path_pattern', patterns: ['/pricing', '/contact'] } },
    // First-class contact event (CVL-51) + autocapture href fallback + forms.
    { event_key: 'contact_click', stage_key: 'intent', rule: null },
    { event_key: 'autocapture', stage_key: 'intent', rule: { type: 'href_pattern', patterns: [...CONTACT_HREF_PATTERNS] } },
    { event_key: 'form_submit', stage_key: 'intent', rule: null },
    // Closing event = server-side `purchase` via the SECRET key only.
    { event_key: 'purchase', stage_key: 'purchase', rule: { type: 'secret_key' } },
  ],
};

/**
 * A template's page guesses, fitted to the pages this site actually has
 * (owner decision 2026-10-11). A path pattern that matches none of
 * `knownPaths` is dropped; a mapping left with no pattern is not seeded, so
 * its stage reads "not set up" instead of "0 people" at a page that does not
 * exist. Same matcher as ingest. No page list (null or empty) = unchanged.
 */
export function fitTemplateToSite(
  mappings: readonly TemplateMapping[],
  knownPaths: readonly string[] | null,
): TemplateMapping[] {
  if (!knownPaths || knownPaths.length === 0) return [...mappings];
  const fitted: TemplateMapping[] = [];
  for (const mapping of mappings) {
    const rule = mapping.rule;
    if (rule === null || (rule.type !== 'path_pattern' && rule.type !== 'session_lookback')) {
      fitted.push(mapping);
      continue;
    }
    const patterns = rule.patterns.filter((pattern) => knownPaths.some((path) => matchesPathPatterns(path, [pattern])));
    if (patterns.length > 0) fitted.push({ ...mapping, rule: { type: rule.type, patterns } });
  }
  return fitted;
}
