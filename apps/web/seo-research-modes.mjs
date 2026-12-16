// SEO room wave 2, P1 — keyword research MODES, the three questions open-seo
// lets an owner ask of one seed word.
//
//   ideas        "Category ideas": searches in the same topic (keyword_ideas).
//                What research has always asked, and still the default.
//   suggestions  "Phrase match": searches that contain the seed (keyword_suggestions).
//   related      "People also search for": what Google lists beside the seed's
//                results (related_keywords, items wrapped in keyword_data).
//
// ONE PAID CALL PER PRESS, WHICHEVER MODE. open-seo's "Auto" blends two calls;
// it is not offered here, because a press that quietly buys twice is a price
// the confirm did not show. All three are the same Labs family, billed per task
// plus per returned row, so the gate's estimate (0.012 + 0.00012 per row) is the
// same pinned Labs rate the research press has always been quoted at.
import { KEYWORD_IDEAS_PATH, KEYWORD_SUGGESTIONS_PATH, RELATED_KEYWORDS_PATH } from './seo-client.mjs';
import { numOrNull, strOrNull } from './seo-guards.mjs';

export const RESEARCH_MODES = ['ideas', 'suggestions', 'related'];

/** A mode the press may ask for; anything else is a refusal, never a guess. */
export function cleanResearchMode(value) {
  if (value == null || value === '') return 'ideas';
  const mode = String(value);
  if (!RESEARCH_MODES.includes(mode)) {
    throw new Error('Research asks for ideas, phrase matches or related searches. Nothing was bought.');
  }
  return mode;
}

/** The provider path and the one task to post, for a mode. */
export function researchRequest(mode, { seed, locationCode, languageCode, limit }) {
  const locale = { location_code: locationCode, language_code: languageCode, limit };
  if (mode === 'suggestions') {
    return { path: KEYWORD_SUGGESTIONS_PATH, task: { keyword: seed, ...locale } };
  }
  if (mode === 'related') {
    // depth 3 is open-seo's: the seed's related searches, theirs, and theirs.
    return { path: RELATED_KEYWORDS_PATH, task: { keyword: seed, depth: 3, ...locale } };
  }
  return { path: KEYWORD_IDEAS_PATH, task: { keywords: [seed], ...locale } };
}

/** The keyword item inside one returned row: related_keywords wraps it. */
export function researchItem(row) {
  return row?.keyword_data ?? row;
}

/**
 * The rows of one paid reply, as the room reads them.
 *
 * THE ITEM IS STORED WHOLE. A pull is bought once and kept forever; a mapper
 * that kept five keys threw away the twelve-month trend, the competition
 * figures and the intent spread paid for in the same request. The named keys
 * are the read contract (older rows have only those), and `raw` carries the
 * rest. Labs nests the rows under result[0].items (sandbox-probed).
 */
export function researchRows(results) {
  return (results ?? []).flatMap((r) => r?.items ?? []).map(researchItem).map((item) => ({
    keyword: item?.keyword ?? null,
    volume: numOrNull(item?.keyword_info?.search_volume),
    kd: numOrNull(item?.keyword_properties?.keyword_difficulty),
    cpc: numOrNull(item?.keyword_info?.cpc),
    intent: item?.search_intent_info?.main_intent ?? null,
    competition: numOrNull(item?.keyword_info?.competition),
    competitionLevel: strOrNull(item?.keyword_info?.competition_level),
    lowBid: numOrNull(item?.keyword_info?.low_top_of_page_bid),
    highBid: numOrNull(item?.keyword_info?.high_top_of_page_bid),
    // 12 monthly points, oldest first as the provider sends them.
    monthlySearches: Array.isArray(item?.keyword_info?.monthly_searches) ? item.keyword_info.monthly_searches : null,
    foreignIntent: Array.isArray(item?.search_intent_info?.foreign_intent) ? item.search_intent_info.foreign_intent : null,
    raw: item ?? null,
  })).filter((r) => r.keyword);
}

/**
 * Store a research pull, and its mode with it.
 *
 * THE PULL IS ALREADY PAID FOR when this runs, so it must land whatever the
 * schema says. Before migration 0223 there is no `mode` column; the insert is
 * then made without it rather than failing — a pull bought and metered but
 * never stored would be the one outcome with no undo. Returns the new row id.
 */
export async function storeResearchPull(pool, { ws, seed, locationCode, languageCode, results, costUsd, mode }) {
  const values = [ws, seed, locationCode, languageCode, JSON.stringify(results), costUsd];
  try {
    const { rows } = await pool.query(
      `insert into seo_keyword_research
         (workspace_id, seed, location_code, language_code, results, cost_usd, taken_on, mode)
       values ($1, $2, $3, $4, $5::jsonb, $6, current_date, $7) returning id`,
      [...values, mode],
    );
    return rows[0]?.id;
  } catch (error) {
    if (error?.code !== '42703') throw error;
    const { rows } = await pool.query(
      `insert into seo_keyword_research
         (workspace_id, seed, location_code, language_code, results, cost_usd, taken_on)
       values ($1, $2, $3, $4, $5::jsonb, $6, current_date) returning id`,
      values,
    );
    return rows[0]?.id;
  }
}
