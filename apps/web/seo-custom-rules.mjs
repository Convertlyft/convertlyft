// S25 — THE OWNER'S CUSTOM RULES, CHECKED AGAINST THE CRAWLER'S OWN DOOR.
//
// The crawler takes two lists with a crawl: `customExtract` (pull a value off
// every page) and `customSearch` (count matches, and with `negate` find the
// pages where something is MISSING). Its start route validates both with a
// strict schema, and a rule it refuses fails the WHOLE crawl with a 400 — so a
// rule saved here that the crawler would refuse is not a bad rule, it is a
// "Crawl the site" button that stops working. Every limit below is therefore
// the crawler's, copied from the place it is enforced, and this file runs
// before a rule is stored AND again before a crawl is sent.
//
// [removed when published: a note that named a real site or a private business detail]
//   src/app/api/crawl/start/route.ts  ExtractRuleSchema / ExtractRulesSchema
//   src/audit/extract.ts              EXTRACT_LIMITS
// The seam proof for S25 crawls through the real crawler with these rules, and
// tests/seo-custom-rules.test.ts pins every one of them.
//
// STRICTER THAN THE DOOR in three places, never looser. A name or an
// expression that is only spaces, and a pattern that is nothing but `(?i)`,
// pass the door and then fail on EVERY page inside the engine ("empty
// expression"). Refusing them here is the same rule said earlier.
//
// ReDoS. A pattern rule is a regular expression the crawler runs against pages
// it fetches. The crawler bounds that itself, three ways (a 250 ms budget per
// rule per page enforced inside backtracking, a match cap, a value cap); the
// only bound at its DOOR is the nested-quantifier pre-filter below, and that is
// mirrored here character for character. Nothing in Convertlyft ever RUNS an
// owner's pattern: it is compiled once here to check its syntax, which is
// linear in its length, and the length is capped. The pre-filter is itself a
// regex applied to owner input; on the longest expression allowed its worst
// case is measured in tests/seo-custom-rules.test.ts.
//
// BROWSER-SAFE ON PURPOSE: no imports. The room's rule form uses this same
// function to say what is wrong before anything is sent, so the screen and the
// server cannot disagree about what a valid rule is.

/** The crawler's numbers. Frozen: a copy that drifted is the failure this
 *  file exists to prevent. */
export const CUSTOM_RULE_LIMITS = Object.freeze({
  /** EXTRACT_LIMITS.maxRules — per list (extract and search are counted apart). */
  maxRules: 100,
  /** ExtractRuleSchema `name: z.string().min(1).max(64)`. */
  maxNameChars: 64,
  /** EXTRACT_LIMITS.maxExpressionChars. */
  maxExpressionChars: 1000,
  /** ExtractRuleSchema `attribute: z.string().min(1).max(128)`. */
  maxAttributeChars: 128,
});

export const RULE_PURPOSES = Object.freeze(['extract', 'search']);
export const RULE_KINDS = Object.freeze(['css', 'xpath', 'regex']);
export const RULE_SOURCES = Object.freeze(['raw', 'rendered']);

/** The crawler's NO_CONTROL_CHARS: a rule name becomes a CSV header and a
 *  database value, where a raw CR or NUL is a corrupt file. */
const NO_CONTROL_CHARS = /^[^\u0000-\u001f\u007f]+$/;

/** The crawler's nested-quantifier pre-filter, verbatim: a quantifier applied
 *  to a group that already contains an unbounded one — `(a+)+` and friends. */
export const NESTED_QUANTIFIER = /\([^()]*[+*][^()]*\)\s*[+*{]/;

const text = (v) => (typeof v === 'string' ? v : '');

/**
 * One rule, as the owner typed it, checked and normalised.
 *
 * Returns `{ ok: true, rule }` with exactly the fields this app stores, or
 * `{ ok: false, reason }` with one sentence the owner can act on. Never throws:
 * the form calls it on every keystroke.
 */
export function checkCustomRule(input) {
  const purpose = text(input?.purpose);
  if (!RULE_PURPOSES.includes(purpose)) {
    return { ok: false, reason: 'Choose whether this rule collects a value or searches for something.' };
  }
  const name = text(input?.name).trim();
  if (name === '') return { ok: false, reason: 'Give the rule a name. It becomes the column heading in the results.' };
  if (name.length > CUSTOM_RULE_LIMITS.maxNameChars) {
    return { ok: false, reason: `A rule name can be at most ${CUSTOM_RULE_LIMITS.maxNameChars} characters.` };
  }
  if (!NO_CONTROL_CHARS.test(name)) return { ok: false, reason: 'A rule name cannot contain line breaks or control characters.' };

  const kind = text(input?.kind);
  if (!RULE_KINDS.includes(kind)) return { ok: false, reason: 'Choose a CSS selector, an XPath, or a pattern.' };

  // NOT trimmed: in a pattern a leading or trailing space is part of what is
  // being looked for. Only an expression that is NOTHING but spaces is refused.
  const expression = text(input?.expression);
  if (expression.trim() === '') return { ok: false, reason: 'Write what the rule should look for.' };
  if (expression.length > CUSTOM_RULE_LIMITS.maxExpressionChars) {
    return { ok: false, reason: `An expression can be at most ${CUSTOM_RULE_LIMITS.maxExpressionChars} characters.` };
  }
  if (kind === 'regex') {
    // The door's own test: a leading (?i) is the crawler's case-insensitive
    // switch, not JavaScript syntax, so it is stripped before compiling.
    const pattern = expression.replace(/^\(\?i\)/, '');
    if (pattern === '') return { ok: false, reason: 'The pattern is empty once its (?i) switch is taken off.' };
    try {
      new RegExp(pattern);
    } catch {
      return { ok: false, reason: 'That pattern is not valid, so the crawler would refuse the whole crawl.' };
    }
    if (NESTED_QUANTIFIER.test(expression)) {
      return {
        ok: false,
        reason: 'That pattern repeats a group that already repeats, like (a+)+, which can take minutes on one '
          + 'page. Rewrite it without the nesting.',
      };
    }
  }

  const source = input?.source == null || input.source === '' ? 'raw' : text(input.source);
  if (!RULE_SOURCES.includes(source)) return { ok: false, reason: 'Choose the page as served or the page after its scripts run.' };

  // What to take off a matched element. A pattern has no element, so it has
  // no attribute: dropped rather than refused, because the form hides the
  // field for patterns and a stale value must not block the save.
  let attribute = kind === 'regex' ? '' : text(input?.attribute).trim();
  if (attribute.length > CUSTOM_RULE_LIMITS.maxAttributeChars) {
    return { ok: false, reason: `What to take from the element can be at most ${CUSTOM_RULE_LIMITS.maxAttributeChars} characters.` };
  }
  if (attribute !== '' && !NO_CONTROL_CHARS.test(attribute)) {
    return { ok: false, reason: 'What to take from the element cannot contain line breaks or control characters.' };
  }

  // Negation only means something to a search ("the pages where it is
  // missing"); the crawler ignores it on an extraction, so it is not sent.
  const negate = purpose === 'search' && input?.negate === true;

  return {
    ok: true,
    rule: { purpose, name, kind, expression, source, attribute: attribute === '' ? null : attribute, negate },
  };
}

/**
 * The stored rules, as the two lists the crawler's start route takes.
 *
 * Every row is checked AGAIN here, at the boundary, and a row that no longer
 * passes is LEFT OUT and named rather than sent: one rule the crawler refuses
 * would fail the whole crawl. Duplicate names and the per-list cap are held the
 * same way. Lists that are empty are omitted, so a site with no rules sends
 * exactly the body it always sent.
 */
export function crawlRulesConfig(rows) {
  const lists = { extract: [], search: [] };
  const names = { extract: new Set(), search: new Set() };
  const skipped = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const checked = checkCustomRule(row);
    if (!checked.ok) { skipped.push(String(row?.name ?? '')); continue; }
    const { rule } = checked;
    if (names[rule.purpose].has(rule.name) || lists[rule.purpose].length >= CUSTOM_RULE_LIMITS.maxRules) {
      skipped.push(rule.name);
      continue;
    }
    names[rule.purpose].add(rule.name);
    // EXACTLY the crawler's keys. Its schema is strict, so an extra key — even
    // `purpose` — is a refused crawl.
    lists[rule.purpose].push({
      name: rule.name,
      kind: rule.kind,
      expression: rule.expression,
      source: rule.source,
      ...(rule.attribute ? { attribute: rule.attribute } : {}),
      ...(rule.negate ? { negate: true } : {}),
    });
  }
  const config = {
    ...(lists.extract.length > 0 ? { customExtract: lists.extract } : {}),
    ...(lists.search.length > 0 ? { customSearch: lists.search } : {}),
  };
  return { config, count: lists.extract.length + lists.search.length, skipped };
}
