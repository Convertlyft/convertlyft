/**
 * CVL-544 (review of #2308): moved out of seo-draft-gate.mjs, word for word, to keep that file within the 500-line ceiling
 * (seo-money-boundary.test.ts). seo-draft-gate.mjs imports it and exports it again, so every import keeps working.
 */
/** Why a line was blanked or dropped, in the owner's words (the gate's kinds). */
export const GATE_REASON = Object.freeze({
  price: 'a price your site never states',
  percent: 'a percentage your site never states',
  numeral: 'a figure your site never states',
  time: 'a time or timing your site never states',
  guarantee: 'a guarantee your site never gives',
  policy: 'a delivery or returns term your site never states',
  claim: 'a claim your site never makes',
  name: 'a name or place your site never mentions',
  arabic: 'a line in Arabic your site never wrote',
  promise: 'a promise about rankings or traffic',
  'meta-talk': 'the writer talking about its instructions',
  slot: 'a gap the writer left for you to fill',
});
