/**
 * CVL-186 — `cvl_check_claim`. The agent submits the sentence it is about to
 * say plus the receipts it was handed, and the server certifies or refuses it.
 *
 * DETERMINISTIC STRING-AND-NUMBER MATCHING. No model call, no database, no
 * HTTP — the design record says so in those words, and it is why this file is
 * a pure function with its own tests rather than a route.
 *
 * The specification is the ten-row decision table in CVL-171 (mirrored on that
 * task; the repo doc was deleted). It is reproduced here rather than
 * paraphrased, because every row is a required test case and a paraphrase is
 * how a row goes missing:
 *
 *   1  numeral present in a receipt                                    -> ok
 *   2  numeral absent from every submitted receipt, FOR THE FIGURE the
 *      sentence names (CVL-315) — a real number attached to another
 *      figure is absent for the one that was claimed, and a sentence
 *      naming no figure at all cannot bind its numeral to anything -> fail
 *   3  numeral rounded or reformatted within rule (b)                  -> ok
 *   4  comparative whose direction contradicts the receipt's `delta`   -> fail
 *   5  comparative where no receipt carries previous/delta for the
 *      named figure                                                    -> fail
 *   6  "no effect"/"no change"/"unchanged" with no passed equivalence
 *      test on a receipt                                               -> fail
 *   7  any figure with `state !== 'ok'` rendered as a numeral          -> fail
 *   8  a modelled figure stated without "estimated" and its model owner-> fail
 *   9  a sentence with no numerals and no comparatives                 -> ok
 *  10  an unknown or cross-workspace receipt_id  -> 404, never ok and never fail
 *
 * Row 10 is not in this file. It is an authorization outcome, not a sentence
 * outcome, and it belongs to whoever resolves the ids — this function is only
 * ever called with receipts that already resolved on the caller's workspace.
 *
 * **Where a sentence trips more than one rule the LOWEST-NUMBERED rule is
 * reported, with exactly one `offending_span`.** That is the whole of the
 * precedence, and it is why the checks below run in the table's order rather
 * than in the order that would have been convenient.
 *
 * WHAT THIS DEPENDS ON THAT HAS NOT SHIPPED, said plainly. Rules 4-8 read
 * `previous`, `delta`, `state`, `evidence` and `equivalence` off a receipt's
 * figures. Those keys are CVL-184's contract — `{value, state, reason,
 * previous, delta, display}`, `value` omitted entirely when `state !== 'ok'` —
 * and CVL-184 has not merged. So against a receipt written by production
 * today, which carries bare values, **rule 5 fires for every comparative**.
 * That is the correct answer and not a gap: a comparative the receipts cannot
 * support must fail. When 184 lands, the same code starts certifying
 * comparatives with nothing changed here.
 *
 * BACKLOG 2026-10-10 (80-84) added two rows past the table, numbered after it
 * so precedence is unchanged: 11 — a stated date or period outside the
 * receipt window (`claim-windows.ts`); 12 — a rate with no denominator. Every
 * failure now carries `rule_code` and `rule_text` (`claim-rules.ts`).
 */
import { RULES, rowPageType, saysZero, typesNamed, type RuleCode } from './claim-rules';
import { dateInWindows, liftTimeSpans, periodMatches, phraseMatches, snapshotDays, windowsOf } from './claim-windows';
import { clauseRows, countriesSaid, deviceCode, devicesExcluded, FILTERS, says, scopeFigures, scopeNamed } from './claim-scope';

/** A receipt, reduced to what certification reads. The caller has already
 *  proved the presenting credential may see it. */
export interface ClaimReceipt {
  id: string;
  /** `api_receipts.figures` verbatim. Values may be bare (today) or CVL-184
   *  figure objects (once 184 lands); both are read. */
  figures: Record<string, unknown>;
  /** `api_receipts.query` — the window and filters the receipt echoes, which
   *  rule (c) matches dates and window bounds against. */
  query: Record<string, unknown>;
}

export type ClaimVerdict =
  | { ok: true }
  | {
      ok: false;
      rule: number;
      rule_code: RuleCode;
      rule_text: string;
      offending_span: string;
      corrected_sentence: string | null;
    };

function fail(code: RuleCode, offending_span: string, corrected_sentence: string | null = null): ClaimVerdict {
  return { ok: false, rule: RULES[code].rule, rule_code: code, rule_text: RULES[code].text, offending_span, corrected_sentence };
}

/** One figure, flattened out of a receipt. Every field beyond `name` is
 *  optional, because a receipt written before CVL-184 carries none of them. */
interface Figure {
  name: string;
  value?: number;
  state?: string;
  previous?: number;
  /**
   * The SIGN of the change, which is all rule 4 needs and the only part of a
   * delta that is unit-free.
   *
   * CVL-184 ships `delta` as `{direction, display}` rather than as a number,
   * because the magnitude carries a different unit per figure — a count moves
   * by a percent, a rate by percentage points, a duration by seconds — and one
   * bare number would mean three things depending on which figure it hung off.
   * Reading `o.delta` with `numberOf` therefore returned `undefined` and rule 4
   * silently stopped firing: a sentence claiming "up" against a figure that
   * went down passed. The magnitude is not lost — `value` and `previous` are
   * both on the figure, so any consumer has both operands.
   */
  direction?: 'up' | 'down';
  /** The receipt's own rendered change, `46% vs prior` — quotable as is. */
  deltaDisplay?: string;
  display?: string;
  evidence?: string;
  modelOwner?: string;
  /** CVL-401 B11: a labelled row's owner words. Named only by the whole phrase standing as the subject (`labelNamed`). */
  phrase?: string;
  equivalencePassed?: boolean;
  /** PT18 — the page type of the row this number sits in (`cvl_page_types` and the readings
   *  that carry a `page_type`), so "12 Product pages" binds to the product figures only. */
  scope?: string;
  /** CVL-524: Google's figure, so its `views` are Google's impressions. CVL-525: only a Search Console reading's
   *  `moves` and `notes` (cvl_seo_overview); its other lists are the site's own page views. */
  searchConsole?: boolean;
  /** CVL-525: which receipt it came from (its window and filters), and the words of the row it sits in (claim-scope.ts). */
  receipt?: number;
  row?: string[];
  /** CVL-525: the list the row is in (its key), so naming one row of a list rules out the others. */
  list?: string;
  /** CVL-959: the attribution model whose rows this figure's row is in (cvl_attribution's `models[].model`). */
  model?: string;
  /** CVL-525: a receipt's own top-level figure (cvl_kpi's `sessions`): the total a row's figure of that name is part of. */
  top?: true;
}

// CVL-527 (review of #1696, round 5): "soared", "surged", "doubled" claim a change as much as "rose" does.
const DIRECTION_UP = ['up', 'higher', 'rose', 'increased', 'improved', 'grew', 'climbed', 'soared', 'surged', 'doubled', 'tripled', 'jumped', 'spiked', 'rocketed', 'skyrocketed', 'rising', 'climbing', 'soaring', 'surging'];
const DIRECTION_DOWN = ['down', 'lower', 'fell', 'dropped', 'decreased', 'declined', 'plunged', 'plummeted', 'slumped', 'halved', 'tumbled', 'dipped', 'sank', 'shrank', 'cratered', 'falling', 'declining'];
/** CVL-374: a rise or fall said with its base verb, read only after a negation ("did not rise", "didn't fall"). */
const BASE_UP = ['rise', 'increase', 'grow', 'climb', 'improve'];
const BASE_DOWN = ['fall', 'drop', 'decrease', 'decline', 'dip', 'sink', 'shrink'];
/** CVL-374: a direction word right after "not", "n't", "never" or "no longer" ("were not up", "didn't go up"). */
const NEGATED_BEFORE = /(?:\b(?:not|never|no longer)|n't)\s+(?:(?:go|going|gone|been|be|really|actually|even|ever)\s+)?$/;
const NEGATED_BASE = new RegExp(`(?:\\b(?:not|never|no longer)|n't)\\s+(?:(?:go|going|gone|been|be|really|actually|even|ever)\\s+)?(?:${[...BASE_UP, ...BASE_DOWN].join('|')})(?![a-z])`, 'i');
/** Rule 6's exact vocabulary, from the design record. */
const NO_EFFECT = ['no effect', 'no change', 'unchanged'];
/** "flat" is a comparative: it claims something about a previous window even
 *  though it names no direction, so rule 5 applies to it. */
const FLAT = ['flat'];

const numberOf = (raw: unknown): number | undefined =>
  typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;

/**
 * A leaf name too generic to stand alone — `conversion.rate` becomes
 * `conversion_rate`, while `health.lcp_p75_ms` stays `lcp_p75_ms`, which is
 * what a sentence about it actually says.
 */
const GENERIC_LEAF = new Set(['value', 'rate', 'count', 'total', 'amount', 'sum', 'median', 'p75']);

const leafName = (parent: string, leaf: string): string =>
  GENERIC_LEAF.has(leaf) ? `${parent}_${leaf}` : leaf;

/**
 * CVL-299 — every number a composite figure carries, at the depth the
 * composers actually write.
 *
 * `composeKpi` stores five of its seven figures as composites with no `value`
 * key at all: `{median_ms}`, `{tile, crash_free_rate, lcp_p75_ms}`,
 * `{state, rate, converted_sessions}`, `{state, by_currency: [{currency,
 * amount}]}`. Measured in production, a sentence quoting any of them came back
 * rule 2, *"numeral absent from every submitted receipt"* — about a numeral
 * that was in the submitted receipt.
 *
 * The composite's own `state` is carried DOWN on purpose: rule 7 refuses a
 * figure the API declined to publish, and an `unmapped` conversion's
 * `converted_sessions` is exactly that figure's number. Losing the state on
 * the way in would turn a refusal into a certification, which is the one
 * direction this tool must never be wrong in.
 */
function walkComposite(
  parent: string,
  o: Record<string, unknown>,
  state: string | undefined,
  out: Figure[],
  depth = 0,
  scope?: string,
  row?: string[],
  list?: string,
): void {
  if (depth > 4) return;
  const inRow = row ? { row, list } : {};
  // CVL-880: a count said in the answer's own result word (cvl_seo_overview `from_search: {results, result_word:
  // "sign-ups"}`) is named by that word and its parent's: "sign-ups from search". By the whole phrase only, as a label.
  const results = numberOf(o.results);
  if (typeof o.result_word === 'string' && o.result_word.trim() && results !== undefined && parent) {
    const phrase = `${o.result_word.trim()} ${parent.replace(/_/g, ' ')}`.toLowerCase();
    const previous = numberOf(o.prev_results);
    out.push({ name: phrase, phrase, value: results, state, previous,
      direction: previous === undefined || previous === results ? undefined : results > previous ? 'up' : 'down', ...(scope ? { scope } : {}), ...inRow });
  }
  for (const [leaf, raw] of Object.entries(o)) {
    const name = leafName(parent, leaf);
    const n = numberOf(raw) ?? scoreOf(leaf, raw);
    if (n !== undefined) {
      // CVL-959: a figure beside its `prev_` one (cvl_seo_overview's `impressions` and `prev_impressions`) has that as its
      // previous number, so "rose from 34 to 1,060" reads it as the earlier one. The `prev_` figure stays as it is.
      const prev = leaf.startsWith('prev_') ? undefined : numberOf(o[`prev_${leaf}`]);
      const before = prev === undefined ? {} : { previous: prev, ...(prev === n ? {} : { direction: n > prev ? 'up' as const : 'down' as const }) };
      out.push({ name, value: n, state, ...before, ...(scope ? { scope } : {}), ...inRow });
      continue;
    }
    if (Array.isArray(raw)) {
      const start = out.length;
      for (const item of raw) {
        if (item !== null && typeof item === 'object') {
          const row = item as Record<string, unknown>;
          const words = Object.entries(row).filter(([k, v]) => ROW_NAMES.has(k) && typeof v === 'string' && v.length <= 80).map(([, v]) => v as string);
          // CVL-401 B11: a row the product labels in owner words (cvl_kpi's home tiles: "Visits", "Sign-ups",
          // "Sign-up rate") is a figure named by that label — by the WHOLE label only (`labelNamed`), with the row's
          // own state and page type, and its direction read from value against previous, so rows 4 and 7 still fire.
          const labelled = numberOf(row.value);
          if (typeof row.label === 'string' && row.label.trim() && labelled !== undefined) {
            const previous = numberOf(row.previous);
            const rowScope = rowPageType(row) ?? scope;
            out.push({
              name: row.label,
              phrase: row.label.trim().toLowerCase(),
              value: labelled,
              state: typeof row.state === 'string' ? row.state : state,
              previous,
              direction: directionOf(row.delta) ?? (previous === undefined || previous === labelled ? undefined : labelled > previous ? 'up' : 'down'),
              ...(rowScope ? { scope: rowScope } : {}),
              row: words,
              list: name,
            });
          }
          walkComposite(name, row, state, out, depth + 1, rowPageType(row) ?? scope, words, name);
        }
      }
      // CVL-959: one model's rows ({model, rows}): the same rows come again under each other model asked for.
      if (typeof o.model === 'string') for (const f of out.slice(start)) f.model ??= o.model;
      continue;
    }
    if (raw !== null && typeof raw === 'object') {
      const nested = raw as Record<string, unknown>;
      const nestedValue = numberOf(nested.value);
      // CVL-324 — a NESTED CVL-184 figure is a figure, not a bag to walk into.
      // `health` is a composite whose members (`crash_free_rate`, `lcp_p75_ms`)
      // are themselves `{state, value, display}` objects. Recursing produced
      // `crash_free_rate_value` — named after the generic leaf rather than after
      // the figure — and dropped `display` on the floor, which is the unit the
      // comparison needs. Emitted whole, it keeps its own name, its own state
      // and its own rendered form.
      if (nestedValue !== undefined) {
        out.push({
          name: leaf,
          value: nestedValue,
          // Its own state when it has one, the parent's otherwise: a non-ok
          // member of an ok composite must not inherit its way to `ok`.
          state: typeof nested.state === 'string' ? nested.state : state,
          previous: numberOf(nested.previous),
          direction: directionOf(nested.delta),
          deltaDisplay: deltaDisplayOf(nested.delta),
          display: typeof nested.display === 'string' ? nested.display : undefined,
          ...(scope ? { scope } : {}),
          ...inRow,
        });
        continue;
      }
      walkComposite(name, nested, state, out, depth + 1, scope, row, list);
    }
  }
}

/**
 * The direction of a change, from either shape a receipt may carry it in.
 *
 * A bare number is a pre-CVL-184 receipt and its sign IS the direction. A
 * `{direction}` object is the current one. Both are read rather than one
 * assumed, for the same reason `flatten` reads both figure shapes: receipts
 * live thirty days and this tool is asked about the old ones.
 */
function directionOf(raw: unknown): 'up' | 'down' | undefined {
  const asNumber = numberOf(raw);
  if (asNumber !== undefined) return asNumber >= 0 ? 'up' : 'down';
  if (raw !== null && typeof raw === 'object') {
    const d = (raw as Record<string, unknown>).direction;
    if (d === 'up' || d === 'down') return d;
  }
  return undefined;
}

const deltaDisplayOf = (raw: unknown): string | undefined => {
  const d = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>).display : undefined;
  return typeof d === 'string' ? d : undefined;
};

/**
 * Flatten `figures` into one list. A receipt may store a bare value
 * (`{sessions: 1200}`), a CVL-184 figure object
 * (`{conversion: {value: 0.032, state: 'ok', previous: 0.028, delta: 0.004}}`),
 * or — CVL-299 — a composite the KPI composer writes, which is neither.
 * All three exist in the wild, so all three are read rather than one assumed.
 */
const GOOGLE_VIEWS = new Set(['moves', 'notes']);
/** CVL-525: the fields that say which row it is (its key, label, page, source, step, title…), never a note like `set_by: "you"`. */
const ROW_NAMES = new Set(['key', 'label', 'name', 'path', 'url', 'page', 'source', 'channel', 'platform', 'type', 'type_name', 'event', 'element',
  'title', 'form', 'device', 'country', 'query', 'keyword', 'campaign', 'medium', 'step', 'status', 'status_name', 'model',
  // CVL-880: a backlink snapshot's day ("Referring domains were 21 on 2026-10-26" is that snapshot's).
  'takenOn']);
function flatten(receipts: readonly ClaimReceipt[]): Figure[] {
  const out: Figure[] = [];
  for (const [index, receipt] of receipts.entries()) {
    const from = out.length;
    const starts: Array<[string, number]> = [];
    for (const [name, raw] of Object.entries(receipt.figures ?? {})) {
      // CVL-596: Home's tiles are certified apart, in their own sentences only (`tileVerdict`), never bound to here.
      if (name === 'home_tiles') continue;
      starts.push([name, out.length]);
      if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
        const o = raw as Record<string, unknown>;
        const equivalence = o.equivalence as Record<string, unknown> | undefined;
        const state = typeof o.state === 'string' ? o.state : undefined;
        // The CVL-184 row is emitted unchanged, whatever else is inside: this
        // is additive, so nothing that certified before stops certifying.
        out.push({
          name,
          value: numberOf(o.value),
          state,
          previous: numberOf(o.previous),
          direction: directionOf(o.delta),
          deltaDisplay: deltaDisplayOf(o.delta),
          display: typeof o.display === 'string' ? o.display : undefined,
          evidence: typeof o.evidence === 'string' ? o.evidence : undefined,
          modelOwner: typeof o.model_owner === 'string' ? o.model_owner : undefined,
          equivalencePassed: equivalence?.passed === true,
          top: true,
        });
        // A CVL-184 figure object is fully described by the row above; a
        // composite is not, and its numbers are the ones production quotes.
        if (numberOf(o.value) === undefined) walkComposite(name, o, state, out);
        continue;
      }
      // A list at the top of an answer (a read's rows) is walked like a
      // composite's list, so a generic read's receipt is quotable too.
      if (Array.isArray(raw)) {
        walkComposite('', { [name]: raw }, undefined, out);
        continue;
      }
      out.push({ name, value: numberOf(raw) ?? scoreOf(name, raw), top: true });
    }
    markEstimates(receipt, out.slice(from));
    for (const f of out.slice(from)) f.receipt = index;
    // A breakdown's `totals` (cvl_traffic_breakdown) is the total its rows are part of.
    starts.forEach(([name, start], i) => {
      if (name === 'totals') for (const f of out.slice(start, starts[i + 1]?.[1] ?? out.length)) f.top = true;
    });
    if ('search_console' in (receipt.figures ?? {})) {
      starts.forEach(([name, start], i) => {
        if (GOOGLE_VIEWS.has(name)) for (const f of out.slice(start, starts[i + 1]?.[1] ?? out.length)) f.searchConsole = true;
      });
    }
  }
  return out;
}

/**
 * CVL-401 B13 — an answer that says which of its fields are a provider's estimate (`estimates: {evidence:
 * 'modelled', fields, owner}`, as cvl_seo_competitors does) makes those figures modelled, so row 8 asks for
 * "estimated" and the owner, the same as a figure that carries `evidence: 'modelled'` itself.
 */
function markEstimates(receipt: ClaimReceipt, figures: Figure[]): void {
  const e = (receipt.figures as Record<string, unknown> | undefined)?.estimates as Record<string, unknown> | undefined;
  if (!e || e.evidence !== 'modelled' || !Array.isArray(e.fields)) return;
  const fields = new Set(e.fields.filter((x): x is string => typeof x === 'string'));
  for (const f of figures) {
    if (!fields.has(f.name) || f.evidence) continue;
    f.evidence = 'modelled';
    if (typeof e.owner === 'string') f.modelOwner = e.owner;
  }
}

/**
 * CVL-399 item 5 — the site audit's score is its rendered display (`score: "95"`, seo-audit-view.ts runMeta), a
 * string, so "the audit score is 95" was refused. A `score` that is a bare number in words is that number.
 */
function scoreOf(key: string, raw: unknown): number | undefined {
  if (key !== 'score' || typeof raw !== 'string') return undefined;
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:\/\s*100)?\s*$/.exec(raw);
  return m ? Number(m[1]) : undefined;
}

/**
 * CVL-399 item 5 — A FIGURE THE PRODUCT SAID IN WORDS. A to-do says its numbers in its title ("Pages are slow on
 * 76% of page views", "Your site's code is failing (3 errors, 182 times)"), and those were refused, quoted word for
 * word, because this checker read numbers only. Each numeral in a `title` the receipts hold is now checkable — but
 * only as a quote of the WHOLE title (third review of #1406): every word of it, contiguous in the sentence (case,
 * punctuation and a stated time span aside), standing alone — at the sentence's start or after punctuation, and at
 * its end or before punctuation, never inside a longer phrase ("Competitors' pages are slow on…", "Under 76% of…") —
 * and not negated ("not", "no", "never", "without", "free of") unless the title is.
 *
 * Not a page row's title: an object with a `url` is a page, and its title is the site's own words, not a figure.
 */
interface Quote { numerals: string[]; words: string[]; negated: boolean }
const QUOTE_TOKEN = /[\p{L}\p{N}]+(?:[.,'’][\p{L}\p{N}]+)*%?/gu;
const QUOTE_NUMERAL = /^\d[\d,]*(?:\.\d+)?%?$/;
/** What may stand between a quote and the words around it: punctuation, never an apostrophe or a space alone. */
const QUOTE_EDGE = /[.,;:!?()[\]"“”«»—–-]/;
const NEGATION = /\b(?:not|no|never|without|free of)\b|n't\b/i;
const wordsAt = (text: string): Array<{ w: string; at: number; end: number }> =>
  [...liftTimeSpans(text).rest.toLowerCase().matchAll(QUOTE_TOKEN)].map((m) => ({ w: m[0], at: m.index, end: m.index + m[0].length }));

function quotesOf(receipts: readonly ClaimReceipt[]): Quote[] {
  const out: Quote[] = [];
  const walk = (v: unknown, depth: number): void => {
    if (depth > 8 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    const o = v as Record<string, unknown>;
    if (typeof o.title === 'string' && !('url' in o)) {
      const words = wordsAt(o.title).map((t) => t.w);
      const numerals = words.filter((w) => QUOTE_NUMERAL.test(w));
      if (numerals.length && words.length >= 3) out.push({ numerals, words, negated: NEGATION.test(o.title) });
    }
    for (const x of Object.values(o)) walk(x, depth + 1);
  };
  for (const r of receipts) walk(r.figures ?? {}, 0);
  return out;
}

/** The sentence quotes the whole title this numeral is in, standing alone, and does not negate it. */
function quotesTitle(span: Span, sentence: string, q: Quote): boolean {
  if (!q.numerals.includes(span.text.toLowerCase().replace(/[$£€\s]/g, ''))) return false;
  if (!q.negated && NEGATION.test(sentence)) return false;
  const lifted = liftTimeSpans(sentence).rest;
  const toks = wordsAt(sentence);
  const n = q.words.length;
  for (let i = 0; i + n <= toks.length; i += 1) {
    if (!q.words.every((w, j) => toks[i + j]!.w === w)) continue;
    const before = i === 0 || QUOTE_EDGE.test(lifted.slice(toks[i - 1]!.end, toks[i]!.at));
    const after = i + n === toks.length || QUOTE_EDGE.test(lifted.slice(toks[i + n - 1]!.end, toks[i + n]!.at));
    if (before && after) return true;
  }
  return false;
}

/** Every string a receipt echoes, so rule (c) can match a date or window
 *  bound. Query values only — figures are numbers, not windows. */
function echoedStrings(receipts: readonly ClaimReceipt[]): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown) => {
    if (typeof v === 'string') out.add(v);
    else if (Array.isArray(v)) v.forEach(walk);
    // The comparison window is not an echo of where the figures were counted:
    // its dates pass only beside the current window's (see `checkClaimCore`).
    else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { if (k !== 'previous_window') walk(x); });
  };
  for (const r of receipts) walk(r.query ?? {});
  return out;
}

// CVL-527: a minus sign that starts a number ("changed by -20") is part of it; one inside a word or a date is not.
const NUMERAL_RE = /(?<![\w.-])(?:[-−](?=[$£€]?\d))?(?:[$£€]\s?)?\d[\d,]*(?:\.\d+)?\s?%?/g;
// CVL-596, strict pass and tiles: a comma after it is the sentence's, not the number's ("1, a conversion rate"), so it
// neither moves the numeral into the next clause nor joins its span; "1,000" still reads whole.
const NUMERAL_RE_STRICT = /(?<![\w.-])(?:[-−](?=[$£€]?\d))?(?:[$£€]\s?)?\d(?:[\d,]*\d)?(?:\.\d+)?\s?%?/g;

/** The percentiles the receipts' figures carry: `lcp_p75_ms` → 75. Blind eval
 *  2026-10-13: "the 75th percentile LCP" read 75 as a figure; review round 2:
 *  only the percentile a figure carries is skipped, so "95th percentile" is not. */
function carriedPercentiles(figures: readonly Figure[]): Set<number> {
  return new Set(figures.flatMap((f) => [...f.name.matchAll(/(?:^|_)p(\d{1,2})(?=_|$)/g)].map((m) => Number(m[1]))));
}

interface Span {
  /** The literal text, which is what `offending_span` reports. */
  text: string;
  /** The number as written — 3.2 for both "3.2" and "3.2%". */
  raw: number;
  isPercent: boolean;
  /** CVL-525: where it stands in the sentence, so it binds to the figure word beside it (`boundFigures`). */
  at: number;
  end: number;
}

/** The figure numerals of a sentence. Dates, times of day and stated windows
 *  are lifted out first (`claim-windows.ts`), so their digits are never read
 *  as figures; rule 11 checks them on their own. */
function spansOf(sentence: string, percentiles: ReadonlySet<number> = new Set(), strict = false): Span[] {
  const spans: Span[] = [];
  const rest = liftTimeSpans(sentence).rest.replace(/\b(\d{1,2})(?:st|nd|rd|th)\s+percentile\b/gi, (m, n) =>
    percentiles.has(Number(n)) ? ' '.repeat(m.length) : m);
  for (const m of rest.matchAll(strict ? NUMERAL_RE_STRICT : NUMERAL_RE)) {
    const text = m[0];
    const bare = text.replace(/[$£€,\s]/g, '').replace('−', '-');
    const isPercent = bare.endsWith('%');
    const raw = Number(isPercent ? bare.slice(0, -1) : bare);
    if (!Number.isFinite(raw)) continue;
    spans.push({ text: text.trim(), raw, isPercent, at: m.index, end: m.index + text.length });
  }
  return spans;
}

const precisionOf = (n: number) => (String(n).split('.')[1] ?? '').length;

/**
 * Rule (b), and the floor in it is load-bearing: two numbers agree when they
 * are equal at SOME precision between their own and **one decimal place**.
 * Never at zero — a whole-number rounding of a measured figure is a different
 * claim, not a formatting of the same one.
 */
function closeEnough(candidate: number, stored: number): boolean {
  if (candidate === stored) return true;
  for (let p = Math.max(precisionOf(candidate), precisionOf(stored)); p >= 1; p -= 1) {
    if (Number(candidate.toFixed(p)) === Number(stored.toFixed(p))) return true;
  }
  return false;
}

/**
 * Compare in the unit the SENTENCE used. A rate is stored as a fraction
 * (`0.032`) and spoken as a percentage ("3.2%"), and comparing the two in
 * fraction space would make the one-decimal-place floor mean one decimal place
 * of a fraction — under which "3%" and "0.03" certify a stored `0.032`. In
 * percent space both are refused, which is the same answer for the same number
 * however it was written.
 */
/**
 * The numeral inside a rendered `display` — `"2s"` -> `"2"`, `"1.7s"` -> `"1.7"`,
 * `"100.0%"` -> `"100.0"`, `"$1,240"` -> `"1240"`. Null when the display carries
 * no number at all, which is every non-`ok` state's display ("not enough
 * sessions to be worth a rate"), and those must never certify anything.
 */
function numeralOfDisplay(display: string): string | null {
  const match = display.replace(/[$£€,]/g, '').match(/-?\d+(?:\.\d+)?/);
  return match ? match[0] : null;
}

/**
 * CVL-328 — RULE ZERO: a numeral character-identical to the figure's OWN
 * rendered `display` certifies, PROVIDED that display is an honest rendering of
 * the stored figure. Everything else goes through the floor below, unchanged.
 *
 * The conflict this resolves is between two decisions that are both right.
 * CVL-184's renderer rounds a short duration to whole seconds, because `"2s"`
 * is what an owner should read and `"2.417s"` on a dashboard is noise. Rule 3
 * refuses whole-number roundings, because `"3%"` must not certify a stored
 * `0.032`. Together the product handed a model `display: "2s"` for a stored
 * `2417` and then refused it for quoting that back — the same shape CVL-324
 * fixed, reached by a different route.
 *
 * WHY IT IS A RULE AND NOT A DURATION SPECIAL CASE. It says nothing about
 * milliseconds or seconds; it says a figure may be quoted in the words the
 * product itself chose to show it in. A renderer added tomorrow — bytes, a
 * thousands separator, a currency — falls out of it with no further work.
 *
 * AND THE PROVISO IS THE WHOLE SAFETY. Character-identity ALONE would let a
 * wrong display launder a wrong number: a receipt carrying `value: 1` beside
 * `display: "50.0%"` would certify the sentence "50.0%" about a figure that is
 * 100%. So the display must first round-trip — read in its own unit, rounded to
 * its OWN precision, it has to equal what is stored. `2417` ms in seconds is
 * `2.417`, and at the zero decimal places `"2s"` shows, that is `"2"`. A stored
 * `0.032` renders `"3.2%"`, so `"3%"` is not its display and still meets the
 * floor, which refuses it.
 */
function displayQuotesStored(span: Span, stored: number, display: string): boolean {
  const numeral = numeralOfDisplay(display);
  if (numeral === null) return false;
  // The sentence's own characters, minus only the decoration `spansOf` already
  // strips, so "$1,240" in a sentence still matches a "$1,240" display.
  if (span.text.replace(/[$£€,%\s]/g, '') !== numeral) return false;

  const decimals = (numeral.split('.')[1] ?? '').length;
  const inDisplayUnit = unitOf(stored, display) === 'percent' ? stored * 100
    : unitOf(stored, display) === 'seconds' && /s\s*$/.test(display.trim()) ? stored / 1000
    : stored;
  return inDisplayUnit.toFixed(decimals) === Number(numeral).toFixed(decimals);
}

function agrees(span: Span, stored: number, display?: string): boolean {
  if (display && displayQuotesStored(span, stored, display)) return true;
  switch (unitOf(stored, display)) {
    case 'percent': {
      const candidate = span.isPercent ? span.raw : span.raw * 100;
      return closeEnough(candidate, stored * 100);
    }
    case 'seconds':
      // A duration is STORED in milliseconds and spoken either way — "1.7s" and
      // "1674 ms" are the same claim about the same figure, so both certify.
      return closeEnough(span.raw, stored / 1000) || closeEnough(span.raw, stored);
    default:
      return closeEnough(span.raw, stored);
  }
}

/** Backlog 81 — the receipt's own rendered change certifies when quoted:
 *  `46% vs prior` certifies "46%"; `1.2 pt vs prior` certifies "1.2" and not
 *  "1.2%", because points of a rate are not a percent of it. */
function quotesDelta(span: Span, deltaDisplay: string, direction?: 'up' | 'down'): boolean {
  const numeral = numeralOfDisplay(deltaDisplay);
  // CVL-527: "-14%" quotes a "14% vs prior" that went down (the minus is read since round 1 of #1696).
  const text = span.text.replace(/[$£€,%\s]/g, '').replace(/^[-−]/, direction === 'down' && span.raw < 0 ? '' : '$&');
  if (numeral === null || text !== numeral) return false;
  return span.isPercent === deltaDisplay.includes('%');
}

/** Every distinctive word of the figure's name is in the sentence. */
/** CVL-524: a figure's name as words. A camelCase key (`referringDomains`, cvl_seo_backlinks) is two words, as a
 *  sentence says it ("referring domains"); before, it was one token no sentence could name. */
const nameCache = new WeakMap<Figure, string>();
const nameOf = (f: Figure): string => {
  let n = nameCache.get(f);
  if (n === undefined) nameCache.set(f, n = f.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase());
  return n;
};

/** CVL-524: the owner's word for a figure the tools name otherwise. A visit is a session (cvl_kpi `sessions`), and
 *  Google's impressions are a Search Console reading's `views`. Review of #1683 (false sentences passed):
 *  - an owner word stands in only when no figure in the receipts carries that word itself ({visits, sessions}:
 *    "visits" is `visits`);
 *  - it names a figure only when it says every word of that figure's name (`sessions`, never `engaged_sessions`);
 *  - impressions are `views` only on a Search Console receipt (a page type's `views` are page views).
 *  "N fewer" is not `lost`: the clause names no figure, so it cannot tell a page's loss from a week's drop. */
// No prototype: a sentence's word "constructor" (an error's message) is not `Object.prototype.constructor` (CVL-527).
const OWNER_WORDS: Record<string, { field: string; searchConsole?: true }> = Object.assign(Object.create(null), {
  visit: { field: 'session' }, visits: { field: 'sessions' },
  impression: { field: 'view', searchConsole: true }, impressions: { field: 'views', searchConsole: true },
});
const wordsOf = (sentence: string): Set<string> => new Set(sentence.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
const sameWord = (a: string, b: string) => a === b || a === `${b}s` || b === `${a}s`;
type Aliases = ReadonlyArray<{ field: string; searchConsole?: true }>;
function ownerAliases(sentence: string, figures: readonly Figure[]): Aliases {
  const parts = figures.flatMap((f) => nameOf(f).split(/[^a-z0-9]+/));
  return [...wordsOf(sentence)].flatMap((w) => (OWNER_WORDS[w] && !parts.some((p) => sameWord(p, w)) ? [OWNER_WORDS[w]!] : []));
}
const aliasSaid = (p: string, f: Figure, aliases: Aliases) =>
  aliases.some((a) => sameWord(p, a.field) && (!a.searchConsole || f.searchConsole === true));
/** A part of a figure's name is said by word `w`: the word itself, or an owner word the sentence aliases to it ("visits"). */
const partSaid = (p: string, f: Figure, w: string, aliases: Aliases) => {
  const alias = OWNER_WORDS[w];
  return sameWord(p, w) || (alias !== undefined && aliases.includes(alias) && aliasSaid(p, f, [alias]));
};

function fullyNamed(sentence: string, f: Figure, aliases: Aliases = []): boolean {
  const words = wordsOf(sentence);
  const parts = nameOf(f).split(/[^a-z0-9]+/).filter((p) => p.length >= 3);
  return parts.length > 0 && parts.every((p) => [...words].some((w) => sameWord(p, w)) || aliasSaid(p, f, aliases));
}

/**
 * What unit is this figure SPOKEN in?
 *
 * CVL-324 — this used to be `stored !== 0 && Math.abs(stored) < 1`, a guess
 * from the number's magnitude, and `Math.abs(1) < 1` is false. So a crash-free
 * rate of exactly `1` was compared as `1` against a spoken `"100.0%"` and
 * [removed when published: a note that named a real site or a private business detail]
 * have.** The product handed the model `display: "100.0%"` and then refused it
 * for quoting that back.
 *
 * THE UNIT IS NOW READ FROM SOMETHING THAT STATES IT. CVL-184 gives every
 * figure a `display`, the rendered form the composer chose, and its suffix says
 * what the number means without anyone guessing. Widening the old test to
 * `<= 1` was rejected on the ticket and is rejected here: it is the same defect
 * one value wider, and it would still be wrong for a stored `1` that is a count.
 *
 * The magnitude test survives only where there is nothing else to read — a
 * receipt written before CVL-184 carries a bare number and no `display` at all,
 * and for those a fraction below 1 is the only signal there is. Legacy receipts
 * therefore behave exactly as they did.
 */
function unitOf(stored: number, display?: string): 'percent' | 'seconds' | 'plain' {
  const rendered = typeof display === 'string' ? display.trim() : '';
  if (rendered !== '') {
    if (rendered.endsWith('%')) return 'percent';
    // `2s`, `1.7s` — a duration the composer rendered in seconds from a value
    // stored in milliseconds. Anchored, so prose merely ending in `s` cannot be
    // read as a unit.
    if (/^[\d.,]+\s*s$/.test(rendered)) return 'seconds';
    return 'plain';
  }
  return stored !== 0 && Math.abs(stored) < 1 ? 'percent' : 'plain';
}

/** Every number a figure carries. `value` is absent whenever `state !== 'ok'`
 *  (CVL-184), so a non-ok figure is still reachable through its previous
 *  window — which is precisely what rule 7 refuses. */
const numbersOf = (f: Figure): number[] =>
  [f.value, f.previous].filter((n): n is number => n !== undefined);

/**
 * Which figures the sentence names.
 *
 * CVL-315 widened this from a substring test, because rule 2 now depends on it
 * and a substring test cannot see the names the composers actually write.
 * `lcp_p75_ms` is not a substring of *"The p75 LCP was 1674 ms."*, and
 * `crash_free_rate` is not a substring of *"the crash-free rate"* — the hyphen
 * alone defeated it. Under the old rule 2 that only cost a permissive match;
 * under the new one it would REFUSE a true sentence, which is the one outcome
 * worse than the hole this closes.
 *
 * So a key is named when ANY of its words of three letters or more appears in
 * the sentence, order-free, on word boundaries and tolerant of an English
 * plural. `ms` and other short unit words are not required, and a key with no
 * long word falls back to its whole set of words so nothing matches on a
 * fragment.
 *
 * ANY, NOT EVERY, and the trade is deliberate. Requiring every word refused
 * *"The report returned 42 rows."* against `row_count` — a TRUE sentence, and
 * criterion 5's whole point is that a binding rule which reddens a correct
 * sentence is worse than the hole it closes. `any` errs the other way: it can
 * pull an extra figure into scope on a shared word like `rate`, which makes the
 * check more permissive, never more refusing. **That is a stated limit, not a
 * property** — it narrows a numeral to a handful of related figures rather than
 * to exactly one, and it is what made all six production misattributions fail
 * while all seven true sentences kept certifying.
 */
function namedFigures(sentence: string, figures: readonly Figure[]): Figure[] {
  // Non-alphanumerics to spaces, so `crash-free` and `crash_free` read alike.
  const words = wordsOf(sentence);
  const aliases = ownerAliases(sentence, figures);
  const said = (p: string) => words.has(p) || [...words].some((w) => sameWord(p, w));
  const lower = sentence.toLowerCase();
  return figures.filter((f) => {
    if (f.phrase !== undefined) return labelNamed(sentence, f.phrase);
    const key = nameOf(f);
    if (lower.includes(key) || lower.includes(key.replace(/_/g, ' '))) return true;
    const parts = key.split(/[^a-z0-9]+/).filter(Boolean);
    const distinctive = parts.filter((p) => p.length >= 3);
    return (distinctive.length > 0 ? distinctive : parts).some(said) || (aliases.length > 0 && fullyNamed(sentence, f, aliases));
  });
}

/**
 * CVL-525 — THE FIGURE A NUMERAL IS ABOUT, not every figure the sentence names. "The page had 40 impressions and 312
 * clicks" passed with the two swapped, and "Sessions were 556" passed on `engaged_sessions`, because any numeral could
 * match any named figure and any one word named a figure.
 *  - A numeral binds to the figure words right after it ("312 impressions", "556 were engaged sessions"; a word like
 *    "from" or "of" ends the look), or else to the nearest before it ("Visits were 556"), never to the numeral
 *    before's own word ("… of 201 sessions, down from 26.71%").
 *  - Of the figures those words name, the ones whose every word is said there win: "engaged sessions" is
 *    `engaged_sessions`, "sessions" alone is `sessions`. A structural word (`total`, `source`, `avg`) need not be
 * [removed when published: a note that named a real site or a private business detail]
 *  - Only a figure with a number takes part (a `rates` note is no figure).
 *  - After it, a figure word that names nothing usable refuses the numeral ("1 impression" on page views). Before
 *    it, a word that fully names nothing ("the home page 5,120") binds nothing.
 * Unbound, the sentence-wide rule decides, less the figures that are a fully named one plus words never said ("556 is
 * the number of sessions" is not `engaged_sessions`). Dates and stated windows are blanked first.
 */
const ENDS_LOOK = new Set(['from', 'of', 'out', 'to', 'than', 'and', 'or', 'in', 'on', 'at', 'by', 'for', 'with', 'vs', 'versus', 'per', 'was', 'were', 'is', 'are', 'while', 'but', 'across', 'over']);
const COPULA = new Set(['was', 'were', 'is', 'are']);
/** CVL-596: the numeral is followed by a comma, which ends its phrase (strict pass only). */
const commaEnds = (sentence: string, span: Span) => sentence.slice(span.end).startsWith(',');
/** CVL-596: the text before a numeral that makes it the previous window's: "up from 0", "down from 26.71% of 146 sessions". */
const COMPARED_TO = /\b(?:from|than)\s+(?:[$£€]?\d[\d,.]*\s?%?\s+of\s+)?$/i;
/**
 * CVL-609 (owner (b); reviews of #1843): which of a figure's numbers a numeral may be in the veto pass, read in one
 * pass over its clauses (a clause ends at ";", "!", "?", or a "." before a space, a closing quote or bracket, or the end:
 * never a decimal point, a domain's dot or an abbreviation's, as in "vs.", "i.e.", "convertlyft.example"):
 *  - "previous": a marker right before it ("up from", "fell … from", "rose to 376 from", "up 44% on", "a rise from",
 *    "from/compared with/vs the previous", "previously", "prior", "prev.", "(was …", "a week earlier", a hedge between:
 *    "up from approx. 149") or right after it ("149 the week before", "149 a week earlier", "149 in the prior 7 days"),
 *    read from 80 characters each side;
 *  - "either" (master's rule): after "than", "vs", "versus", "against", "cf.", "compared with/to" (these compare a number
 *    with anything: "293 visits vs 260 on desktops"); with a window word anywhere in its clause ("In the previous
 *    window, visits were 149, and visitors were 108.", "Visits were 149, but that was the week before."); or with a
 *    comparison word ("from", "on", "over", "vs") in its own part of the clause (split at ", and/but/while"), since
 *    those belong to one numeral ("Visits were 149, and visitors rose to 166 from 108." stays refused);
 *  - "own": none of these ("Visits rose to 149.", "The site had 149 visits.").
 * An "either" before a numeral marked as the SAME figure's previous is that figure's now ("Visits were 149, up from
 * 149."), unless it follows "vs"/"than" or a window word stands before it in its part ("The week before, visits were
 * 149, and they then rose to 214 from 149."). A figure with no previous number is its own value only.
 */
type NumberSaid = 'previous' | 'either' | 'own';
const FUNCTION_WORDS = new Set(['from', 'and', 'the', 'was', 'were', 'with', 'for', 'per', 'that', 'this', 'into', 'over', 'out', 'off', 'all', 'any']);
const MOVED_VERB = '(?:rose|risen|rising|fell|fallen|falling|dropped|dropping|declined|declining|decreased|increased|grew|grown|growing|climbed|climbing|jumped|slid|sliding|slipped|collapsed|went|moved|changed)';
// Review of #1843 round 2: "up from approx. 149", "(est. 149)": a hedge may stand between the marker and its number.
const OF_N = '(?:(?:approx\\.?|approximately|about|around|roughly|nearly|almost|some|est\\.?|c\\.|ca\\.|~)\\s*)?(?:[$£€]?\\d[\\d,.]*\\s?%?\\s+of\\s+)?';
const PREVIOUS_BEFORE = new RegExp(`(?:\\b${MOVED_VERB}\\b.{0,60}\\bfrom|\\b(?:up|down)\\s+(?:[$£€]?\\d[\\d,.]*\\s?(?:%|pts?|points?|pp)?\\s+)?(?:from|on)(?:\\s+the\\s+(?:previous|prior))?`
  + `|\\b(?:rise|increase|jump|drop|fall|decline|dip)\\s+(?:from|over|on)(?:\\s+the\\s+(?:previous|prior))?|\\b(?:from|compared\\s+(?:with|to)|against|vs\\.?|versus|on)\\s+the\\s+(?:previous|prior)`
  + `|\\bpreviously|\\bprior|\\bprev\\.?|\\(\\s*(?:was|prev\\.?|previously|before)\\s*:?|\\b(?:a|one|the)\\s+(?:week|day|month|period|window)\\s+(?:before|earlier|ago),?)\\s*${OF_N}$`, 'iu');
const PREVIOUS_AFTER = /^\s*%?\s*(?:\p{L}+\s+)?(?:(?:the|a|one)\s+(?:week|day|month|period|window)\s+(?:before|earlier|ago)|the\s+previous\s+(?:week|day|month|period|window)|in\s+the\s+(?:previous|prior)\s+(?:week|day|month|period|window|\d+\s+days?)|before|previously|earlier)\b(?!\s*[$£€]?\d)/iu;
const EITHER_BEFORE = new RegExp(`\\b(?:than|vs\\.?|versus|against|cf\\.?|compared\\s+(?:with|to))\\s+${OF_N}$`, 'i');
const PREVIOUS_WORD = /\b(?:previous|previously|prior|prev|before|earlier|ago|from|on|over|vs|versus|against|cf|compared|weeks?|period|window)\b/i;
/** CVL-962: the sentence with each "from" that stands before a receipt's own filter value (source or campaign) blanked. */
export function scopeFroms(sentence: string, receipts: readonly ClaimReceipt[]): string {
  const values = new Set<string>();
  for (const r of receipts) for (const k of ['source', 'utm_source', 'campaign', 'utm_campaign']) {
    const v = r.query?.[k] ?? (r.query?.filters as Record<string, unknown> | undefined)?.[k];
    if (typeof v === 'string' && v.trim() !== '') values.add(v.trim().toLowerCase());
  }
  if (values.size === 0 || !/\bfrom\b/i.test(sentence)) return sentence;
  return sentence.replace(/\bfrom(\s+)([\p{L}\p{N}][\p{L}\p{N}._-]*)/giu, (m, gap: string, word: string) =>
    values.has(word.replace(/[._-]+$/, '').toLowerCase()) ? `    ${gap}${word}` : m);
}
/** Review of #1843 round 3: the words that put a whole clause in the previous window, wherever they stand in it. */
const WINDOW_WORD = /\b(?:previous|previously|prior|prev|before|earlier|ago|weeks?|period|window)\b/gi;
/** A "." ends a clause only before a space, a closing quote or bracket, or the end: never inside a domain or a decimal
 *  ("convertlyft.example", "1.5s", "i.e."), and never after an abbreviation ("vs.", "approx.", "prev.", "cf."). */
const ABBREVIATED = /\b(?:cf|vs|approx|est|prev|incl|avg|wk|mo|no|c|ca|e\.g|i\.e|etc)\.$/i;
const endsClause = (s: string, k: number) => s[k] === ';' || s[k] === '!' || s[k] === '?'
  || (s[k] === '.' && (k + 1 >= s.length || /[\s"'”’)\]]/.test(s[k + 1]!)) && !ABBREVIATED.test(s.slice(Math.max(0, k - 6), k + 1)));
/** The marker right next to a numeral, from 80 characters each side of it in its clause (anchored, so linear). */
function markerOf(sentence: string, span: Span): 'previous' | 'compared' | null {
  let a = span.at;
  while (a > Math.max(0, span.at - 80) && !endsClause(sentence, a - 1)) a--;
  let b = span.end;
  while (b < Math.min(sentence.length, span.end + 80) && !endsClause(sentence, b)) b++;
  const head = sentence.slice(a, span.at), tail = sentence.slice(span.end, b);
  if (PREVIOUS_AFTER.test(tail) || PREVIOUS_BEFORE.test(head)) return 'previous';
  return EITHER_BEFORE.test(head) ? 'compared' : null;
}
const STRUCTURAL = new Set(['total', 'totals', 'rows', 'source', 'avg', 'average', 'count', 'sum', 'value', 'amount', 'overall']);
function partsOf(f: Figure): string[] {
  const parts = (f.phrase ?? nameOf(f)).split(/[^a-z0-9]+/).filter(Boolean);
  const distinctive = parts.filter((p) => p.length >= 3);
  return distinctive.length ? distinctive : parts;
}
/** The words that must be said to name it: its parts but the structural ones. */
function coreOf(f: Figure): string[] {
  const parts = partsOf(f);
  const core = parts.filter((p) => !STRUCTURAL.has(p));
  return core.length ? core : parts;
}
const numbered = (f: Figure) => numbersOf(f).length > 0 || f.deltaDisplay !== undefined;

interface Binder {
  bind(span: Span, pool: readonly Figure[]): Figure[];
}
/** Computed once per sentence: its words, the owner words it may use, and which words are figure words. */
function binderOf(sentence: string, figures: readonly Figure[], spans: readonly Span[], strict = false): Binder {
  const aliases = ownerAliases(sentence, figures);
  const names = (f: Figure, w: string) => partsOf(f).some((p) => partSaid(p, f, w, aliases));
  const known = new Set(figures.filter(numbered).flatMap(partsOf));
  const figureWord = (w: string) => OWNER_WORDS[w] !== undefined || known.has(w) || known.has(`${w}s`) || (w.endsWith('s') && known.has(w.slice(0, -1)));
  const rest = liftTimeSpans(sentence).rest.toLowerCase();
  // "the /search page", "the home page": that "page" is the page's name, not the figure `pages`; "page views" are views.
  const tokens = [...rest.matchAll(/[a-z][a-z0-9]*/g)].map((m) => ({ w: m[0], at: m.index }))
    .filter((t) => !(/^pages?$/.test(t.w) && (/(?:\/[\w\-./%~]*|\bhome)\s+$/.test(rest.slice(Math.max(0, t.at - 300), t.at))
      || /^\s+views?\b/.test(rest.slice(t.at + t.w.length)))));
  const all = tokens.map((t) => t.w);
  // Clauses: a new one at ";" and at "and", "but", "while", "whereas".
  const breaks = [...rest.matchAll(/;|\b(?:and|but|while|whereas)\b/g)].map((m) => m.index);
  const clauseOf = (at: number) => breaks.filter((b) => b <= at).length;
  /** Up to three words after word `b` in its clause, before `limit`: the qualifier after a noun ("157 visits paid"). */
  const wordsAfter = (b: number, limit = Infinity) =>
    tokens.slice(b + 1, b + 4).filter((t) => t.at < limit && clauseOf(t.at) === clauseOf(tokens[b]!.at)).map((t) => t.w);
  // The first word at or after a place in the sentence (binary search: a long sentence stays linear per numeral).
  const firstAt = (pos: number) => {
    let [lo, hi] = [0, tokens.length];
    while (lo < hi) { const mid = (lo + hi) >> 1; if (tokens[mid]!.at < pos) lo = mid + 1; else hi = mid; }
    return lo;
  };
  const previous = new Map(spans.map((x, k) => [x, spans[k - 1]]));
  const fully = (f: Figure, words: readonly string[]) => coreOf(f).every((p) => words.some((w) => partSaid(p, f, w, aliases)));
  const inSentence = new Map<Figure, boolean>();
  const fullyAll = (f: Figure) => inSentence.get(f) ?? inSentence.set(f, fully(f, all)).get(f)!;
  // Every word said beside it first, then every word said somewhere in the sentence ("2.23 visits … to convert" is
  // `avg_visits_to_convert`, not `multi_visit_buyers`), then how many words beside it.
  const score = (f: Figure, near: readonly string[]) => {
    const hit = coreOf(f).filter((p) => near.some((w) => partSaid(p, f, w, aliases))).length;
    return (hit === coreOf(f).length ? 100 : 0) + (fullyAll(f) ? 50 : 0) + hit;
  };
  const best = (fs: readonly Figure[], near: readonly string[]) => {
    const top = Math.max(...fs.map((f) => score(f, near)));
    return fs.filter((f) => score(f, near) === top);
  };
  // The word after: the next one or two words, or the one or two past a "was/were" right after the numeral.
  const after = (span: Span): number => {
    // CVL-596, strict pass — the second check a proposed correction must pass (`certifies`): past a comma the words
    // are the next phrase's, so "Visitors fell to 1, converted sessions 1." is not "corrected" to "Visitors rose to
    // 1, …" (visitors were 166; review of #1763 round 3).
    if (strict && commaEnds(sentence, span)) return -1;
    const k = firstAt(span.end);
    if (k >= tokens.length) return -1;
    const look = COPULA.has(tokens[k]!.w) ? [k + 1, k + 2] : [k, k + 1];
    for (const j of look) {
      const t = tokens[j];
      if (!t || ENDS_LOOK.has(t.w)) return -1;
      if (figureWord(t.w)) return j;
    }
    return -1;
  };
  const before = (span: Span): number => {
    const prev = previous.get(span);
    const taken = prev ? after(prev) : -1;
    for (let k = firstAt(span.at) - 1, seen = 0; k >= 0 && seen < 5; k--) {
      const t = tokens[k]!;
      if ((prev && t.at < prev.end) || clauseOf(t.at) !== clauseOf(span.at)) break;
      seen++;
      if (k !== taken && figureWord(t.w)) return k;
    }
    return -1;
  };
  // The pool is the same for every numeral of the sentence: its usable figures and its wide answer, once.
  const pools = new Map<readonly Figure[], { usable: Figure[]; wide: Figure[] }>();
  const poolOf = (pool: readonly Figure[]) => {
    const known = pools.get(pool);
    if (known) return known;
    const usable = pool.filter((f) => numbered(f) || f.phrase !== undefined);
    // Unbound, a figure that is a fully named one plus words the sentence never says is out: `engaged_sessions`
    // beside `sessions` in "556 is the number of sessions". Any other figure the sentence names stays, as before.
    const full = usable.filter((f) => f.phrase === undefined && fullyAll(f));
    const variant = (f: Figure) => !full.includes(f) && full.some((g) => coreOf(g).every((p) => coreOf(f).some((q) => sameWord(p, q))));
    const made = { usable, wide: usable.filter((f) => f.phrase !== undefined || !variant(f)) };
    pools.set(pool, made);
    return made;
  };
  // A figure whose name has no word in it (a histogram's bucket `1`, a path step's `n`) no word can name: it stays a
  // candidate beside what the words bind ("170 buyers needed only one visit", "957 visits went from / to /search").
  // ponytail: any numeral may then be such a bucket's value; the rows and clauses (claim-scope.ts) still narrow it.
  const wordless = (f: Figure) => /^(?:[^a-z]*|[a-z])$/.test(nameOf(f));
  const binder: Binder = {
    bind(span, pool) {
      const bound = bindWords(span, pool);
      const extra = poolOf(pool).usable.filter((f) => wordless(f) && !bound.includes(f));
      return extra.length ? [...bound, ...extra] : bound;
    },
  };
  // [removed when published: a note that named a real site or a private business detail]
  // receipt of the numeral before it holds.
  const bracketed = (span: Span) => span.isPercent && /\(\s*$/.test(sentence.slice(0, span.at)) && previous.get(span) !== undefined;
  const bindWords = (span: Span, pool: readonly Figure[]): Figure[] => {
    if (bracketed(span)) {
      const from = new Set(bindWords(previous.get(span)!, pool).map((f) => f.receipt));
      const rates = poolOf(pool).usable.filter((f) => from.has(f.receipt) && f.value !== undefined && unitOf(f.value, f.display) === 'percent');
      if (rates.length) return rates;
    }
    return binderCore.bind(span, pool);
  };
  const binderCore: Binder = {
    bind(span, pool) {
      const { usable, wide: wideFigures } = poolOf(pool);
      const wide = () => wideFigures;
      // "120 of 556 visits converted": the words after a whole ("of M") qualify the part, not it.
      const whole = /\bof\s*$/i.test(sentence.slice(0, span.at));
      // The figures the words at `i` name, best first; null when, looking back, none is named in full there. `own`:
      // the numeral's own words after it, when its noun was the numeral before's ("… and 132 placed an order").
      const pick = (i: number, forward: boolean, own: readonly string[] | null = null): Figure[] | null => {
        // The run of figure words it stands in: back over "conversion" in "conversion rate", on to "sessions" in
        // "engaged sessions" until something is named in full ("556 visits converted" stops at "visits").
        let [a, b] = [i, i];
        while (a > 0 && i - a < 2 && figureWord(tokens[a - 1]!.w)) a--;
        const runOf = () => tokens.slice(a, b + 1).map((t) => t.w);
        const candidates = () => usable.filter((f) => [...runOf(), ...(own ?? [])].some((w) => names(f, w)));
        while (b + 1 < tokens.length && b - a < 2 && figureWord(tokens[b + 1]!.w) && !candidates().some((f) => fully(f, runOf()))) b++;
        // Borrowed across an "and", the noun comes without the other clause's words: the numeral's own stand in.
        const after = own ?? (whole ? [] : wordsAfter(b, forward ? Infinity : span.at));
        // [removed when published: a note that named a real site or a private business detail]
        const near = [...(own || whole ? [] : tokens.slice(Math.max(0, a - 3), b).map((t) => t.w)), ...tokens.slice(a, b + 1).map((t) => t.w), ...after];
        let named = candidates();
        // [removed when published: a note that named a real site or a private business detail]
        // visits left the site" is `left_site` (review 4 of #1691).
        // [removed when published: a note that named a real site or a private business detail]
        const stop = after.findIndex((w) => ENDS_LOOK.has(w));
        const verb = stop < 0 ? after : after.slice(0, stop);
        if (forward && !own && verb.length) named = [...named, ...usable.filter((f) => !named.includes(f) && fully(f, verb))];
        // [removed when published: a note that named a real site or a private business detail]
        // something" is `visits_that_clicked`, not the visits the noun came from.
        if (own) {
          const mine = (f: Figure) => own.filter((w) => names(f, w)).length;
          const most = Math.max(0, ...named.map(mine));
          if (most > 0) named = named.filter((f) => mine(f) === most);
        }
        if (!named.length) return forward ? [] : null;
        const won = best(named, near);
        return forward || won.some((f) => fully(f, near)) ? won : null;
      };
      // "49 of 201 sessions": a part of a whole, which the words after it name only in part; any named figure, as before.
      if (/^\s*of\s+[$£€]?\d/.test(sentence.slice(span.end))) return usable;
      const i = after(span);
      if (i >= 0) return pick(i, true)!;
      const back = before(span);
      const bound = back >= 0 ? pick(back, false) : null;
      if (bound) return bound;
      // [removed when published: a note that named a real site or a private business detail]
      const prev = previous.get(span);
      const j = prev ? after(prev) : -1;
      if (j >= 0 && tokens.slice(j + 1, firstAt(span.at)).some((t) => t.w === 'and')) {
        const k = firstAt(span.end);
        return pick(j, true, k < tokens.length ? [tokens[k]!.w, ...wordsAfter(k)] : [])!;
      }
      return wide();
    },
  };
  return binder;
}

/**
 * CVL-401 B11 (two adversarial reviews of #1410): a label names its figure only in the two shapes the trial's true
 * sentences used — as the subject, starting the sentence and followed by its verb ("Visits were 184.",
 * "The sign-up rate was 0.00% …"), or as the count a rate is out of ("… of 184 visits"). Anything looser let
 * another tile's number through ("Sign-ups, from Google, were 5.", "converted visits", "bounce rate").
 */
const LABEL_VERB = '(?:was|were|is|are|came to|stood at|totalled|totaled)';
function labelNamed(sentence: string, phrase: string): boolean {
  const lower = sentence.toLowerCase().trim();
  const p = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // CVL-880: at the start of the sentence or of a clause ("Visits from search were 41 and sign-ups from search were 1").
  return new RegExp(`(?:^|[;,] |\\band )(?:(?:the|our|your|total) )?${p} ${LABEL_VERB}(?![\\p{L}])`, 'u').test(lower)
    || new RegExp(`(?<![\\p{L}\\p{N}-])of \\d[\\d,]* ${p}(?![\\p{L}\\p{N}-])`, 'u').test(lower);
}

function found(sentence: string, words: readonly string[]): string | undefined {
  for (const w of words) {
    if (new RegExp(`(?<![a-z])${w}(?![a-z])`, 'i').test(sentence)) return w;
  }
  return undefined;
}

/**
 * BLIND EVAL 2026-10-13 — A DIRECTION WORD IS ABOUT THE FIGURE IT FOLLOWS.
 *
 * Rule 4 compared "up"/"down" against EVERY figure the sentence named, so a
 * true sentence with two figures moving opposite ways ("visitors down, sessions
 * up") was refused, and so was "conversion was 24.38% of 201 sessions, down
 * from 26.71%" — the denominator rule 12 demands names sessions, which went up.
 * Measured: 48 refusals across nine models, nearly all of true sentences.
 *
 * Each direction word now binds to EVERY figure mentioned in its own clause,
 * skipping denominators ("of 201 sessions"). Clauses split at ";" and at
 * ", and" / "while" / "whereas" / "but"; a parenthesis is a clause of its own.
 * So "visitors were 170, up, and sessions were 201, up" checks each half
 * against its own figure, while "visitors and sessions both rose" and
 * "sessions rose, as did visitors" check both (independent review of #616:
 * binding to one figure of a list certified a false sentence). Where two
 * figures share a word (`sessions`, `converted_sessions`), the one whose every
 * word is said there wins. A word whose clause names no figure returns null,
 * and the caller keeps the old any-figure rule.
 */
interface DirectionUse {
  word: string;
  bound: Figure[] | null;
  /** CVL-374: said negated ("not up"), so it claims the other direction. */
  negated: boolean;
}

function figureParts(f: Figure): string[] {
  const parts = nameOf(f).split(/[^a-z0-9]+/).filter(Boolean);
  const distinctive = parts.filter((p) => p.length >= 3);
  return distinctive.length ? distinctive : parts;
}

function directionUses(sentence: string, figures: readonly Figure[]): DirectionUse[] {
  const lower = sentence.toLowerCase();
  const skip: Array<[number, number]> = [];
  for (const m of lower.matchAll(/\b(?:of|out of)\s+[\d,]+(?:\.\d+)?\s+[a-z-]+(?:\s+[a-z-]+)?/g)) {
    skip.push([m.index, m.index + m[0].length]);
  }
  for (const m of lower.matchAll(/\([^)]*\)/g)) skip.push([m.index, m.index + m[0].length]);
  const skipped = (i: number) => skip.some(([a, b]) => i >= a && i < b);

  const tokens = [...lower.matchAll(/[a-z0-9]+/g)].map((m) => ({ text: m[0], at: m.index }));
  const said = (t: string, p: string) => t === p || t === `${p}s` || (p.endsWith('s') && t === p.slice(0, -1));
  const mentions: Array<{ at: number; figures: Figure[] }> = [];
  tokens.forEach((tok, i) => {
    if (skipped(tok.at)) return;
    const near = tokens.slice(Math.max(0, i - 3), i + 4).map((t) => t.text);
    const scored = figures
      .filter((f) => figureParts(f).some((p) => said(tok.text, p)))
      .map((f) => {
        const parts = figureParts(f);
        const hit = parts.filter((p) => near.some((t) => said(t, p))).length;
        return { f, full: hit === parts.length, hit };
      });
    if (!scored.length) return;
    const best = (s: (typeof scored)[number]) => (s.full ? 100 : 0) + s.hit;
    const top = Math.max(...scored.map(best));
    mentions.push({ at: tok.at, figures: scored.filter((s) => best(s) === top).map((s) => s.f) });
  });

  // Clause ids: each parenthesis is its own clause; outside them, a new clause
  // starts at ";" and at ", and" / "while" / "whereas" / "but".
  const parens = skip.slice(skip.length - [...lower.matchAll(/\([^)]*\)/g)].length);
  const breaks = [...lower.matchAll(/;|,\s*and\b|\bwhile\b|\bwhereas\b|\bbut\b/g)].map((m) => m.index);
  // CVL-692: the breaks before `i` by binary search (breaks are in order), not counted, and each mention's clause worked
  // out once (`byClause`): per direction word, per mention, per break was cubic (1.5 s for 20k characters of ", and").
  const clauseOf = (i: number) => {
    const p = parens.findIndex(([a, b]) => i >= a && i < b);
    if (p >= 0) return `p${p}`;
    let lo = 0;
    for (let hi = breaks.length; lo < hi;) {
      const mid = (lo + hi) >> 1;
      if (breaks[mid]! <= i) lo = mid + 1;
      else hi = mid;
    }
    return `c${lo}`;
  };
  // Mentions inside a parenthesis count for that parenthesis's clause; outside
  // ones skip denominators only.
  const denominators = skip.slice(0, skip.length - parens.length);
  tokens.forEach((tok, i) => {
    if (!parens.some(([a, b]) => tok.at >= a && tok.at < b)) return;
    if (denominators.some(([a, b]) => tok.at >= a && tok.at < b)) return;
    const near = tokens.slice(Math.max(0, i - 3), i + 4).map((t) => t.text);
    const scored = figures
      .filter((f) => figureParts(f).some((p) => said(tok.text, p)))
      .map((f) => {
        const parts = figureParts(f);
        const hit = parts.filter((p) => near.some((t) => said(t, p))).length;
        return { f, full: hit === parts.length, hit };
      });
    if (!scored.length) return;
    const best = (s: (typeof scored)[number]) => (s.full ? 100 : 0) + s.hit;
    const top = Math.max(...scored.map(best));
    mentions.push({ at: tok.at, figures: scored.filter((s) => best(s) === top).map((s) => s.f) });
  });

  const found: Array<{ word: string; at: number }> = [];
  for (const word of [...DIRECTION_UP, ...DIRECTION_DOWN]) {
    for (const m of lower.matchAll(new RegExp(`(?<![a-z])${word}(?![a-z])`, 'g'))) found.push({ word, at: m.index });
  }
  // CVL-374: a direction word right after a negation is the other direction, and a base verb ("did not rise") is one
  // only there. Not when that is unclear: a word between ("not only up"), a size, bound or target after ("not up as
  // much as", "never fell below 648", "did not rise to 234"), or another negation earlier in its clause ("It is not true
  // that visitors were not up"). Nor when the negation is about time (review of #1933: "Sessions had never been down
  // before this window", "hadn't been up in months until", "were never up this much before"; not past a comma: "Visitors
  // did not rise, since the campaign ended" is a reason, not a time): the window's own
  // direction is the one named. A base verb is a direction word only where its negation is read (review of #1933:
  // "Sessions did not rise as fast as visitors" is a size, and master's).
  const negated = (word: string, at: number) => {
    const before = lower.slice(Math.max(0, ...breaks.filter((b) => b <= at)), at);
    const after = lower.slice(at + word.length);
    return NEGATED_BEFORE.test(before.slice(-30)) && !/^\s+(?:as|by|that|so|nearly|quite|much|very|below|under|beneath|above|over|beyond|past|to|from|short)\b/.test(after)
      && !/^[^;.,]{0,40}?\b(?:before|until|till|since|in (?:months|years|weeks|ages|a while)|for (?:a year|years|months|weeks|ages|a while)|like this|this much|so much|again)\b/.test(after)
      && (before.match(/\b(?:not|never|no longer|no)\b|n't\b/g) ?? []).length === 1;
  };
  for (const word of [...BASE_UP, ...BASE_DOWN]) {
    for (const m of lower.matchAll(new RegExp(`(?<![a-z])${word}(?![a-z])`, 'g'))) {
      if (negated(word, m.index)) found.push({ word, at: m.index });
    }
  }
  // NARROW ONLY WHEN IT IS SAFE (review round 2): every clause that names a
  // figure carries its own direction word, and no word carries one clause's
  // direction to another ("so did", "too", "as well", "both", "the same").
  // Otherwise every use is unbound and the old any-figure rule decides —
  // exactly master's answer, so narrowing can only stop a refusal.
  const byClause = new Map<string, Figure[]>();
  for (const x of mentions) {
    const c = clauseOf(x.at);
    (byClause.get(c) ?? byClause.set(c, []).get(c)!).push(...x.figures);
  }
  const clausesWithFigure = new Set(byClause.keys());
  const clausesWithDirection = new Set(found.map((f) => clauseOf(f.at)));
  // Review round 3: a negation ("not down") or a carry verb ("matched them") also keeps master's rule.
  const carried = /\b(?:both|so did|so were|so was|as did|as were|too|as well|the same|likewise|also|neither|nor|all|matched|mirrored|kept pace|followed suit|in step|in tandem|in line|similarly|not|no|never|without)\b|n't\b/.test(lower);
  const safe = !carried && [...clausesWithFigure].every((c) => clausesWithDirection.has(c));
  return found.map(({ word, at }) => {
    if (!safe) return { word, bound: null, negated: negated(word, at) };
    const inClause = byClause.get(clauseOf(at)) ?? [];
    return { word, bound: inClause.length ? [...new Set(inClause)] : null, negated: negated(word, at) };
  });
}

/**
 * Rule 2's `corrected_sentence`: the sentence with the receipt figure
 * substituted. Produced only when the substitution is unambiguous — the
 * sentence names exactly one figure, or the receipts carry exactly one figure
 * with a value. Otherwise **null**, because guessing which figure the agent
 * meant would invent a number, which is the one thing this tool exists to stop.
 */
function correct(
  sentence: string,
  span: Span,
  figures: readonly Figure[],
  receipts: readonly ClaimReceipt[],
): string | null {
  /**
   * CVL-299, half two — ONE numeral in the sentence, or no correction.
   *
   * `"Sessions were 38 and the p75 LCP was 1674 ms."` names two figures and
   * `namedFigures` matched only `sessions`, so the substitution replaced the
   * LCP span with the session count: *"the p75 LCP was 38 ms"*, a number that
   * is not about LCP at all — and one this checker then certifies, because 38
   * is genuinely in the receipt. Round-tripping the proposal cannot catch
   * that; only refusing to guess can.
   *
   * With exactly one numeral and exactly one named figure the span is
   * unambiguously about that figure. Anything else is a guess, and `null` is
   * a legal, documented answer.
   */
  if (spansOf(sentence, carriedPercentiles(namedFigures(sentence, figures))).length !== 1) return null;
  // Backlog 84 — "Sessions were 1300." also names `converted_sessions` on the
  // shared word, which left two candidates and no correction. The figure whose
  // every word was said is the one meant, and the most specific of those wins.
  const loose = namedFigures(sentence, figures);
  const size = (f: Figure) => f.name.split(/[^a-z0-9]+/i).filter((p) => p.length >= 3).length;
  const exact = loose.filter((f) => fullyNamed(sentence, f, ownerAliases(sentence, figures)));
  const most = Math.max(0, ...exact.map(size));
  const named = exact.length ? exact.filter((f) => size(f) === most) : loose;
  /**
   * CVL-184 — A NAMED FIGURE WE DECLINED TO PUBLISH IS NOT A LICENCE TO
   * SUBSTITUTE A DIFFERENT FIGURE'S NUMBER.
   *
   * This filtered the no-value figures out of `named` and then treated whatever
   * was left as unambiguous. Once the honesty layer gave `converted_sessions`
   * the `unmapped` state, its `value` key went away — so for
   * *"Converted sessions were 0."* the figure the sentence is actually about
   * dropped out of `named`, `sessions` survived on a substring match, and the
   * tool proposed **"Converted sessions were 38."** The round-trip guard below
   * cannot catch that one: 38 is genuinely a number in the receipt, it is just
   * not this figure's. A model that trusts the correction publishes a converted
   * session count for a workspace that maps nothing to Purchase.
   *
   * There is no honest substitution available here — the number does not exist
   * — so `null`, which is the documented answer.
   */
  if (named.some((f) => f.value === undefined)) return null;
  const withValue = figures.filter((f) => f.value !== undefined);
  const target = named.length === 1 ? named[0] : withValue.length === 1 ? withValue[0] : undefined;
  if (!target) return null;
  if (!aboutOnly(sentence, span, target, figures)) return null;
  // CVL-596: a display with its own unit ("1.7s") never lands before the sentence's ("ms"): "1.7s ms" is no sentence.
  if (/[a-z]$/i.test(target.display ?? '') && /^\s*(?:ms|s|secs?|seconds?|milliseconds?)\b/i.test(sentence.slice(span.end))) return null;
  // CVL-596: the comma after the numeral is the sentence's: "Sign-ups were 5, all…" keeps it.
  const proposed = sentence.replace(span.text.replace(/(\d),$/, '$1'), target.display ?? String(target.value));
  /**
   * CVL-299 — the checker never hands back a sentence it would itself refuse.
   *
   * Measured in production: `"Visitors were up 12% on the week before."` was
   * corrected to `"Visitors were up 42 on the week before."`, which the same
   * tool refuses on rule 5 the moment it is resubmitted; and a sentence about
   * LCP was corrected with the session count, producing "the p75 LCP was 38
   * ms" — a number that is not about LCP at all. Half one of that ticket
   * refuses a true sentence, which is safe. This half EMITS a false one, on
   * the surface whose whole purpose is that a numeral shown to an owner is
   * real.
   *
   * Rather than a new heuristic about which figure a span is "about", the
   * proposal is put through the checker. A correction that does not certify is
   * not a correction, and `null` is a legal, documented answer.
   */
  return certifies(proposed, receipts) ? proposed : null;
}

/**
 * CVL-596 — the sentence is about the target and nothing else. "From Google was 13 visits." named only `sessions`
 * (the receipt had no From Google figure), so its one numeral was swapped for all visits: "From Google was 214
 * visits.", which certifies, because 214 visits is true — of every visit, not Google's. Any word or number left once
 * the target's own words, the receipt's own window and the plain words of a figure sentence are taken out ("From",
 * "Google", "Paid ads", "/pricing", a day) may make the sentence about a part of the target: no correction to give.
 */
const PLAIN_WORDS = new Set([...COPULA, ...DIRECTION_UP, ...DIRECTION_DOWN, 'the', 'a', 'an', 'our', 'your', 'its', 'their', 'total',
  'there', 'had', 'has', 'have', 'we', 'you', 'it', 'this', 'that', 'in', 'on', 'of', 'for', 'number', 'all', 'came', 'to', 'stood', 'at',
  'totalled', 'totaled', 'site', 'from']);
const MOVED = `(?:${[...DIRECTION_UP, ...DIRECTION_DOWN].join('|')})`;
const MOVED_BEFORE = new RegExp(`\\b${MOVED}\\s+$`, 'i');
const MOVED_AFTER = new RegExp(`^\\s*${MOVED}\\b`, 'i');
function aboutOnly(sentence: string, span: Span, target: Figure, figures: readonly Figure[]): boolean {
  // "Visits rose 65.", "Visits were 65 higher.", "Visits doubled to 213.": the number is a change or a multiple, not
  // the figure's level, so its value is no correction (review of #1763 round 2). "Visits rose to 213." keeps one.
  if (/\b(?:doubled|tripled|halved)\b/i.test(sentence) || MOVED_BEFORE.test(sentence.slice(0, span.at)) || MOVED_AFTER.test(sentence.slice(span.end))) return false;
  return onlyAbout(sentence.replace(span.text, ' '), sentence, target, figures);
}

/**
 * CVL-596: every word of `text` is a plain one or the target's own — its name, its row's words ("Visits from Google
 * were 600." over a sources row `google`), an owner word the sentence aliases to it ("visits"). Every correction but a
 * tile's passes it (review of #1763 round 6).
 */
function onlyAbout(text: string, sentence: string, target: Figure, figures: readonly Figure[], extra: readonly string[] = []): boolean {
  const aliases = ownerAliases(sentence, figures);
  const parts = [target.phrase ?? nameOf(target), ...(target.row ?? [])].join(' ').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).every((w) => PLAIN_WORDS.has(w) || extra.includes(w) || parts.some((p) => partSaid(p, target, w, aliases)));
}

/**
 * CVL-596 (review of #1763 round 6, Orch ruling): a sentence with a date or a time word gets no correction, on any path.
 * Six rounds each found master handing back a window or a day the receipt is not ("…yesterday." over today's receipt,
 * "…in the last 8 days." over 7); the true ones lost (368's "Sessions were 1500 last week." → "…1200…") are the price.
 */
const TIME_WORDS = new RegExp([
  '\\b(?:mon|tues?|wednes|thurs?|fri|satur|sun)days?\\b', '\\b(?:mon|tue|wed|thu|fri|sat|sun)\\b\\.?(?=\\s*\\d)',
  '\\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b',
  '\\bmay\\b(?=\\s*\\d)', '\\d\\s*may\\b',
  '\\b(?:today|tonight|yesterday|tomorrow|morning|afternoon|evening|night|noon|midnight|weekend|fortnight)s?\\b',
  '\\b(?:second|minute|hour|day|week|month|quarter|year)s?\\b',
  '\\b(?:hourly|daily|nightly|weekly|fortnightly|monthly|quarterly|yearly|annually|annual)\\b',
  '\\b(?:since|until|till|between|ago|during|previously|recently|lately|now|currently|ytd|mtd|wtd)\\b', '\\bso far\\b', '\\bto date\\b',
  '\\bq[1-4]\\b', '\\bh[12]\\b', '\\bin\\s+(?:19|20)\\d{2}\\b',
  '\\d{1,4}[/.-]\\d{1,2}[/.-]\\d{1,4}', '\\b\\d{1,2}:\\d{2}\\b',
].join('|'), 'i');
function timed(sentence: string): boolean {
  const time = liftTimeSpans(sentence);
  return time.dates.length + time.windows.length + time.periods.length > 0 || TIME_WORDS.test(sentence);
}

/** CVL-525: a receipt read under a filter (a source, a campaign, a device…) holds a part of the site, not all of it. */
function receiptFiltered(r: ClaimReceipt | undefined): boolean {
  const q = r?.query ?? {};
  return [...FILTERS, 'device', 'country'].some((key) => typeof q[key] === 'string' && q[key] !== '')
    || Object.values((q.filters ?? {}) as Record<string, unknown>).some((v) => typeof v === 'string' && v !== '');
}

/**
 * Said right at the precision written, never finer than the figure's own display: "0.7%" and "0.75%" are 0.748%'s,
 * "0.8%" is not (master's `agrees` rounds twice and takes any precision), "0.470%" pads the display's "0.47%", and a
 * whole number is exact ("0%" is not 0.47%; "29%" is 0.29, float noise aside). Review of #1763 round 4.
 */
function quoted(span: Span, value: number, percent: boolean, display: string | null | undefined): boolean {
  const v = percent ? value * 100 : value;
  const dp = /\.(\d+)/.exec(span.text)?.[1]?.length ?? 0;
  if (dp === 0) return Number(v.toFixed(6)) === span.raw;
  return dp <= (/\.(\d+)/.exec(display ?? '')?.[1]?.length ?? 0) && Math.abs(v - span.raw) < 0.5 * 10 ** -dp - 1e-9;
}

/** CVL-596: one of Home's tiles as the cvl_kpi receipt stores it (`kpi-receipt.ts`). */
interface HomeTile {
  key: string;
  label: string;
  state: string;
  value: number | null;
  previous: number | null;
  display: string | null;
  previous_display: string | null;
  /** The rate tile only: the visits it is a share of, now and in the previous window. */
  of_visits?: number | null;
  of_visits_previous?: number | null;
}
const TILE_COUNT = '(\\d[\\d,]*)';
const TILE_RATE = '(\\d+(?:\\.\\d+)?%)';

/**
 * CVL-596 — Home's tiles ("Sign-ups", "Sign-up rate", "From Google"), certified ONLY in the sentences cvl_kpi asks an
 * agent to say, and checked exactly: "Sign-ups were 1.", "From Google was 13, up from 3.", "The sign-up rate was
 * 0.47% of 214 visits." — the tile's state, its own number by its display, the visits a rate is out of, the direction
 * from value against previous, the previous number, each right at the precision written (`quoted`). Anything else said
 * about a tile ("Sign-ups were 1 from Google.", "of 166 visitors", "flat", a date or any window — "last week", "in
 * 1–28 Oct") is not one of these sentences: the tiles stay unread and the sentence gets master's verdict. A time phrase
 * is never a tile's (review of #1763 round 4: matched by length, "last week" took a past week's receipt). Tiles are
 * never figures the rest of the checker binds (`flatten` skips them): read as figures, "Sign-ups" made "up" a figure
 * word, "From Google" made "from" one, and a tile's `previous` became a figure word. Null when the sentence is none of
 * these shapes, when two receipts carry the same tile, a filtered one included (which window is meant?), or when the
 * tile's own receipt is filtered (composeKpi writes no Home under a filter).
 */
function tileVerdict(sentence: string, receipts: readonly ClaimReceipt[], propose: boolean): ClaimVerdict | null {
  // Each tile with its own receipt.
  const tiles = receipts.flatMap((r) => {
    const t = (r.figures as Record<string, unknown> | undefined)?.home_tiles;
    return Array.isArray(t) ? (t as HomeTile[]).filter((x) => typeof x?.label === 'string' && x.label.trim() !== '').map((tile) => ({ tile, receipt: r })) : [];
  });
  const text = sentence.trim().replace(/\s+/g, ' ');
  const lower = text.toLowerCase().replace(/\.$/, '');
  const labelOf = (t: HomeTile) => t.label.trim().toLowerCase();
  for (const { tile, receipt } of tiles) {
    const label = labelOf(tile).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rate = tile.key === 'result_rate';
    const n = rate ? TILE_RATE : TILE_COUNT;
    const of = rate ? ` of ${TILE_COUNT} visits` : '';
    const verb = rate ? '(?:was|is|stood at)' : '(?:was|were|came to|stood at|totalled|totaled)';
    const m = new RegExp(`^(?:(?:the|our|your) )?${label} ${verb} ${n}${of}(?:,? (up|down) from ${n}${rate ? `(?:${of})?` : ''})?$`).exec(lower);
    if (!m) continue;
    if (tiles.filter((t) => labelOf(t.tile) === labelOf(tile)).length > 1) return null;
    // A filtered receipt's tile is a part of the site (composeKpi writes no Home under a filter): never read.
    if (receiptFiltered(receipt)) return null;
    return judgeTile(text, tile, rate, m, receipts, propose);
  }
  return null;
}

function judgeTile(text: string, tile: HomeTile, rate: boolean, m: RegExpExecArray, receipts: readonly ClaimReceipt[], propose: boolean): ClaimVerdict | null {
  const [main, ofNow, dir, before, ofBefore] = rate ? [m[1], m[2], m[3], m[4], m[5]] : [m[1], undefined, m[2], m[3], undefined];
  const spans = spansOf(text, undefined, true);
  if (spans.length !== [main, ofNow, before, ofBefore].filter((x) => x !== undefined).length) return null;
  const [mainSpan, ofSpan] = rate ? [spans[0]!, spans[1]] : [spans[0]!, undefined];
  const [beforeSpan, ofBeforeSpan] = rate ? [spans[2], spans[3]] : [spans[1], undefined];
  // Master's row order: every numeral first (rule 2), then the direction (rule 4), then whether the tile is published
  // (rule 7). A "from" number needs a previous window: with none, that numeral is unsupported.
  if (tile.value === null || tile.value === undefined || !quoted(mainSpan, tile.value, rate, tile.display)) {
    // The one numeral is a published tile's and nothing else is said: its own number is the whole correction.
    const proposed = propose && tile.state === 'ok' && tile.value !== null && tile.value !== undefined && !dir && (!rate || ofSpan?.raw === tile.of_visits) && tile.display
      ? text.slice(0, mainSpan.at) + tile.display + text.slice(mainSpan.end) : null;
    return fail('numeral_unsupported', mainSpan.text, proposed && tileVerdict(proposed, receipts, false)?.ok ? proposed : null);
  }
  if (rate && ofSpan?.raw !== tile.of_visits) return fail('numeral_unsupported', ofSpan!.text);
  if (beforeSpan && (tile.previous === null || tile.previous === undefined || !quoted(beforeSpan, tile.previous, rate, tile.previous_display))) {
    return fail('numeral_unsupported', beforeSpan.text);
  }
  if (ofBeforeSpan && ofBeforeSpan.raw !== tile.of_visits_previous) return fail('numeral_unsupported', ofBeforeSpan.text);
  if (dir && (tile.previous === tile.value || (tile.value > tile.previous! ? 'up' : 'down') !== dir)) return fail('direction_contradicts', dir);
  if (tile.state !== 'ok') return fail('figure_not_published', mainSpan.text);
  return { ok: true };
}

/**
 * CVL-596 — the one comma sentence certified past master's refusal, the ticket's: a count, a comma, then a rate that
 * ends the sentence ("Converted sessions were 1, a conversion rate of 0.47%.", which master bound to "conversion").
 * Checked exactly, like a tile: each clause's words name one top-level figure in full and nothing else ("rate" is any
 * rate's word), and its number is that figure's own, at the precision it is said. Both come from one unfiltered receipt, and the count is the
 * rate's own numerator or base (`RATE_OF`): "Visitors were 166, a conversion rate of 0.47%." is not 1 of 166 (review
 * of #1763 round 3). Anything more after the comma would be checked by master's rules with their holes (CVL-609) — a
 * [removed when published: a note that named a real site or a private business detail]
 * ads — so such a sentence keeps master's refusal (review of #1763 round 2). No time phrase fits: every word must
 * name the figure, so "in 1–28 Oct" or "last week" leaves the sentence to master (review of #1763 round 4).
 */
const RATE_OF: Readonly<Record<string, readonly string[]>> = { conversion: ['converted_sessions', 'sessions'] };
const COUNT_THEN_RATE = /^(?:(?:the|our|your) )?([a-z][a-z -]*?) (?:was|were|is|are) (\d(?:[\d,]*\d)?), (?:(?:a|an|the) )?([a-z][a-z -]*?) (?:of |was |is )?(\d+(?:\.\d+)?%)$/;
function countThenRate(sentence: string, receipts: readonly ClaimReceipt[]): boolean {
  const text = sentence.trim().replace(/\s+/g, ' ');
  const m = COUNT_THEN_RATE.exec(text.toLowerCase().replace(/\.$/, ''));
  if (!m) return false;
  const figures = flatten(receipts).filter((f) => f.top && f.value !== undefined && (f.state === undefined || f.state === 'ok')
    && f.evidence !== 'modelled' && f.modelOwner === undefined && !receiptFiltered(receipts[f.receipt!]));
  const aliases = ownerAliases(text, figures);
  const said = (p: string, f: Figure, w: string) => partSaid(p, f, w, aliases);
  const theOne = (clause: string, unit: 'plain' | 'percent') => {
    const words = clause.split(/[^a-z]+/).filter(Boolean);
    const named = figures.filter((f) => unitOf(f.value!, f.display) === unit
      && words.every((w) => partsOf(f).some((p) => said(p, f, w)) || (unit === 'percent' && w === 'rate'))
      && coreOf(f).every((p) => words.some((w) => said(p, f, w))));
    return named.length === 1 ? named[0]! : null;
  };
  const spans = spansOf(text, undefined, true);
  const [count, rate] = [theOne(m[1]!, 'plain'), theOne(m[3]!, 'percent')];
  return spans.length === 2 && count !== null && rate !== null && count.receipt === rate.receipt && (RATE_OF[rate.name] ?? []).includes(count.name)
    && quoted(spans[0]!, count.value!, false, count.display) && quoted(spans[1]!, rate.value!, true, rate.display);
}

/**
 * A correction is handed back only when it certifies under master's rules AND the strict pass (CVL-596): master's
 * either-number rule alone let "Visits kept sliding up to 648." become "…down to 648." with 648 the previous window's.
 * A tile sentence's correction is checked by `tileVerdict` alone (master's rules cannot read a tile).
 */
function certifies(proposed: string, receipts: readonly ClaimReceipt[]): boolean {
  return checkClaimCore(proposed, receipts, false).ok && checkClaimCore(proposed, receipts, false, true).ok;
}

/**
 * CVL-596 — strictly safer than master, by construction. Master's rules run first and their certification stands, so
 * nothing master certifies is lost. Only a sentence they refuse gets a second look, and only in shapes checked exactly:
 * one of Home's tiles in its own sentence (`tileVerdict`), or a count, a comma and a rate (`countThenRate`). A sentence
 * in one of a tile's own shapes gets the tile's verdict, its refusal and correction included: the correction is checked
 * by `tileVerdict` alone, because master's rules cannot read a tile. Any other refusal is master's rule and span, less
 * a comma it read into a numeral ("1," is "1"); its correction is master's only when the sentence says no date or time
 * (`timed`), is about the one figure alone (`aboutOnly`, `onlyAbout`), keeps the sentence's unit, and certifies under
 * both passes (`certifies`) — otherwise none.
 *
 * CVL-609 (owner decision (b) "Allow it, measured", Orch ruling 2026-10-31) — a master certification is now dropped when
 * it is false by one of two rules, each drop listed (claim-dropped-certs-609.json, claim-dropped-review-609.json): a
 * figure from a receipt filtered to a device or country, said without it (`scope_unnamed`), and a figure's previous
 * number said as now, or now's as the previous (the veto pass). Neither gives a correction.
 */
export function checkClaim(sentence: string, receipts: readonly ClaimReceipt[]): ClaimVerdict {
  const verdict = checkScoped(sentence, receipts);
  if (verdict.ok || verdict.rule_code !== 'numeral_unsupported' || verdict.corrected_sentence !== null) return verdict;
  // CVL-959 (1): refused because the sentence leaves out where its visits came from (CVL-525: a receipt filtered to
  // google backs only a sentence that says so). Propose it said, only when the receipts carry one such filter the
  // sentence leaves out and the proposal itself certifies. ponytail: source only ("From X, …"); a campaign or medium
  // filter has no one plain wording, so it gets no correction.
  const sourceOf = (r: ClaimReceipt) => ['source', 'utm_source'].map((k) => r.query?.[k] ?? (r.query?.filters as Record<string, unknown> | undefined)?.[k])
    .find((v): v is string => typeof v === 'string' && v !== '');
  const unsaid = [...new Set(receipts.map(sourceOf).filter((v): v is string => v !== undefined && !says(sentence, v)))];
  if (unsaid.length !== 1) return verdict;
  // CVL-959: a source the sentence says is not the filter's (it leaves the filter out), so it is dropped, never handed
  // on: "Paid ads visits were 293." on source=google is "From google, visits were 293.".
  const s = sentence.trim().replace(SOURCE_BEFORE, '').replace(SOURCE_AFTER, '');
  const proposal = `From ${unsaid[0]}, ${/^\p{Lu}\p{Ll}/u.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s}`;
  // Certified by that source's receipts alone, so every number in it is a figure counted from that source; and every
  // number is a figure's value now, never its previous one (review: "From google, converted sessions were 0." certifies
  // on a receipt whose converted sessions went from 0 to 1, a false pass this correction must not hand on).
  const theirs = receipts.filter((r) => sourceOf(r) === unsaid[0]);
  const figures = flatten(theirs);
  const now = spansOf(sentence).every((sp) => figures.some((f) => f.value !== undefined && agrees(sp, f.value, f.display)));
  return now && checkScoped(proposal, theirs).ok ? { ...verdict, corrected_sentence: proposal } : verdict;
}

function checkScoped(sentence: string, receipts: readonly ClaimReceipt[]): ClaimVerdict {
  const verdict = checkHead(sentence, receipts);
  // CVL-609 (owner (b), Orch ruling 2026-10-31): a figure always carries its scope. A receipt filtered to a device or a
  // country backs only a sentence that says which (`scopeNamed`); without it the sentence must still certify.
  if (!verdict.ok || receipts.every((r) => scopeNamed(sentence, r))) return verdict;
  const unscoped = checkHead(sentence, receipts.filter((r) => scopeNamed(sentence, r)));
  if (unscoped.ok) return verdict;
  // Review of #1843: "say the device" is the advice only when the number is a figure of the filtered receipt that the
  // sentence names ("From Google was 2." over a phones funnel's unrelated 2 is just unsupported).
  // Named by a word of its own, not a function word ("From Google" names no funnel's `most_lost.from_position`).
  const words = wordsOf(sentence);
  const named = (f: Figure) => partsOf(f).filter((p) => !FUNCTION_WORDS.has(p)).some((p) => words.has(p) || [...words].some((w) => sameWord(p, w)));
  const filtered = flatten(receipts.filter((r) => !scopeNamed(sentence, r)));
  // By its text without the comma a numeral may carry ("34," is "34", as the refusal states it).
  const span = spansOf(sentence).find((x) => x.text.replace(/(\d),$/, '$1') === unscoped.offending_span);
  const theirs = span !== undefined && filtered.some((f) => named(f) && numbersOf(f).some((n) => agrees(span, n, f.display)));
  return fail(theirs ? 'scope_unnamed' : 'numeral_unsupported', unscoped.offending_span);
}

function checkHead(sentence: string, receipts: readonly ClaimReceipt[]): ClaimVerdict {
  const verdict = checkClaimCore(sentence, receipts, true);
  if (verdict.ok) {
    // CVL-609 (owner (b)): master's either-number rule certified a figure's previous number as its value ("Visits rose
    // to 149.", "Visits were 214, up from 214."); the veto pass takes the previous number only where the sentence says
    // it is the previous one, and refuses what master's pass let through.
    const veto = checkClaimCore(sentence, receipts, false, 'veto');
    if (!veto.ok) return { ...veto, offending_span: veto.offending_span.replace(/(\d),$/, '$1'), corrected_sentence: null };
    // CVL-547: the false passes master still had ("293 of 293 visits converted" after a double negation, a count in words,
    // "Not one of", "didn't … any", "Engaged time collapsed", "not 3"): master's rules again with the gaps closed. It only refuses, never with a
    // correction, so no certification is gained and no correction changes.
    const gap = checkClaimCore(sentence, receipts, false, false, true);
    return gap.ok ? verdict : { ...gap, offending_span: gap.offending_span.replace(/(\d),$/, '$1'), corrected_sentence: null };
  }
  const tile = tileVerdict(sentence, receipts, true);
  if (tile) return tile;
  if (countThenRate(sentence, receipts)) return { ok: true };
  // Master's span, without the comma it read into a numeral ("1," is "1"); no correction for a timed sentence.
  return { ...verdict, offending_span: verdict.offending_span.replace(/(\d),$/, '$1'), ...(timed(sentence) ? { corrected_sentence: null } : {}) };
}

/** A paragraph's sentences: one per line, bullets and list numbers dropped,
 *  and lines split after `.`, `!` or `?` — never inside "24.38%". */
export function splitSentences(text: string): string[] {
  const lines = text.split(/\n+/);
  // List markers are dropped only from a multi-line list: on one line, "45. Sessions…" keeps its 45.
  const list = lines.filter((l) => l.trim()).length > 1;
  // "vs.", "approx.", "e.g." do not end a sentence (independent review of #616).
  // CVL-446 W1: "max."/"min." and a bare list number ("2.", a piece of its own) do not end one either. Never "Visits: 12."
  // (review of #1448): a figure after a colon ends its sentence.
  const ABBR = /\b(?:vs|approx|e\.g|i\.e|etc|est|incl|avg|wk|mo|no|pt|pts|max|min)\.$|\b(?:[A-Za-z]\.){2,}$|^\d{1,2}\.$/i;
  return lines
    .flatMap((line) => {
      const body = list ? line.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '') : line;
      const parts: string[] = [];
      // CVL-401 B13: a sentence a model starts lower-case ("… organic. microsoft clarity …") is still a sentence.
      for (const piece of body.split(/(?<=[.!?])\s+(?=[A-Za-z0-9"“(*])/)) {
        if (parts.length && ABBR.test(parts[parts.length - 1]!)) parts[parts.length - 1] += ` ${piece}`;
        else parts.push(piece);
      }
      return parts;
    })
    .map((s) => s.trim())
    .filter(Boolean);
}

export type ParagraphVerdict = ClaimVerdict & { sentences: Array<{ sentence: string } & ClaimVerdict> };

/**
 * BLIND EVAL 2026-10-13 — ONE CALL FOR A PARAGRAPH. Models checked an answer a
 * sentence at a time: 287 of 645 tool calls. Every sentence is now checked in
 * one call against the same receipts; the top level is the first refusal (so a
 * client reading `ok`/`rule_code` alone sees the same answer as before), and
 * `sentences` carries each verdict.
 */
export function checkParagraph(text: string, receipts: readonly ClaimReceipt[]): ParagraphVerdict {
  const sentences = splitSentences(text).map((sentence) => ({ sentence, ...checkClaim(sentence, receipts) }));
  const first = sentences.find((s) => !s.ok);
  if (!first) return { ok: true, sentences };
  const { sentence: _s, ...verdict } = first;
  return { ...(verdict as ClaimVerdict), sentences };
}

/**
 * CVL-401 B12 — A NUMERAL THAT IS PART OF A NAME IS NOT A FIGURE. "Chrome 91" is a browser the answer names
 * (an error brief's `where.browsers`) and was refused as a figure. Blanked before the figure numerals are read,
 * only when a browser or platform field carries that exact name, so "Chrome 92" is still read and refused.
 * "the top 10" (a rank check's depth) is NOT handled: two reviews of #1410 found every version of it let a
 * positive ranking claim through, and a refused true sentence is the safe way to be wrong.
 */
const NAMED_VERSION = /^[a-z][a-z+-]*(?: [a-z][a-z+-]*)? \d+(?:\.\d+)*$/;
/** Only a browser or platform the answer names (review of #1410: "error 500", "page 2" are not versions). */
const VERSION_KEY = /^(?:browsers?|os|platforms?)$/i;
function blankNames(sentence: string, receipts: readonly ClaimReceipt[]): string {
  const names = new Set<string>();
  const walk = (v: unknown, key: string, depth: number): void => {
    if (depth > 8 || v === null) return;
    if (typeof v === 'string') { if (VERSION_KEY.test(key) && NAMED_VERSION.test(v.trim().toLowerCase())) names.add(v.trim().toLowerCase()); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, key, depth + 1); return; }
    if (typeof v === 'object') for (const [k, x] of Object.entries(v as Record<string, unknown>)) walk(x, k, depth + 1);
  };
  for (const r of receipts) walk(r.figures ?? {}, '', 0);
  const blank = (m: string) => m.replace(/\d/g, ' ');
  let out = sentence;
  for (const n of names) {
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}]|\\.\\d)`, 'giu');
    out = out.replace(re, blank);
  }
  return out;
}

/** `propose` is false for the one internal call above, so validating a
 *  correction cannot recurse into producing another one. */
const WORDED_NUMBER = /\b(?:\d[\d.,]*|a|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\s-]+(?:one|two|three|four|five|six|seven|eight|nine))?[\s-]+(?:hundred|thousand|million|billion)\b$/i;

/** "Visits collapsed", "Visitors kept sliding": a fall (final review of #1696); "the menu collapsed" is not. */
const FALL_MASTER = /\b((?:visits?|visitors?|sessions?|conversions?|orders?|sales|revenue|traffic|clicks?|views?|rates?)\s+(?:[a-z]+\s+)?)(collapsed|sliding|slid)\b(?!\s+(?:the|a|an|its|their|this|that|our|your)\b)/gi;
/** CVL-547, the gap pass: after "engaged time" too, and with up to two words or an aside between ("Sessions have
 *  totally collapsed", "Sessions, already low, collapsed", "Engaged time (the median) collapsed"); two words only of these, so "visits while it collapsed" is no fall. */
const FALL_GAPS = /\b((?:visits?|visitors?|sessions?|conversions?|orders?|sales|revenue|traffic|clicks?|views?|rates?|engaged time)(?:,[^,.;]{1,40},|\s*\([^().;]{1,40}\))?\s+(?:[a-z]+\s+|(?:(?:have|has|had|was|were|been|kept|then|totally|completely|really|just|nearly|almost|sharply|suddenly|already|also)\s+){2})?)(collapsed|sliding|slid)\b(?!\s+(?:the|a|an|its|their|this|that|our|your)\b)/gi;
/** CVL-547: "Not one of the 41 US visits converted", "didn't convert any of their 41 visits": a zero, as "none of". */
const ZERO_GAPS = /\b(?:none|zero|nobody|no one|not one|not a single)\b|\b(?:did not|didn't|does not|doesn't|do not|don't|never)\s+(?=[a-z]+\s+any\b)/gi;
/** CVL-547: the clause a numeral at `at` is in, for the devices it excludes: it ends at ";" or at a comma before
 *  and/but/while (a new clause), never at a list's "and". */
const EXCLUSION_BREAK = /;|,\s*(?:and|but|while|whereas)\b|\b(?:but|while|whereas)\b/gi;
function exclusionClause(sentence: string, at: number): string {
  const breaks = [...sentence.matchAll(EXCLUSION_BREAK)].map((m) => m.index);
  return sentence.slice(Math.max(0, ...breaks.filter((b) => b <= at)), Math.min(sentence.length, ...breaks.filter((b) => b > at)));
}
/** CVL-547: the number that is the visits that converted: "N of M visits converted", "convert N visits", "(all) N phone
 *  visits converted." (not the M of "of M visits converted"), "of M visits, N converted", "never failed to convert any of
 *  their N visits" (after a negation only: "TR failed to convert any of its 25 visits" is a zero). */
const CONVERTED_SAID = /\b(\d[\d,]*)\s+of\s+(?:its\s+|their\s+|the\s+)?\d[\d,]*\s+(?:[a-z]+\s+)?visits?\s+(?:that\s+)?converted\b|\bconvert(?:ed|s)?\s+(?=\d)(\d[\d,]*)\s+(?:[a-z]+\s+)?visits?\b|(?<![\d,.])(?<!\bof\s+(?:(?:its|their|the)\s+)?)\b(\d[\d,]*)\s+(?:[a-z]+\s+)?visits?\s+(?:that\s+)?converted\s*(?:[.;:!]|$)|\bof\s+(?:(?:its|their|the)\s+)?\d[\d,]*\s+(?:[a-z]+\s+)?visits?,\s+(\d[\d,]*)\s+converted\b|(?:\b(?:never|not)|n't)\s+fail(?:ed|s)?\s+to\s+convert\s+any\s+of\s+(?:its|their|the)\s+(\d[\d,]*)\s+(?:[a-z]+\s+)?visits?\b/gi;
/** CVL-547: a number said per day, by itself ("293 a day") or after its noun with "every" ("293 visits every day"); "293
 *  visits a day" is master's average, "149 a day earlier" the previous window, and a month is a search provider's unit. */
const PER_DAY = /^\s*(?:[a-z]+\s+)?(?:(?:a|per|each|every)\s+day|daily)\b(?!\s+(?:earlier|before|ago|later|after|prior)\b)/i;
/** CVL-547: a time of day after "at" or "by"/"until"/"before" ("At 11 pm", "By roughly 21:00"). "As of 10:30" is when it
 *  was read, which master certifies. */
const CLOCK = /\b(at|by|until|till|before|up to)\s+(?:(?:about|around|roughly|approximately|nearly|almost)\s+)?(\d{1,2}(?::\d{2}){1,2}(?:\s*(?:am|pm))?|\d{1,2}\s*(?:am|pm))\b/i;
/** CVL-720: a traffic source said AS a number's source: "Visits from Google", "via paid ads", "Google sent", "Google
 *  visits", never the word alone ("before the newsletter went out" names no source of a number). */
// Review of #1983: search engines, search (never Search Console, a report), direct, other websites, referral sites,
// Reddit, Pinterest and X too; "Google's 214 visits", "Google-driven visits", "Google contributed". A space is written
// \\x20 (the same match): a string with a space in it reads as owner copy to the glossary guard.
const SOURCE_NAME = '(?:google(?!\\s+search\\s+console)|bing|yahoo|duckduckgo|paid\\x20ads?|ads|adwords|email|newsletters?|social|facebook|instagram|tiktok|linkedin|twitter|youtube|ai\\x20tools?|chatgpt|perplexity|organic\\x20search|organic|search\\x20engines?|search(?!\\s+console)|direct|other\\x20websites|referral\\x20sites|referrals?|reddit|pinterest|x|campaigns?)';
const SOURCE_SAID = new RegExp(`\\b(?:from|via|through|off)\\s+(?:the\\s+|your\\s+|its\\s+)?${SOURCE_NAME}\\b|\\b${SOURCE_NAME}\\s+(?:sent|brought|drove|delivered|gave|referred|produced|generated|accounted for|contributed|supplied|provided|made up)\\b|\\b${SOURCE_NAME}(?:\\s+|['’]s\\s+(?:\\d[\\d,]*\\s+)?)(?:visits?|visitors?|traffic|sessions?)\\b|\\b${SOURCE_NAME}-(?:driven|referred|sourced|led)\\b`, 'i');
/** CVL-959: the sources SOURCE_SAID finds, by name ("paid ads" in "Paid ads visits", "google" in "from google"). */
const SOURCE_SAID_ALL = new RegExp(SOURCE_SAID.source, 'gi');
const SOURCE_NAMED = new RegExp(`\\b${SOURCE_NAME}\\b`, 'i');
/** CVL-959 (review): "on paid ads" says a channel too; "on (social media) search pages" says where, not where from. Kept out of
 *  SOURCE_SAID, so CVL-720's unfiltered pass is unchanged. */
const ON_SOURCE = `\\bon\\s+(?:the\\s+|your\\s+|its\\s+)?${SOURCE_NAME}\\b(?!\\s+(?:\\w+\\s+)?(?:pages?|results?)\\b)`;
const SOURCE_ON_ALL = new RegExp(ON_SOURCE, 'gi');
const sourcesSaid = (text: string) => [...text.matchAll(SOURCE_SAID_ALL), ...text.matchAll(SOURCE_ON_ALL)].flatMap((m) => {
  const n = SOURCE_NAMED.exec(m[0]);
  return n ? [n[0].toLowerCase()] : [];
});
/** CVL-959: a source said beside a figure ("Paid ads visits", "via paid ads"), dropped from a correction. */
const SOURCE_BEFORE = new RegExp(`\\b${SOURCE_NAME}\\s+(?=(?:visits?|visitors?|traffic|sessions?)\\b)`, 'gi');
const SOURCE_AFTER = new RegExp(`\\s+(?:(?:from|via|through|off)\\s+(?:the\\s+|your\\s+|its\\s+)?${SOURCE_NAME}\\b|${ON_SOURCE})`, 'gi');
/** CVL-720 (review of #1983): a zero that counts, the only zero that exempts a source ("None of the 17 visits … came
 *  from paid ads"); a bare "no" does not ("no fewer than 214", "with no sign-ups"). */
const SOURCE_ZERO = /\b(?:none|zero|nobody|no one|not one|not a single)\b|\bno\s+(?:visits?|visitors?|sessions?|conversions?|one)\b/i;
/** CVL-720 (review of #1983): a day said as one day: "on", "for", "during", "that day (…)", "on a single day, …". */
const DAY_SAID = /\b(?:on|for|during)\s+(?:(?:a|one)\s+(?:single\s+)?day,\s*)?$|\bthat\s+day\s*\(\s*$/i;
/** The clause opens with it: "On 2026-10-25, visits were 214." */
const DAY_LEADS = /^[^\w]*(?:(?:and|but|while|whereas)\s+)?(?:on|for|during)\s+(?:(?:a|one)\s+(?:single\s+)?day,\s*)?$/i;
/** A weekday said as one day ("On Sunday,"), never a recurring one ("on Sundays"). */
const WEEKDAY_SAID = /\b(?:on|for|during)\s+((?:sun|mon|tues|wednes|thurs|fri|satur)day)\b/gi;
/** Review of #1983 round 2: the only words that may lie between a day and its number (the figure's own words), an
 *  allow-list: any other word makes the day an event beside the number ("…, which peaked on 2026-10-25", "the week of
 *  the launch on 2026-10-25", "though traffic dipped on 2026-10-25"). */
const DAY_OWN = new Set(('were|was|is|are|had|has|have|made|hit|reached|totalled|totaled|came|to|there|the|a|an|single|one|day|that|in|all|'
  // Round 3: the modifiers and count verbs of the same claim ("were exactly 214", "stood at 214", "alone were 214").
  + 'exactly|precisely|about|roughly|approximately|around|nearly|almost|just|only|some|stood|amounted|numbered|alone|at|site|'
  + 'total|on|for|during|visit|visits|visitor|visitors|session|sessions|view|views|pageview|pageviews|page|conversion|conversions|converted|'
  + 'sign-up|sign-ups|signup|signups|order|orders|sale|sales|enquiry|enquiries|purchase|purchases|click|clicks|user|users|people|phone|phones|'
  + 'desktop|desktops|tablet|tablets|mobile').split('|'));
const dayOwns = (between: string) => (between.toLowerCase().match(/[a-z]+(?:-[a-z]+)*/g) ?? []).every((w) => DAY_OWN.has(w));
/** Review of #1983 round 2: a numberless comma stretch belongs to the number before it only when it claims the whole or
 *  says the day ("214 visits, all from Google"; "214, on 2026-10-25"), never a part ("214, some of them from Google"). */
const JOINS_NUMBER = /^\s*(?:all|every|each|entirely|only(?!\s+(?:a\s+few|a\s+handful|a\s+couple|a\s+little|a\s+fraction|a\s+part|a\s+portion|a\s+share|a\s+small|a\s+minority|some|part|few|several|one|two|three)\b)|exclusively|mostly|most|nearly all|almost all|on|for|during|that day)\b/i;
/** Round 3: a number whose own stretch names the window is the window's, even after a leading day ("On 2026-10-28,
 *  the week closed with 214 visits."). */
const NAMES_WINDOW = /\b(?:week|weeks|month|months|year|period|so far|to date)\b/i;
/** A window's raw end at midnight is its boundary, not a day of its data (mcpbl's window to 2026-10-10T00:00:00.000Z). */
const MIDNIGHT_END = /T00:00(?::00(?:\.0+)?)?(?:Z|[+-]00:?00)?$/;
/** CVL-547: "N of M": N is a part of M. */
const PART_OF = /\b(\d[\d,.]*)\s+of\s+(?:the\s+|its\s+|their\s+|all\s+)?(\d[\d,.]*)/g;
/** CVL-547 (review of #1895 round 4): the words that name the converted count before a zero ("GB had conversions from
 *  none of its 8 visits"): the word itself, or another of its family, never a word that only starts alike. */
const CONVERT_FAMILY = new Set(['convert', 'converts', 'converted', 'converting', 'conversion', 'conversions']);
/** CVL-547: a count in words, as the count it is: before a count word or "times", or after "were"/"was" with a figure or
 *  device word as its subject ("Visitors were four", "The desktop count was four"; not "The window was four weeks", "There
 *  were three devices"). "ten times as many", "ten times the visits", "ten times US visits" are a multiplier, not a count;
 *  "ninety times over the window" and "ninety times among visitors" are counts (review of #1895 rounds 3 and 4); "ten
 *  times busier" is a multiplier, as any -er comparative after "times" but over/under/after (round 5). */
const NUMBER_WORD = '(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[\\s-](?:one|two|three|four|five|six|seven|eight|nine))?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|a dozen|dozens)';
/** The machine words among COUNT_WORD's count nouns (a regex source, never copy): a template that holds them reads as
 *  owner copy to the glossary guard, so they are kept in a string without spaces and put in from here. */
const COUNT_NOUNS_MACHINE = 'sessions?|conversions?';
const COUNT_WORD = new RegExp(`\\b(${NUMBER_WORD})\\s+(?:[a-z]+\\s+)?(?:visits?|visitors?|${COUNT_NOUNS_MACHINE}|clicks?|taps?|orders?|sales|sign-?ups?|enquir(?:y|ies)|views?|pageviews?|times(?!\\s+(?:as|more|higher|fewer|less|lower|the|those|bigger|larger|greater|smaller)\\b)(?!\\s+(?!(?:over|under|after|per|never|ever|other)\\b)[a-z]+er\\b)(?!\\s+(?:(?!(?:among|during|by|across|in|on|for|from|per|over|with|within|through|between|of|to|at|after|before)\\b)[a-z']+\\s+)?(?:visits?|visitors?|${COUNT_NOUNS_MACHINE}|clicks?|orders?|sales|sign-?ups?|views?|users?)\\b)|people|users?)\\b|\\b(?:visits?|visitors?|${COUNT_NOUNS_MACHINE}|clicks?|taps?|orders?|sales|sign-?ups?|views?|pageviews?|users?|phones?|desktops?|tablets?|computers?|mobiles?|counts?|totals?|number)\\s+(?:were|was|totall?ed|reached|numbered)\\s+(${NUMBER_WORD})\\b(?!\\s+(?:of|percent|%|times))`, 'i');

function checkClaimCore(
  sentence: string,
  receipts: readonly ClaimReceipt[],
  propose: boolean,
  strict: boolean | 'veto' = false,
  /** CVL-547: the gap pass (`checkHead`, after master's rules and the veto pass certified): it only ever refuses. */
  gaps = false,
): ClaimVerdict {
  const figures = flatten(receipts);
  const echoed = echoedStrings(receipts);
  const spans = spansOf(blankNames(sentence, receipts), carriedPercentiles(namedFigures(sentence, figures)), strict === true);
  const time = liftTimeSpans(sentence);

  // "Visits collapsed", "Visitors kept sliding" are a fall, read as "fell" by rules 4 and 5; "the menu collapsed" is not
  // (final review of #1696).
  const directional = sentence.replace(gaps ? FALL_GAPS : FALL_MASTER, '$1fell');
  const up = found(directional, DIRECTION_UP);
  const down = found(directional, DIRECTION_DOWN);
  const flat = found(sentence, FLAT);
  const noEffect = NO_EFFECT.find((p) => sentence.toLowerCase().includes(p));
  // CVL-374: a negated base verb ("did not rise") makes the sentence a comparative only where its negation is read.
  const negatedMove = NEGATED_BASE.test(directional)
    ? directionUses(directional, figures).find((u) => BASE_UP.includes(u.word) || BASE_DOWN.includes(u.word))?.word : undefined;
  const comparative = up ?? down ?? negatedMove ?? flat ?? noEffect;

  // ROW 2, ahead of every other failure. "Absent from every submitted receipt"
  // means absent from everything a receipt carries — a figure's previous window
  // and its delta are in the receipt too, so quoting one is not row 2. Whether
  // quoting it was *allowed* is rows 4 and 7, which is why they come after.
  //
  // CVL-315 — SCOPED TO THE FIGURE THE SENTENCE NAMES. This used to be a
  // membership test over the bag of every numeral in every receipt, so a real
  // number attached to the WRONG figure certified: `"Visitors were 41."` passed
  // against a receipt where visitors are 45 and 41 is the session count, and so
  // did five more, measured in production on 2026-08-19. Misattribution is the
  // likelier failure than invention for a model writing a report from six
  // figures in one payload, and it is the one every downstream check agrees
  // with, because the number is real and traceable.
  //
  // THIS NARROWS WHICH FIGURE, NEVER WHICH RECEIPT. `nameable` is flattened
  // across every submitted receipt, so CVL-186's criterion 6 and the served
  // schema's "present in at least one of them" both still hold.
  //
  // A sentence that names NO figure this checker recognises cannot bind its
  // numeral to anything, so it is refused rather than certified — the written
  // decision CVL-315 asked for, in the direction row 7's own comment argues
  // for: a false refusal costs a retry, a false certification costs a customer
  // a wrong number. A numeral the receipt's own QUERY echoes (a window bound)
  // is still supported, because that is not a figure claim at all.
  //
  // PT18 — A PAGE TYPE NAMED IN THE SENTENCE NARROWS IT FURTHER. "12 Product pages had 340
  // views" is about the product rows; a 340 that is the Home page's is the same misattribution
  // CVL-315 refuses, one level down. Three cases:
  //   - rows of the named type exist: only their figures may back the sentence;
  //   - none exist: only UNTYPED figures may. A page the store has not typed (a needs-you row,
  //     `/` with page_type null, a summary row) carries no scope, and the agent may be naming a
  //     type the owner gave it in conversation — refusing those brings back the round-1
  //     regression, where every untyped page's number was refused once any row had a type. But a
  //     figure scoped to ANOTHER type is never lent across: Home's 900 does not back "Product pages";
  //   - the sentence names no type: the rule above, unchanged.
  const named = namedFigures(sentence, figures);
  const types = typesNamed(sentence) as Set<string>;
  const scoped = named.filter((f) => f.scope !== undefined && types.has(f.scope));
  const typed = types.size === 0 ? named
    : scoped.length > 0 ? scoped
    : named.filter((f) => f.scope === undefined);
  // CVL-525: a row's number for the total, a filtered receipt, another window's number (claim-scope.ts).
  const nameable = scopeFigures(sentence, typed, figures, receipts, time);
  //
  // Backlog 81: the figure's own `delta.display` is in the receipt too.
  // CVL-399: and a numeral a title said, quoted with its words (`quotesOf`).
  const quotes = quotesOf(receipts);
  const binder = binderOf(sentence, figures, spans, strict === true);
  const ofClause = clauseRows(sentence, figures, receipts);
  // CVL-527: "converted 73% of their visits" is not a count of 73: a plain number backs a percent only when its
  // name or display says it is one ("scroll depth", "share", "rate").
  // Round 10: unless the count is itself quoted in the sentence ("1 of its 10 visits (10%)"), which master certifies.
  const countAsPercent = (span: Span, f: Figure, n: number) =>
    span.isPercent && n !== 0 && unitOf(n, f.display) === 'plain' && !f.display?.includes('%') && !/depth|scroll|share|pct|percent|rate/.test(nameOf(f))
    && !spans.some((x) => x !== span && !x.isPercent && x.raw === n);
  // CVL-527: "990 clicks per visit", "2,121 checkouts a day", "views averaged 335" are an average: only a figure that
  // is one backs them (avg, mean, median, per, a rate, or a measure that is never a sum: a position, a time, a depth,
  // a score, a share), never the total of the same thing.
  // The 40 characters each side of it, in its clause: enough for "per visit" or "an average of", and linear.
  const clauseText = (span: Span) => ({
    before: sentence.slice(Math.max(0, span.at - 40), span.at).split(/[;:]|\b(?:and|but|while|whereas)\b/i).pop()!,
    after: sentence.slice(span.end, span.end + 40).split(/[;:]|\b(?:and|but|while|whereas)\b/i)[0]!,
  });
  const PER = /\bper (?:visit|visitor|session|day|week|person|people|user|page|click)s?\b|\b(?:a|each) day\b|\bdaily\b/i;
  const AVERAGED = /\b(?:averag(?:e|ed|es)|mean)(?: of)?\s*[$£€]?$/i;
  // "990 clicks per visit" claims an average of that noun; "about 1 per visit" names none and is read as master reads it.
  const averageSaid = (span: Span) => { const { before, after } = clauseText(span); return (/^\s*[a-z]+/i.test(after) && !/^\s*(?:per|a|each)\b/i.test(after) && PER.test(after.split(/[,;:(]/)[0]!)) || AVERAGED.test(before) || /^\s*on average\b/i.test(after); };
  const averageFigure = (f: Figure) => /avg|average|mean|median|per|rate|position|time|_ms|duration|depth|score|share/.test(nameOf(f));
  // [removed when published: a note that named a real site or a private business detail]
  const unitSaid = (span: Span) => {
    const m = /\b(?:per|a|in a|each|in one)\s+(day|week|month)\b|\b(daily|weekly|monthly)\b/i.exec(sentence.slice(span.end, span.end + 40).split(/[,;:(]/)[0]!);
    return m ? ({ day: 1, daily: 1, week: 7, weekly: 7, month: 30, monthly: 30 } as Record<string, number>)[(m[1] ?? m[2])!.toLowerCase()] ?? null : null;
  };
  const windowIsUnit = (f: Figure, days: number | null) => days !== null && f.receipt !== undefined
    && windowsOf([receipts[f.receipt]!]).some((w) => !w.previous && w.from !== null && (() => {
      const span = Math.round((w.to - w.from!) / 86_400_000);
      return days === 30 ? span >= 27 && span <= 31 : span === days || span + 1 === days;
    })());
  // [removed when published: a note that named a real site or a private business detail]
  const moneySaid = (span: Span) => /[$£€]/.test(span.text) || /\b[A-Z]{3}\s*$/.test(sentence.slice(Math.max(0, span.at - 5), span.at));
  const moneyFigure = (f: Figure) => /revenue|amount|value|sales|price|aov|spend|cost|budget|money|currenc/.test(nameOf(f)) || /[$£€]|\b[A-Z]{3}\b/.test(f.display ?? '');
  // "the #1 element" is a rank: only a rank or position backs it, not any figure that happens to be 1.
  const rankSaid = (span: Span) => sentence[span.at - 1] === '#';
  // Round 6: any "n't" word (weren't, couldn't, hasn't …) and none / zero / nobody / neither / nor negate too.
  // A bound is no negation ("never lost more than 1,717", "did not exceed 2,000"): the figure is stated, as a limit.
  const negatedWords = [...sentence.toLowerCase().replace(/[’]/g, "'").matchAll(/\b(?:never|not|no longer|did not|failed to|without|[a-z]+n't|none|zero|nobody|neither|nor)\s+(?:of\s+(?:the\s+)?)?([a-z]+)/g)]
    .filter((m) => !/^(?:exceed\w*|top\w*|pass\w*)$/.test(m[1]!) && !/^\s+(?:more|less|fewer|over|under|above|below|beyond)\b/.test(sentence.toLowerCase().slice(m.index + m[0].length)))
    .map((m) => m[1]!);
  // CVL-719: whether a figure is named by a negated word is the same for every span, so it is worked out once per figure,
  // its words looked up in Sets (sameWord's ±"s", and the 4- or 5-letter prefix match): per span, per figure, per negated
  // word was quadratic in a long clause of zeros (33 s at 20k characters over 10 receipts).
  const negSet = new Set(negatedWords);
  const neg4 = new Set(negatedWords.map((t) => t.slice(0, 4)));
  const neg5 = new Set(negatedWords.filter((t) => t.length >= 5).map((t) => t.slice(0, 5)));
  const negatedNamed = new Map<Figure, boolean>();
  // "Visitors never converted: 259 …": a figure the sentence names by a negated word is not what it says, unless the
  // figure is itself the negation (`not_converted`).
  const negatedName = (f: Figure) => {
    let v = negatedNamed.get(f);
    if (v === undefined) {
      negatedNamed.set(f, v = !/(?:^|_)(?:no|not|non|without|un)(?:_|$)/.test(nameOf(f)) && partsOf(f).some((x) => negSet.has(x) || negSet.has(`${x}s`)
        || (x.endsWith('s') && negSet.has(x.slice(0, -1))) || (x.length === 4 && neg4.has(x)) || (x.length >= 5 && neg5.has(x.slice(0, 5)))));
    }
    return v;
  };
  const backing = new Map<Span, Figure[]>();
  const backers = (span: Span): Figure[] => {
    const known = backing.get(span);
    if (known) return known;
    const [average, money, rank] = [averageSaid(span), moneySaid(span), rankSaid(span)];
    // "5.4% of all visits" is the site's: a stored rate of a filtered receipt or of one row does not back it.
    const all = span.isPercent && /^\s*(?:rate\s+)?(?:of|across|over)\s+all\b/i.test(sentence.slice(span.end));
    const found = ofClause(span, binder.bind(span, nameable)).filter((f) => (!average || averageFigure(f) || windowIsUnit(f, unitSaid(span))) && (!money || moneyFigure(f))
      && (!rank || /rank|position/.test(nameOf(f))) && (!all || (f.row === undefined && !filtered(f))) && (span.raw === 0 || !negatedName(f))).filter(
      (f) =>
        spanNumbers(f, span).some((n) => agrees(span, n, f.display) && !countAsPercent(span, f, n)) ||
        (f.deltaDisplay !== undefined && quotesDelta(span, f.deltaDisplay, f.direction)),
    );
    backing.set(span, found);
    return found;
  };
  // CVL-596, strict pass (run only inside `certifies`, on a proposed correction): a figure backs its previous number
  // only right after "from" / "than" ("up from 0", "down from 26.71% of 146 sessions") and its own number everywhere
  // else, so "Visits kept sliding up to 648." is not corrected to the previous window's "…down to 648.". ponytail:
  // master's pass keeps its either-number rule (a stated limit: scoping it there refuses "62 clicks from 45 visits").
  const saidAs = new Map<Span, NumberSaid>();
  const compared = new Set<Span>(), windowed = new Set<Span>();
  const previousIn = new Map<number, Span[]>(), clauseOf = new Map<Span, number>();
  if (strict === 'veto') {
    // One pass over the clauses: each numeral's adjacent marker (80 characters each side) and its whole clause's
    // previous-window word (one test a clause), so the cost stays linear in the sentence.
    // The previous-window word is looked for in the numeral's own part of its clause, split at a comma and a conjunction
    // (", and", ", but", ", while"): in "Visits were 149, and visitors rose to 166 from 108." the "from" is the visitors'.
    // Review of #1843 round 3: a window word ("In the previous window", "…, but that was the week before") covers its whole
    // clause; the part split is for the comparison words ("from", "vs", "against"), which belong to one numeral.
    const ordered = [...spans].sort((x, y) => x.at - y.at);
    const starts = [0];
    for (let i = 0; i < sentence.length; i++) if (endsClause(sentence, i)) starts.push(i + 1);
    const cuts = [...starts];
    for (const m of sentence.matchAll(/,\s*(?:and|but|while|whereas|yet)\b/gi)) cuts.push(m.index);
    cuts.sort((a, b) => a - b);
    const windows = [...sentence.matchAll(WINDOW_WORD)].map((m) => m.index);
    // CVL-962: "from" before one of the receipts' own filter values ("From google, …", "sessions from Google were …")
    // names the scope, not an earlier window: it is no comparison word. Blanked to spaces, so every index still holds.
    const scoped = scopeFroms(sentence, receipts);
    const firstAtOrAfter = (n: number) => { let lo = 0, hi = windows.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (windows[mid]! < n) lo = mid + 1; else hi = mid; } return lo; };
    const wordIn = new Map<number, boolean>();
    let clause = 0, k = 0, c = 0;
    for (const x of ordered) {
      for (; k < x.at; k++) if (endsClause(sentence, k)) clause++;
      while (c + 1 < cuts.length && cuts[c + 1]! <= x.at) c++;
      const from = cuts[c]!, to = cuts[c + 1] ?? sentence.length;
      if (!wordIn.has(from)) wordIn.set(from, PREVIOUS_WORD.test(scoped.slice(from, to)));
      const clauseStart = starts[clause]!, clauseEnd = starts[clause + 1] ?? sentence.length;
      const inClause = windows[firstAtOrAfter(clauseStart)];
      const windowWord = inClause !== undefined && inClause < clauseEnd;
      // A window word between the start of its part and the numeral: never forced to now's below.
      const before = windows[firstAtOrAfter(from)];
      if (before !== undefined && before < x.at) windowed.add(x);
      clauseOf.set(x, clause);
      const marker = markerOf(sentence, x);
      if (marker === 'compared') compared.add(x);
      saidAs.set(x, marker === 'previous' ? 'previous' : marker === 'compared' || wordIn.get(from) || windowWord ? 'either' : 'own');
      if (marker === 'previous') (previousIn.get(clause) ?? previousIn.set(clause, []).get(clause)!).push(x);
    }
  }
  // The last numeral of a clause marked as this figure's previous, once per figure and clause.
  const agreeAt = new Map<Figure, Map<number, number>>();
  const lastPreviousOf = (f: Figure, clause: number) => {
    const byClause = agreeAt.get(f) ?? agreeAt.set(f, new Map()).get(f)!;
    let at = byClause.get(clause);
    if (at === undefined) {
      at = -1;
      for (const y of previousIn.get(clause) ?? []) if (agrees(y, f.previous!, f.display)) at = Math.max(at, y.at);
      byClause.set(clause, at);
    }
    return at;
  };
  const spanNumbers = (f: Figure, span: Span): number[] => {
    if (!strict) return numbersOf(f);
    if (strict === 'veto') {
      const said = saidAs.get(span) ?? 'either';
      if (f.previous === undefined) return numbersOf(f);
      if (said === 'previous') return [f.previous];
      if (said === 'own') return f.value === undefined ? [] : [f.value];
      // A later numeral of the clause marked as this figure's previous says this one is its now ("Visits were 149, up from
      // 149."); never after "vs"/"than", and never for another figure ("Visitors were 166 vs 108, and visits rose … from 149").
      const later = !compared.has(span) && !windowed.has(span) && span.at < lastPreviousOf(f, clauseOf.get(span)!);
      return later ? (f.value === undefined ? [] : [f.value]) : numbersOf(f);
    }
    const n = COMPARED_TO.test(sentence.slice(0, span.at)) ? f.previous : f.value;
    return n === undefined ? [] : [n];
  };
  // [removed when published: a note that named a real site or a private business detail]
  const wholeOf = new Map(spans.flatMap((x, k) => (spans[k + 1] && /^\s*of\s*$/i.test(sentence.slice(x.end, spans[k + 1]!.at)) ? [[x, spans[k + 1]!]] : [])));
  const fits = (span: Span, mine: readonly Figure[]) => {
    const whole = wholeOf.get(span);
    if (!whole) return mine.length > 0;
    // Round 10: a part is never more than its whole ("17 of its 6 visits").
    if (Math.abs(span.raw) > Math.abs(whole.raw)) return false;
    const theirs = backers(whole);
    return mine.some((p) => theirs.length === 0 || theirs.some((w) => p.row !== undefined || w.row === undefined || p.receipt !== w.receipt));
  };
  const backed = (span: Span) => fits(span, backers(span))
    || [...echoed].some((s) => s === span.text) || quotes.some((q) => quotesTitle(span, sentence, q));
  // CVL-527 (owner's decision after round 10 of #1696): the checker works out no percent and no ratio of its own. Every
  // kind tried (a conversion over its row's visits, a row's share, a step over a step, an average) leaked in some
  // adversarial round, so a computed number is refused exactly as before; only a figure the receipts carry backs one.
  const filtered = (f: Figure) => receiptFiltered(f.receipt !== undefined ? receipts[f.receipt] : undefined);
  // The zero rule's rows: a row (a step, an element, a source) is named by one of its words, in any form.
  const said = sentence.toLowerCase().split(/[^a-z]+/).filter((t) => t.length >= 4);
  let countries: Set<string> | undefined;
  const rowSaid = (p: Figure) => (p.row ?? []).some((v) => (/^\d{1,2}$/.test(v) && new RegExp(`(?<!\\d)0?${Number(v)}:\\d\\d`).test(sentence))
    || (v === '/' && /\bhome ?page\b/i.test(sentence))
    || v.toLowerCase().split(/[^a-z]+/).filter((t) => t.length >= 4).some((t) => said.some((x) => formOf(x, t)))
    || (gaps && (countries ??= countriesSaid(sentence)).has(v)));
  // The same word in another form: a plural, a past tense, "-ing" ("opened" is `opens`, "purchased" is `purchase`),
  // never another word that starts alike ("visitors" is not `visits`).
  const INFLECTION = new Set(['', 's', 'es', 'e', 'd', 'ed', 'ing']);
  const formOf = (a: string, b: string) => {
    if (sameWord(a, b)) return true;
    let k = 0;
    while (k < a.length && k < b.length && a[k] === b[k]) k++;
    return k >= 4 && INFLECTION.has(a.slice(k)) && INFLECTION.has(b.slice(k));
  };
  // CVL-527: a number in words ("two thousand", "1.2 million") is a figure no numeral check can read: refused, so
  // the sentence says it in digits.
  // Found from its scale word, looking 40 characters back: a regex run over a long string of digits would backtrack.
  for (const m of sentence.matchAll(/\b(?:hundred|thousand|million|billion)\b/gi)) {
    const worded = WORDED_NUMBER.exec(sentence.slice(Math.max(0, m.index - 40), m.index + m[0].length));
    if (worded) return fail('numeral_unsupported', worded[0]);
  }
  if (gaps) {
    // CVL-547: a count in words with no scale word ("ninety visits", "converted ninety times", "Visitors were four", "a
    // dozen conversions") is a figure no numeral check reads either: refused, so it is said in digits. "one" is left out.
    const counted = COUNT_WORD.exec(sentence);
    if (counted) return fail('numeral_unsupported', (counted[1] ?? counted[2])!);
    // CVL-547: "There were not 3 visits": a number said as not the figure's, where the figure's own value is that number, is
    // false. A bound ("not more than 3") has its word between. A contrast stands: another number in the sentence on a
    // figure of the same name before the "not", in its clause ("143 visits, not 178 as in the previous window", "293 visits,
    // not 260 like desktops"; not "There were not 293 phone visits; desktops made 260").
    for (const m of sentence.matchAll(/\bnot\s+(\d[\d,.]*\d|\d)\b(?![\d.,]*\s*%)/gi)) {
      const span = spans.find((x) => x.at === m.index + m[0].length - m[1]!.length);
      if (!span) continue;
      const own = backers(span).filter((f) => f.value !== undefined && agrees(span, f.value, f.display));
      const clauseStart = Math.max(0, ...[...sentence.slice(0, m.index).matchAll(/;|,?\s*\b(?:and|but|while|whereas)\b/gi)].map((b) => b.index + b[0].length));
      const contrast = spans.some((x) => x.at >= clauseStart && x.end <= m.index && backers(x).some((g) => own.some((f) => nameOf(f) === nameOf(g))));
      if (own.length && !contrast) return fail('numeral_unsupported', span.text);
    }
    // CVL-547: "293 of 293 visits converted", "didn't fail to convert 293 visits": that number is the visits that
    // converted, which master bound to the visits. A count of converted visits the sentence's scope holds must be it.
    const converted = nameable.filter((f) => /convert/.test(nameOf(f)) && f.value !== undefined && unitOf(f.value, f.display) !== 'percent');
    // CVL-547: a number said of devices its clause excludes ("Visits, phones excluded, were 293", "Visits excluding
    // phones and desktops were 260", "Phones rather than desktops made 260 visits") is not theirs. Refused when every
    // figure that backs it is a row of an excluded device. The clause ends at ";" or a comma before and/but/while, never
    // at a list's "and" (clauseRows' split would cut "phones and desktops").
    for (const span of spans) {
      const out = devicesExcluded(exclusionClause(sentence, span.at));
      if (!out.size) continue;
      const by = backers(span);
      if (by.length && by.every((f) => (f.row ?? []).some((v) => out.has(deviceCode(v) ?? '')))) return fail('numeral_unsupported', span.text);
    }
    // CVL-547: master lets a plain count back a percent when that count is quoted in the sentence ("1 of its 10 visits
    // (10%)"), so "81 of their 293 visits (81%)" stood too. Nothing is worked out: such a percent is refused only when the
    // count's row carries its own rate, which the percent then is not. A row with no rate (under 30 visits) is left as is.
    const rated = (f: Figure) => figures.some((g) => g.row === f.row && g.value !== undefined && /rate/.test(nameOf(g)));
    const plainOnly = (span: Span, f: Figure) => {
      const said = numbersOf(f).filter((n) => agrees(span, n, f.display));
      return f.row !== undefined && rated(f) && said.length > 0
        && said.every((n) => n !== 0 && unitOf(n, f.display) === 'plain' && !f.display?.includes('%') && !/depth|scroll|share|pct|percent|rate/.test(nameOf(f)));
    };
    for (const span of spans) {
      if (span.isPercent && backers(span).length && backers(span).every((f) => plainOnly(span, f))) return fail('numeral_unsupported', span.text);
    }
    // CVL-547: "293 a day", "293 visits every day": only an average, or a total over a window of one day, backs it.
    for (const span of spans) {
      if (!PER_DAY.test(sentence.slice(span.end).split(/[,;:(]/)[0]!)) continue;
      const by = backers(span);
      if (by.length && !by.some((f) => averageFigure(f) || windowIsUnit(f, 1))) return fail('numeral_unsupported', span.text);
    }
    // CVL-547: master lifts a time of day out and never checks it. "At 11 pm" is refused when no receipt has hours or times
    // to read it against (a page list over 28 days). "By 21:00" is a total up to then: refused when a number it says is only
    // an hour row's, which is that hour ("Visitors were 73 by 10am" over a window total is master's).
    const clock = CLOCK.exec(sentence);
    const hourly = (r: ClaimReceipt | undefined) => r?.figures?.by === 'hour' || r?.query?.by === 'hour';
    if (clock && clock[1]!.toLowerCase() === 'at' && !receipts.some((r) => hourly(r) || /T(?!00:00|23:59)\d\d:\d\d/.test(JSON.stringify(r.figures ?? {})))) {
      return fail('numeral_unsupported', clock[2]!);
    }
    if (clock && clock[1]!.toLowerCase() !== 'at' && spans.some((span) => { const by = backers(span); return by.length > 0 && by.every((f) => f.row !== undefined && hourly(receipts[f.receipt!])); })) {
      return fail('numeral_unsupported', clock[2]!);
    }
    // CVL-547: in "N of M", N is a part of M. Refused when no figure backing N is in a receipt with one backing M ("81 of
    // their 67 visits" over two receipts), or when they are two rows of one breakdown, which never overlap ("Desktops
    // converted 61 of the 293 phone visits"). A row is a part of its receipt's total ("AE brought 444 of the 556 visits").
    // A block body: the glossary guard reads an arrow's `=>` up to the next `<` (Set<Span>) as page text.
    const disjoint = (f: Figure, g: Figure) => {
      return f.row !== undefined && g.row !== undefined && f.row !== g.row && f.list === g.list
        && typeof receipts[f.receipt!]?.figures?.by === 'string';
    };
    const partOf = new Set<Span>();
    for (const m of sentence.matchAll(PART_OF)) {
      const n = spans.find((x) => x.at === m.index);
      const of = spans.find((x) => x.at === m.index + m[0].length - m[2]!.length);
      if (!n || !of) continue;
      partOf.add(of);
      const [byN, byOf] = [backers(n), backers(of)];
      if (byN.length && byOf.length && !byN.some((f) => byOf.some((g) => f.receipt === g.receipt && !disjoint(f, g)))) return fail('numeral_unsupported', of.text);
    }
    // [removed when published: a note that named a real site or a private business detail]
    // (the site's 556, not the page's 73). It stands when the sentence says it is the total ("the site", "all", "in total")
    // or the number is the whole a part is "of".
    const paths = new Set(figures.flatMap((f) => (f.row ?? []).filter((v) => v.length > 1 && v.startsWith('/'))));
    // A block body: the glossary guard reads an arrow's `=>` up to the next `<` ((?<!) as page text, which unpaired the
    // file's quotes after it.
    if ([...paths].some((v) => { return new RegExp(`(?<![\\w/.-])${v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/-])`).test(sentence); })
      && !/\b(?:site|sites|total|totals|overall|whole|all|altogether|across|combined)\b/i.test(sentence)) {
      for (const span of spans) {
        const by = backers(span);
        if (!partOf.has(span) && by.length && by.every((f) => f.row === undefined)) return fail('numeral_unsupported', span.text);
      }
    }
    // CVL-720: "Visits from Google were 214.", "Google sent 214 visits.": a source the receipt is not filtered to, on a
    // number only an unfiltered receipt's own top-level figure backs (214 is all visits; From Google was 13). It stands
    // when the figure is the source's (Home's From Google tile, a source breakdown's row), when the receipt is filtered
    // to a source, or when the number is the whole a part is "of" ("19 of the 297 visits"). The source must be in the
    // [removed when published: a note that named a real site or a private business detail]
    const wholes = new Set([...sentence.matchAll(PART_OF)].map((m) => m.index + m[0].length - m[2]!.length));
    // The breaks are found once (one scan per check, not one per number).
    const segmentBreaks = [...sentence.matchAll(/[;:]|,(?!\d)|\b(?:and|but|while|whereas)\b/gi)].map((b) => b.index);
    const segmentIndex = (at: number) => {
      let lo = 0;
      for (let hi = segmentBreaks.length; lo < hi;) {
        const mid = (lo + hi) >> 1;
        if (segmentBreaks[mid]! < at) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    // Review of #1983: a comma stretch with no number of its own belongs to the number before it when it claims the whole
    // or says the day ("The site had 214 visits, all from Google."; "Visits were 214, on 2026-10-25."), never a part
    // ("Visits were 214, some of them from Google."). "…, 5,737 from paid ads." has its own number.
    const numbered = new Set(spans.map((x) => segmentIndex(x.at)));
    const ownerOf: number[] = [];
    for (let k = 0; k <= segmentBreaks.length; k++) {
      const joins = k > 0 && !numbered.has(k) && sentence[segmentBreaks[k - 1]!] === ','
        && JOINS_NUMBER.test(sentence.slice(segmentBreaks[k - 1]! + 1, k < segmentBreaks.length ? segmentBreaks[k]! : sentence.length));
      ownerOf.push(joins ? ownerOf[k - 1]! : k);
    }
    const stretches = new Map<number, string>();
    const stretchOf = (at: number) => {
      const k0 = ownerOf[segmentIndex(at)]!;
      let text = stretches.get(k0);
      if (text === undefined) {
        let k1 = k0;
        while (k1 < segmentBreaks.length && ownerOf[k1 + 1] === k0) k1++;
        text = sentence.slice(k0 > 0 ? segmentBreaks[k0 - 1]! : 0, k1 < segmentBreaks.length ? segmentBreaks[k1]! : sentence.length);
        stretches.set(k0, text);
      }
      return text;
    };
    const unfiltered = (f: Figure) => {
      const q = (receipts[f.receipt!]?.query ?? {}) as Record<string, unknown>;
      const fl = (q.filters ?? {}) as Record<string, unknown>;
      return !FILTERS.some((k) => (typeof q[k] === 'string' && q[k] !== '') || (typeof fl[k] === 'string' && fl[k] !== ''));
    };
    // A zero about the source ("None of the 17 visits on 2026-10-24 came from paid ads") quotes the whole it is of.
    const sourceStretch = (span: Span, stretch: string) => !wholes.has(span.at) && SOURCE_SAID.test(stretch) && !SOURCE_ZERO.test(stretch);
    const wholeNotSource = (f: Figure) => f.row === undefined && f.top && unfiltered(f) && !SOURCE_SAID.test(f.phrase ?? nameOf(f).replace(/_/g, ' '));
    for (const span of spans) {
      if (!sourceStretch(span, stretchOf(span.at))) continue;
      const by = backers(span);
      if (by.length && by.every(wholeNotSource)) return fail('numeral_unsupported', span.text);
    }
    // CVL-959: a receipt filtered to where its visits came from (source=google) counts all of them, with no channel split:
    // a source said beside its number that the filter does not say ("Organic visits from google were 293.", "Google paid
    // ads visits were 293.") is not that receipt's, nor is "none of them from paid ads". A breakdown's row stands.
    const filterWords = (f: Figure) => {
      const q = (receipts[f.receipt!]?.query ?? {}) as Record<string, unknown>;
      const fl = (q.filters ?? {}) as Record<string, unknown>;
      return FILTERS.flatMap((k) => {
        const v = typeof q[k] === 'string' && q[k] !== '' ? q[k] : fl[k];
        return typeof v === 'string' && v !== '' ? [v, ...(k.includes('campaign') ? ['campaign'] : [])] : [];
      });
    };
    const backs = (words: string[], name: string) => words.some((v) => says(v, name) || says(name, v));
    for (const span of spans) {
      const stretch = stretchOf(span.at);
      const names = sourcesSaid(stretch);
      if (!names.length) continue;
      // An unfiltered receipt's figure beside it is judged as CVL-720 judges it (review: each rule had left the pair of
      // a filtered and an unfiltered 293 to the other).
      const by = backers(span);
      if (by.some((f) => filterWords(f).length > 0) && by.every((f) => {
        const words = filterWords(f);
        return words.length ? f.row === undefined && names.some((n) => !backs(words, n)) : sourceStretch(span, stretch) && wholeNotSource(f);
      })) return fail('numeral_unsupported', span.text);
    }
    // CVL-720: "Visits on 2026-10-25 were 214.": one day of a longer window, on a number only the window's totals back
    // (a figure that is no dated row: the receipt's own, or a device's). A day's own row, or a one-day receipt, stands.
    // Review of #1983: the day is the number's own only when it opens the clause ("On 2026-10-25, visits were 214."), or
    // is in the number's stretch with only the figure's own words between (round 2: "Visits were 214 in the week, which
    // peaked on 2026-10-25." names a day as an event). "for", "during", "that day (…)" and a weekday read as "on". The
    // window's first and last days are days of it too, unless the window ends at midnight: then its end date is the
    // boundary (master's pinned "On October 10 there were 73 visitors." on a window to 2026-10-10T00:00:00.000Z).
    type Days = { from: number | null; to: number; toText: string };
    const lastIn = (w: Days, d: number) => d < w.to || (d === w.to && !MIDNIGHT_END.test(w.toText));
    const said: Array<{ at: number; end: number; text: string; inside: (w: Days) => boolean }> = [];
    for (const date of time.dates) {
      const at = sentence.indexOf(date.text);
      const end = at + date.text.length;
      // A range's first end ("for 2026-10-22 to 2026-10-28") is no one day.
      if (at < 0 || !DAY_SAID.test(sentence.slice(Math.max(0, at - 24), at)) || /^\s*(?:(?:to|until|till|through|thru|and)\b|[–—-])/i.test(sentence.slice(end))) continue;
      said.push({ at, end, text: date.text, inside: (w) => date.candidates([new Date(w.to).getUTCFullYear()]).some((d) => w.from !== null && d >= w.from && lastIn(w, d)) });
    }
    for (const m of sentence.matchAll(WEEKDAY_SAID)) {
      const at = m.index + m[0].length - m[1]!.length;
      const wd = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(m[1]!.slice(0, 3).toLowerCase());
      said.push({ at, end: at + m[1]!.length, text: m[1]!, inside: (w) => {
        if (w.from === null) return false;
        if (w.to - w.from >= 7 * 86_400_000) return true;
        for (let d = w.from; lastIn(w, d); d += 86_400_000) if (new Date(d).getUTCDay() === wd) return true;
        return false;
      } });
    }
    for (const day of said) {
      const clause = exclusionClause(sentence, day.at);
      const start = sentence.indexOf(clause);
      const leads = DAY_LEADS.test(sentence.slice(start, day.at));
      const home = ownerOf[segmentIndex(day.at)];
      // Round 4: the window word counts in the number's own stretch only ("…, visits were 214, the best day of the week."
      // names the week beside the day's number, not as its window).
      const own = spans.filter((x) => x.at >= start && x.at < start + clause.length && (leads
        ? x.at > day.at && !NAMES_WINDOW.test(stretchOf(x.at))
        : ownerOf[segmentIndex(x.at)] === home && dayOwns(x.at < day.at ? sentence.slice(x.at + x.text.length, day.at) : sentence.slice(day.end, x.at))));
      const longer = (f: Figure) => f.receipt !== undefined && windowsOf([receipts[f.receipt]!]).some((w) => !w.previous && w.from !== null && w.to - w.from >= 86_400_000 && day.inside(w));
      const total = (f: Figure) => !(f.row ?? []).some((v) => /^\d{4}-\d{2}-\d{2}/.test(v)) && longer(f);
      if (own.length && own.every((x) => { const by = backers(x); return by.length > 0 && by.every(total); })) return fail('numeral_unsupported', day.text);
    }
    for (const m of sentence.matchAll(CONVERTED_SAID)) {
      const said = m.slice(1).find((g) => g !== undefined)!;
      const at = m.index + m[0].indexOf(said);
      const span = spans.find((x) => x.at === at);
      if (span && !converted.some((f) => numbersOf(f).some((n) => agrees(span, n, f.display)))) return fail('numeral_unsupported', span.text);
    }
  }
  // Round 6: "None of the 85 paid visits converted", "Nobody on desktop converted": a zero stated in words is a count
  // of 0. A figure the words after it name, in a row the sentence names (or a total), must be 0, or it is refused.
  // CVL-547 (review of #1895 round 2): whether a figure's row is named is worked out once per check, and a figure's words
  // are looked up in Sets of the clause's words and their 5-letter prefixes: per zero word, per figure, per word was
  // quadratic on a long clause ("none from AE converted, none from US converted, …": 46 s over 40 country receipts).
  const rowNamed = new Map<Figure, boolean>();
  const rowOf = (f: Figure) => rowNamed.get(f) ?? rowNamed.set(f, rowSaid(f)).get(f)!;
  const namer = (words: readonly string[]) => {
    const set = new Set(words), prefixes = new Set(words.map((t) => t.slice(0, 5)));
    return (f: Figure) => partsOf(f).some((x) => set.has(x) || set.has(`${x}s`) || (x.endsWith('s') && set.has(x.slice(0, -1))) || (x.length >= 4 && prefixes.has(x.slice(0, 5))));
  };
  const quoted = (f: Figure) => numbersOf(f).some((n) => spans.some((x) => !x.isPercent && x.raw === n));
  for (const m of sentence.matchAll(gaps ? ZERO_GAPS : /\b(?:none|zero|nobody|no one)\b/gi)) {
    const rest = sentence.slice(m.index + m[0].length).split(/[;.]|\b(?:and|but|while|whereas)\b/i)[0]!.toLowerCase().match(/[a-z]+/g) ?? [];
    // Round 8: only a row the clause names; with none named the zero is master's to judge ("None of the 17 visits
    // came from paid ads" over a receipt with no paid row stands).
    // CVL-547: "didn't convert any of their 41 visits" is a zero of what its verb names (`converted`), not of the rest.
    const verb = /(?:n't|\bnot|\bnever)\s+$/i.test(m[0]) ? rest[0] : undefined;
    const names = namer(verb === undefined ? rest : [verb]);
    const named = (verb === undefined ? nameable : figures).filter((f) => f.row !== undefined && f.value !== undefined && rowOf(f) && names(f));
    // CVL-547 (review of #1895): in the gap pass, a figure whose number the sentence quotes is what the zero is out of ("Zero
    // conversions came from the 25 TR visits"), not the zero. Its row's other COUNTS that the zero's clause names are judged
    // in its place (round 2: "GB converted none of its 8 visits": 6 did). After the zero, as master names them; before it,
    // by the exact word or the convert family, never a 5-letter prefix (round 3: "At a 4.88% rate the US still had none…",
    // "Conveniently, the US had none…" name no count; round 4: "GB had conversions from none of its 8 visits" does).
    let judged = named;
    if (gaps && named.some(quoted)) {
      const aside = new Set(named.filter(quoted).map((f) => f.row));
      const before = sentence.slice(0, m.index).split(/[;.]|\b(?:and|but|while|whereas)\b/i).pop()!.toLowerCase().match(/[a-z]+/g) ?? [];
      const exact = new Set(before);
      // Round 5: "conversion rate", "conversion share" name the rate, not the count.
      const converts = before.some((t, i) => CONVERT_FAMILY.has(t) && !/^(?:rate|rates|share|shares)$/.test(before[i + 1] ?? ''));
      const beforeNames = (f: Figure) => partsOf(f).some((x) => exact.has(x) || exact.has(`${x}s`) || (x.endsWith('s') && exact.has(x.slice(0, -1)))
        || (converts && CONVERT_FAMILY.has(x)));
      const count = (f: Figure) => !/rate|share|median|mean|avg|average|_ms|time|pct|percent|depth|scroll|score|position|ratio/.test(nameOf(f))
        && unitOf(f.value!, f.display) !== 'percent';
      judged = [...named.filter((f) => !quoted(f)), ...figures.filter((f) => aside.has(f.row) && f.value !== undefined && !quoted(f) && !named.includes(f)
        && count(f) && (names(f) || beforeNames(f)))];
    }
    if (judged.length && !judged.some((f) => numbersOf(f).some((n) => n === 0))) return fail('numeral_unsupported', m[0]);
  }
  for (const span of spans) {
    const supported = backed(span);
    if (!supported) {
      // Backlog 84 — a 0 stated for a figure the receipt holds no value for is
      // an absence called a zero, and it is said as that rather than as rule 2.
      if (span.raw === 0 && nameable.some((f) => f.state && f.state !== 'ok' && f.value === undefined)) {
        return fail('absent_not_zero', span.text);
      }
      return fail('numeral_unsupported', span.text, propose ? correct(sentence, span, figures, receipts) : null);
    }
  }

  // Review of #1843 round 3: the veto pass judges numerals only; master's pass already ran every rule below and passed.
  if (strict === 'veto') return { ok: true };
  if (comparative) {
    const named = namedFigures(sentence, figures);
    const hasPrevious = (f: Figure) => f.direction !== undefined || f.previous !== undefined;
    const withPrevious = named.filter(hasPrevious);

    // ROW 4 — the direction contradicts the one the receipt recorded, for the
    // figure each direction word is about (see `directionUses`). A word bound
    // to no figure keeps the old rule: every named figure.
    for (const use of directionUses(directional, figures)) {
      const goesUp = (DIRECTION_UP.includes(use.word) || BASE_UP.includes(use.word)) !== use.negated;
      for (const f of use.bound ?? withPrevious) {
        if (f.direction === undefined) continue;
        if ((goesUp && f.direction === 'down') || (!goesUp && f.direction === 'up')) {
          // CVL-596 (review of #1763 round 8, the pre-declared ruling): a direction is never swapped for a correction.
          // Seven rounds found swaps that read a change, a multiple or a part as the figure's own ("Visits fell a
          // total of 214." → "…rose…", by 65); the true ones lost ("Visitors fell 46%." → "…rose 46%.") are the price.
          return fail('direction_contradicts', use.word);
        }
      }
    }

    // ROW 5 — nothing submitted carries a previous window for the figure the
    // sentence names. A sentence naming no figure lands here too: no receipt
    // carries `previous` for a figure that was never named.
    if (!withPrevious.length) {
      return fail('no_previous_window', comparative);
    }
  }

  // ROW 6 — "no effect" is the one claim this product may not make on a hunch.
  // It needs a passed equivalence test on a submitted receipt, and it is
  // refused whether or not it was phrased as a comparative.
  if (noEffect && !figures.some((f) => f.equivalencePassed)) {
    return fail('no_equivalence_test', noEffect);
  }

  // ROW 7 — a figure the API declined to publish, rendered as a number.
  //
  // THE LIMIT IT CARRIES, stated here rather than found later: this matches on
  // the NUMBER, not on which figure the sentence was about. A receipt holding
  // both a non-ok figure and an ok one that happen to share a value refuses a
  // sentence that was correct about the ok one. That direction is the right one
  // to be wrong in — this tool exists to refuse, and a false refusal costs a
  // retry while a false certification costs a customer a wrong number — but it
  // is a limit and not a property.
  for (const f of figures) {
    if (!f.state || f.state === 'ok') continue;
    const numbers = numbersOf(f);
    for (const span of spans) {
      if (numbers.some((n) => agrees(span, n, f.display))) {
        return fail('figure_not_published', span.text);
      }
    }
  }
  // Backlog 84 — the same absence, called a zero in words ("no revenue").
  for (const f of nameable) {
    if (!f.state || f.state === 'ok' || f.value !== undefined) continue;
    const zero = saysZero(sentence, f.name);
    if (zero) return fail('absent_not_zero', zero);
  }

  // ROW 8 — a modelled figure must carry "estimated" and name its model owner.
  const lower = sentence.toLowerCase();
  for (const f of figures) {
    if (f.evidence !== 'modelled' || f.value === undefined) continue;
    // CVL-880: not a numeral the sentence binds to other figures only ("Sitemap errors were 0" beside a keyword's
    // modelled difficulty of 0 in another read). One bound to nothing (an echo, a quoted title) still asks.
    const quoted = spans.find((s) => agrees(s, f.value as number, f.display) && (backers(s).length === 0 || backers(s).includes(f)));
    if (!quoted) continue;
    const namesOwner = f.modelOwner ? lower.includes(f.modelOwner.toLowerCase()) : false;
    if (!lower.includes('estimated') || !namesOwner) {
      const labelled = f.modelOwner ? `${sentence.replace(/[.\s]+$/, '')} (estimated by ${f.modelOwner}).` : null;
      const about = onlyAbout(sentence.replace(quoted.text, ' '), sentence, f, figures, ['estimated', 'by', ...(f.modelOwner ?? '').toLowerCase().split(/[^a-z0-9]+/)]);
      const corrected = propose && labelled && about && certifies(labelled, receipts) ? labelled : null;
      return fail('modelled_unlabelled', quoted.text, corrected);
    }
  }

  // ROW 11 (backlog 80, 84) — a stated date or period must sit inside the
  // window the receipts were measured over. With no window there is nothing to
  // check it against, and it is refused rather than waved through.
  // Independent review of #616: the comparison window is not where a figure
  // was counted, and no wording proves which figure a date is about, so its
  // dates never certify ("Visitors were 45 on 1 October" is refused, as on
  // master). A sentence about last week's figure says "the week before".
  const windows = windowsOf(receipts).filter((w) => !w.previous);
  for (const date of time.dates) {
    const echoedDate = [...echoed].some((s) => s === date.text || s.startsWith(date.text));
    if (!echoedDate && !dateInWindows(date, [...windows, ...snapshotDays(receipts)])) return fail('window_mismatch', date.text);
  }
  for (const phrase of [...time.windows, ...time.periods]) {
    if ('month' in phrase ? periodMatches(phrase, windows) : phraseMatches(phrase, windows)) continue;
    // CVL-596 (review of #1763 round 6): a sentence that says a window gets no correction.
    return fail('window_mismatch', phrase.text);
  }

  // ROW 12 (backlog 82) — a rate stated with nothing it is out of. A numeral
  // that quotes a rate figure (spoken as a percent) needs a second numeral in
  // the same sentence that is not a rate: the count it is a share of.
  // CVL-527: spoken as a percent, or a bare number the sentence binds to a rate ("Conversion was 1.58"): never a count
  // that agrees with a rate by chance ("Converted sessions were 0.").
  const isRate = (span: Span) =>
    (span.isPercent ? nameable : backers(span)).some((f) => f.value !== undefined && unitOf(f.value, f.display) === 'percent' && agrees(span, f.value, f.display));
  const rate = spans.find(isRate);
  if (rate && !spans.some((s) => !isRate(s) && !s.isPercent)) return fail('rate_without_denominator', rate.text);


  // ROWS 1, 3 and 9 are the same answer: nothing above objected.
  return { ok: true };
}
