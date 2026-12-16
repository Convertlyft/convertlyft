import type { ToolSpec, ToolInputSchema } from './spec';

/**
 * AGENT SURFACE S11 — SEO RESEARCH ON ANY DOMAIN, AND USAGE ON REQUEST
 * (decisions D17, D25/P13, D31; owner 2026-10-08).
 *
 * THE EIGHT D17 TOOLS. Each is one task over endpoints the SEO room already
 * buys from (no blanket wrap), and each takes any domain or search. They buy on
 * Convertlyft's DataForSEO account with NO per-call yes (D17 as amended): the
 * spend control is the daily ceilings the room's paid pulls already pass — this
 * site's own ceiling and 0245's platform ceiling — checked
 * before anything is bought. The answer is stored, so the same call again reads
 * it for free; `refresh: true` buys a new one.
 *
 * WHY `write` UNDER `seo:write`. Q9 made the room's two paid steps "a capped
 * write" under `seo:write`; these eight spend the same way, so they carry the
 * same class and the same opt-in: a token without the SEO box ticked is refused
 * on scope before anything is bought, and with it the call runs (no draft).
 *
 * `cvl_usage` reads what all of that used, plus the answer sizes D31 moved out
 * of every result.
 */
const obj = (properties: Record<string, unknown>, required: string[] = []): ToolInputSchema =>
  ({ type: 'object', properties, ...(required.length ? { required } : {}) }) as ToolInputSchema;

const domain = { type: 'string', maxLength: 253, description: 'A site’s bare hostname, like example.com. Any site, not only this workspace’s.' } as const;
const keyword = { type: 'string', maxLength: 120, description: 'One search, as typed.' } as const;
const locale = {
  location_code: { type: 'integer', minimum: 1, description: 'Country as a location code (e.g. 2784 for the United Arab Emirates). Omit for this site’s primary market, or the United States (2840) when none is set.' },
  language_code: { type: 'string', maxLength: 3, description: 'Language, like en. Omit for the market’s own.' },
} as const;
const refresh = { type: 'boolean', description: 'Buy a fresh answer instead of reading the stored one. Default false: the same question asked again is read back at once.' } as const;

const ANY_DOMAIN_NOTE =
  ' Research is included in the plan, inside this site’s daily limit for paid search data, with no per-call confirmation. The answer is stored, so asking the same question again is instant (refresh: true buys again). cvl_usage shows what was used.';

/**
 * Backlog #90 — the spend class's two inputs, on every paid call: a dry run
 * that buys nothing, and the caller's own ceiling.
 */
export const SPEND_INPUTS = {
  dry_run: { type: 'boolean', description: 'true: buy nothing; answer how much of today’s limit is used (rounded) and whether this call fits (fits_today).' },
  confirm_cost: { type: 'integer', minimum: 0, description: 'Nothing is charged per call; on some plans a call estimated above this number is refused and buys nothing.' },
} as const;

const PRICE_NOTE =
  ' Included in the plan, inside this site’s daily limit. dry_run: true gives, without buying, how much of today’s limit is used (rounded) and whether this call fits (fits_today).';

const research = (name: string, title: string, description: string, inputSchema: ToolInputSchema): ToolSpec => ({
  name,
  title,
  description: description + ANY_DOMAIN_NOTE + PRICE_NOTE,
  inputSchema: { ...inputSchema, properties: { ...inputSchema.properties, ...SPEND_INPUTS } } as ToolInputSchema,
  class: 'write',
  surfaces: ['mcp', 'rest'],
  scopes: ['seo:write'],
  executesWithScope: 'seo:write',
  narrowWith: ['limit'],
  untrustedContent: true,
});

export const RESEARCH_TOOL_NAMES = [
  'cvl_seo_serp',
  'cvl_seo_keyword_ideas',
  'cvl_seo_keyword_metrics',
  'cvl_seo_domain_overview',
  'cvl_seo_competitor_gap',
  'cvl_seo_backlink_profile',
  'cvl_seo_link_gap',
  'cvl_seo_ai_mentions',
  // CVL-446 #19, appended. Its spec is RANKED_KEYWORDS_SPEC, at the END of the catalogue (route-lock order).
  'cvl_seo_ranked_keywords',
  // CVL-621 #2, appended. Its spec is REFERRING_DOMAINS_SPEC, at the END of the catalogue.
  'cvl_seo_referring_domains',
  // CVL-853, appended. Its spec is LONG_TAIL_SPEC, at the END of the catalogue.
  'cvl_seo_long_tail',
] as const;

export const RESEARCH_TOOL_SPECS: readonly ToolSpec[] = [
  research('cvl_seo_serp', 'Google results for a search',
    'The live first page of Google results for one search in one country: position, address, domain and title of each organic result, the "People also ask" questions, and every other block the page held — ads, AI overview, map pack, video and the rest — as features, typed by the provider. Ads and other blocks take places, so the first page can hold fewer than 10 organic results; organic_note says so. Google answers some results through its redirect: their url is null, or built from the result’s breadcrumb (url_from: breadcrumb) when that names the whole path. Then the answer carries serp_id: the same call again with it, a few minutes later, gives every real address, for free.',
    obj({
      keyword, ...locale,
      device: { type: 'string', enum: ['desktop', 'mobile'], description: 'Default: the device this site’s Rankings use, else desktop. The answer’s question.device says which.' },
      serp_id: { type: 'string', maxLength: 64, description: 'The serp_id an earlier answer for this same search gave: reads its page with every address (free). serp_status says pending, done or failed.' },
      refresh,
    }, ['keyword'])),
  research('cvl_seo_keyword_ideas', 'Keyword ideas',
    'Searches around one seed: searches that contain the seed (mode suggestions, the default: stays on the seed), what Google lists beside it (related), or the provider’s ideas in the same topic (ideas: wider, and often off-topic for a short seed) — each with monthly volume, difficulty, cost per click and intent as the provider estimates them.',
    obj({ keyword, mode: { type: 'string', enum: ['ideas', 'suggestions', 'related'] }, limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Rows at most. Default 50.' }, ...locale, refresh }, ['keyword'])),
  research('cvl_seo_keyword_metrics', 'Volume and difficulty of searches',
    'For searches you name: monthly volume, difficulty, intent and the last 12 months of volume, as the provider estimates them. Every search named gets a row; one the provider holds nothing for has null figures and a reason. A list longer than `limit` is answered a page at a time: `remaining` counts the rest and `next` asks for them.',
    obj({
      keywords: { type: 'array', items: { type: 'string', maxLength: 120 }, maxItems: 1000, description: 'One or more searches, at most 1000, each at most 120 characters.' },
      limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Searches answered in this call, at most. Default 200.' },
      history: { type: 'boolean', description: 'false leaves out the 12 months of volume. Default true.' },
      ...locale, refresh,
    }, ['keywords'])),
  research('cvl_seo_domain_overview', 'A domain at a glance',
    'Any site’s organic footprint in one country: how many searches it ranks for, how many of those in the top 3, and the provider’s estimate of its monthly search traffic.',
    obj({ domain, ...locale, refresh }, ['domain'])),
  research('cvl_seo_competitor_gap', 'Searches a competitor wins and a site does not',
    'The searches one competitor ranks for that the site does not, best competitor positions first, with monthly volume and the competitor’s ranking page.',
    obj({ domain, competitor: { ...domain, description: 'The competitor’s bare hostname.' }, limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Rows at most. Default 50.' }, ...locale, refresh }, ['domain', 'competitor'])),
  research('cvl_seo_backlink_profile', 'Backlink profile',
    'Any site’s backlink headline counts from the provider’s link index: referring domains, backlinks, broken backlinks, referring pages and when it was first seen.',
    obj({ domain, refresh }, ['domain'])),
  research('cvl_seo_link_gap', 'Sites that link to competitors and not to you',
    'Referring domains that link to one or more of the named competitors and not to the site, with which competitors each links to, its spam score and rank.',
    obj({ domain, competitors: { type: 'array', items: { type: 'string', maxLength: 253 }, maxItems: 20, description: 'Up to 20 competitor hostnames.' }, limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Rows at most. Default 50.' }, refresh }, ['domain', 'competitors'])),
  research('cvl_seo_ai_mentions', 'Mentions in AI answers',
    'Whether AI assistants name a site: answers from the provider’s tracked panel of prompts, each with the platform, the question, whether the site was mentioned and an excerpt. A sample of tracked answers, not every answer an assistant gives.',
    obj({ domain, limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Answers at most. Default 25.' }, refresh }, ['domain'])),
];

export const USAGE_TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: 'cvl_usage',
    title: 'Usage and budget',
    description:
      'What this site has used and what is left of its plan: the month’s allowances (SEO content briefs, Google rankings tracked, competitors to track — used and left, refilled on the 1st), how much of today’s limit for paid search data is used and whether paid work is paused, the SEO research answers bought and stored this month, and how many answers the tools gave and their size in tokens. Read from stored rows; nothing is bought.',
    inputSchema: obj({}),
    class: 'read',
    surfaces: ['mcp', 'rest'],
    scopes: ['reports:read'],
  },
];

/** CVL-446 #19: what a domain ranks for. Appended at the END of the catalogue, outside RESEARCH_TOOL_SPECS. */
export const RANKED_KEYWORDS_SPEC: ToolSpec = research('cvl_seo_ranked_keywords', 'Searches a domain ranks for',
  'The searches any site ranks for in the top 30 in one country, as the provider’s index holds them, biggest search first: each with the position, the ranking page, and monthly volume, difficulty and intent as the provider estimates them. For this site’s own searches as Google reports them, cvl_seo_search_console (free) is the measured read; this one also works for a competitor or a site with no Search Console. Empty rows with a reason when the provider holds nothing for the domain.',
  obj({ domain, limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Rows at most. Default 50.' }, ...locale, refresh }, ['domain']));

/** CVL-621 #2: the sites that link to a site. Appended at the END of the catalogue, outside RESEARCH_TOOL_SPECS. */
export const REFERRING_DOMAINS_SPEC: ToolSpec = research('cvl_seo_referring_domains', 'Sites that link to a site',
  'The sites that link to any site, from the provider’s link index, best-ranked first: each with the day it was first seen (and lost, if it was), its rank and spam score (0–100, the provider’s estimates), and of the links the provider describes how many are nofollow and how many are not (ugc and sponsored marks are counted apart, never as followed for sure). `since` keeps only the sites first seen on or after a day: what a jump in linking sites between two backlink snapshots is made of, and whether it is spam. A page at a time: next_cursor asks for the next one.',
  obj({
    domain,
    limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Rows at most. Default 50.' },
    cursor: { type: 'string', maxLength: 12, description: 'The next_cursor of the page before, for the next page.' },
    since: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Only sites first seen on or after this day (YYYY-MM-DD), like the day of the snapshot before a jump.' },
    refresh,
  }, ['domain']));

/** CVL-853 (owner 8 Nov): deep research for tail searches. Appended at the END of the catalogue, outside RESEARCH_TOOL_SPECS. */
export const LONG_TAIL_SPEC: ToolSpec = research('cvl_seo_long_tail', 'Long-tail searches from seed searches',
  'Deep research for tail searches, not head ones: up to 10 seeds in one call. Each seed is grown through the searches that contain it and the searches Google lists beside it (three steps out), joined by the "People also ask" questions of results pages this site already stored (free). Rows are merged, each naming the seeds and pulls it came from (suggestions, related, people_also_ask), kept at min_words or more, and ranked by score = volume ÷ (difficulty + 1), as the provider estimates them; a row without both figures has score null and sorts last, and max_difficulty and min_volume never drop a row whose figure is missing. this_site is this site’s own latest rank check for the search, null when it never checked it. filtered_out counts what the filters left out.',
  obj({
    seeds: { type: 'array', items: { type: 'string', maxLength: 120 }, minItems: 1, maxItems: 10, description: '1 to 10 seed searches, each at most 120 characters.' },
    min_words: { type: 'integer', minimum: 1, maximum: 10, description: 'Keep searches of at least this many words. Default 4.' },
    max_difficulty: { type: 'integer', minimum: 0, maximum: 100, description: 'Leave out searches harder than this (0–100). Default: no limit.' },
    min_volume: { type: 'integer', minimum: 0, description: 'Leave out searches with fewer searches a month than this. Default: no limit.' },
    limit: { type: 'integer', minimum: 1, maximum: 200, description: 'Rows at most. Default 100.' },
    ...locale, refresh,
  }, ['seeds']));
