/**
 * The words that make a control a way to act: buy, book, get in touch. One list, read by the
 * cold-CTA rule (rules-heatmaps.ts, cro.cold-cta) and by the click map's player
 * (packages/tracker/src/rec-heat.ts), so the controls the landing outlines are the ones the finding means.
 *
 * `enquir\w*` (2026-10-19): it was `enquir` between two `\b`, which no word matches ("Enquire", "enquiry"),
 * so an Enquire button never counted as a way to act.
 */
export const CTA_TEXT =
  /\b(add to (cart|bag|basket)|buy|purchase|checkout|order|contact|whatsapp|call|book|enquir\w*|inquir\w*|get (a )?(quote|started|in touch)|sign ?up|subscribe|request|apply|donate|start)\b/i;
