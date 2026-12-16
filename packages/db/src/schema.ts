export const DEFAULT_FUNNEL_NAME = 'My first funnel';

export const DEFAULT_STAGES: ReadonlyArray<{ key: string; name: string; position: number }> = [
  { key: 'awareness', name: 'Awareness', position: 1 },
  { key: 'interest', name: 'Interest', position: 2 },
  { key: 'consideration', name: 'Consideration', position: 3 },
  { key: 'intent', name: 'Intent', position: 4 },
  { key: 'purchase', name: 'Purchase', position: 5 },
  { key: 'loyalty', name: 'Loyalty', position: 6 },
];

export const DEFAULT_MAPPINGS: ReadonlyArray<{ event_key: string; stage_key: string }> = [
  { event_key: 'pageview', stage_key: 'awareness' },
  { event_key: 'add_to_cart', stage_key: 'intent' },
  // Both checkout keys: `checkout_start` is the documented custom key, and
  // `checkout` is what the tracker's opt-in ecommerce autocapture actually
  // emits (CVL-51). Seeding only the former left autocapture on a
  // default-created workspace with NO Intent mapping at all (CVL-66 / T7).
  { event_key: 'checkout_start', stage_key: 'intent' },
  { event_key: 'checkout', stage_key: 'intent' },
  { event_key: 'purchase', stage_key: 'purchase' },
  // S7: loyalty-stage events. A second purchase is NOT mapped here — it is
  // already visible via the repurchase metrics; referral/review are the
  // stage's events.
  { event_key: 'referral', stage_key: 'loyalty' },
  { event_key: 'review', stage_key: 'loyalty' },
];
