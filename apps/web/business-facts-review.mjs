// CVL-750 S2 (owner Q98, 3 Nov: "a place with a recommendation, yes / no or edit"): what Settings → Business facts
// recommends for each stored fact, and which group its card sits in. Pure, and read only from the stored row: no model
// writes a recommendation, and it never adds a fact or a word from outside the store. The words are the dashboard's
// (owner-words BUSINESS_FACTS); this answers with codes and the stored reason.
//
// Order (SEO v2 Lead, 3 Nov):
// 1. No amount kept: "Edit", and Yes is not offered, whatever the reason. Such a price cannot be accepted as it is.
// 2. The confirm reason alone: "Use". The extractor stores it only when no other rule applies, so it means nothing
//    doubtful was found.
// 3. Any other reason, or none: "Don't use as it is", and the why is the stored reason's own words.
import { CONFIRM_REASON, CURRENCIES } from './business-facts-extract.mjs';

const amountKept = (value) => {
  const n = value && typeof value === 'object' ? value.amount : null;
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
};

/** @returns {{ action: 'edit', yes_offered: false } | { action: 'use', yes_offered: true } | { action: 'dont', yes_offered: true, why: string | null }} */
export function factRecommendation(fact) {
  if (fact?.kind === 'service_price' && !amountKept(fact.value)) return { action: 'edit', yes_offered: false };
  if (fact?.held_reason === CONFIRM_REASON) return { action: 'use', yes_offered: true };
  return { action: 'dont', yes_offered: true, why: typeof fact?.held_reason === 'string' ? fact.held_reason : null };
}

const DECIDED = new Set(['confirmed', 'overridden', 'hidden']);

const BASES = ['exact', 'from', 'range'];
const UNIT_MAX = 60;
/**
 * CVL-750 S3: the owner's own price, as Edit and Add accept it (checked at the door): an amount above 0, a currency the
 * extractor knows, a basis (exact, from, range; a range's max above its amount), an optional unit of 60 characters or
 * fewer. Answers { value } (normalised, conditions empty) or { error } (one plain sentence).
 */
export function ownPriceValue(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return { error: 'A price is needed: an amount, a currency and a basis.' };
  if (typeof v.amount !== 'number' || !Number.isFinite(v.amount) || v.amount <= 0) return { error: 'The amount must be a number above 0.' };
  if (!CURRENCIES.includes(v.currency)) return { error: `The currency must be one of ${CURRENCIES.join(', ')}.` };
  if (!BASES.includes(v.basis)) return { error: 'The price is exact, a starting price (from) or a range.' };
  const value = { amount: v.amount, currency: v.currency, basis: v.basis, conditions: [] };
  if (v.basis === 'range') {
    if (typeof v.max !== 'number' || !Number.isFinite(v.max) || v.max <= v.amount) return { error: 'A range needs a top amount above its lowest one.' };
    value.max = v.max;
  }
  if (v.unit != null && v.unit !== '') {
    if (typeof v.unit !== 'string' || v.unit.trim().length > UNIT_MAX) return { error: `The unit is ${UNIT_MAX} characters or fewer.` };
    value.unit = v.unit.trim();
  }
  return { value };
}

/**
 * What a product may use of a fact (plan "What the products use"), for the decision kinds (prices; licences and policies
 * with S10): the owner's own value while overridden, the crawled value while confirmed and still on the site, nothing
 * otherwise. A price the owner added (no crawled row) is used only while its latest answer leaves it 'added' and names
 * this very override row (review L2 of #2132: Undo of Add, or No, leaves it 'removed'; an older row is history). The Q101
 * kinds (hours, contact, ...) are used as found when usable. Nothing reads this yet: briefs (S5) and Ask (S6) will.
 */
export function useFact(fact, override = null, latest = null) {
  if (!fact) {
    return override?.not_on_site === true && override.value && latest?.state_after === 'added' && latest.override_id === override.id ? override.value : null;
  }
  if (fact.state === 'overridden') return fact.usable === true && override?.value ? override.value : null;
  if (fact.state === 'confirmed') return fact.usable === true ? fact.value : null;
  if (fact.kind !== 'service_price' && fact.state === 'found' && fact.usable === true) return fact.value;
  return null;
}

/** The card's group: To decide ('decide'), Decided, or In use, found on your site ('inUse'). Null: not listed (S4's stale and retired). */
export function factGroup(fact) {
  if (DECIDED.has(fact?.state)) return 'decided';
  if (fact?.state === 'conflicting') return 'decide';
  if (fact?.state === 'found') return fact.usable === true ? 'inUse' : 'decide';
  return null;
}
