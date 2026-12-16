/**
 * CVL-65 / S3 — revenue promotion at ingest (PRD "Revenue" + A9).
 * Purchase-mapped events may carry an amount (`amount`, or the autocapture
 * alias `value`; `amount` wins when both are present) plus an ISO-4217
 * `currency`. Valid pairs are promoted to properties.revenue — the field the
 * read path already aggregates. Anything invalid (non-finite, <= 0, missing
 * or unknown currency) stores the row WITHOUT promotion: the event still
 * counts its stage, revenue stays absent (absent = hidden, never fabricated).
 *
 * Promotion never converts between currencies. The READ path does not split
 * by currency yet: stageRevenueSums (packages/db/src/analytics.ts) sums
 * properties.revenue across every currency in the window, so a mixed-currency
 * workspace currently shows one meaningless combined figure. Per-currency
 * aggregation is S4's job (PRD "Revenue": aggregate per currency, never sum
 * across currencies) — this module only guarantees the stored pair.
 */

// Intl's currency list IS the ISO-4217 active-code set (ES2022 runtime).
const ISO_4217 = new Set<string>(Intl.supportedValuesOf('currency'));

/**
 * [removed when published: a note that named a real site or a private business detail]
 * Null: no usable code. A code is three letters of A to Z; a letter of another alphabet is not upper-cased into one
 * ("ınr" would become INR here and not in a database), so every place that holds the rule answers alike. The cases:
 * packages/db/tests/fixtures/currency-rule-cases.ts. The rule has no list of currencies: ingest asks ISO_4217 as well.
 */
export function currencyCode(sent: unknown): string | null {
  if (typeof sent !== 'string') return null;
  const text = sent.trim();
  if (!/^[A-Za-z]{3}$/.test(text)) return null;
  const code = text.toUpperCase();
  return code === 'DHS' ? 'AED' : code;
}
/** The code ingest stores: the rule's, when it is an active ISO-4217 code. */
const storedCode = (sent: unknown): string | null => {
  const code = currencyCode(sent);
  return code !== null && ISO_4217.has(code) ? code : null;
};

/** Mutates props: sets revenue + normalized currency when the payload qualifies. */
export function promoteRevenue(props: Record<string, unknown>): void {
  // An explicit `revenue` (the legacy currency-less contract) wins — but only
  // when it is VALID. The public key ships in the snippet, so anyone can post
  // a negative / zero / Infinity revenue; an invalid one is stripped here and
  // the amount+currency path below gets its chance, exactly as if the client
  // had never sent the field.
  if (typeof props.revenue === 'number') {
    if (Number.isFinite(props.revenue) && props.revenue > 0) {
      // [removed when published: a note that named a real site or a private business detail]
      // read stays exactly as sent, and none is made up: a reading shows that revenue as "currency unknown".
      const code = storedCode(props.currency);
      if (code !== null) props.currency = code;
      return;
    }
    delete props.revenue;
  }
  const raw = props.amount !== undefined ? props.amount : props.value;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return;
  const currency = storedCode(props.currency);
  if (currency === null) return;
  props.revenue = raw;
  props.currency = currency;
}
