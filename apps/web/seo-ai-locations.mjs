// SEO wave 4 (B) — WHERE AN AI VISIBILITY CHECK CAN BE ASKED, AND WHERE A
// PROMPT CAN SEARCH FROM. Both lists are the data source's own documentation,
// copied here so the picker costs nothing to open.
//
// 1. The AI answers database (llm_mentions). Read 2026-10-06 from its free
//    locations_and_languages endpoint ("Your account will not be charged for
//    using this API"). 94 countries. Every one serves Google's AI Overview;
//    ChatGPT answers exist ONLY for United States / English. So an owner who
// [removed when published: a note that named a real site or a private business detail]
//    in Arabic or English, and the screen says ChatGPT is not checked there
//    rather than showing it as zero.
//
// 2. Prompt explorer web-search countries (llm_responses), checked 2026-09-30
//    by open-seo (src/shared/prompt-search-countries.ts) against the docs:
//    ChatGPT and Perplexity take any ISO 3166-1 alpha-2 code; Claude takes the
//    finite list below; Gemini rejects the field. A country only guides the
//    search, so it is sent only when web search is on.

/** [location_code, name, [[language_code, language name], …]] — the provider's order. */
const ROWS = [
  [2008, 'Albania', [['sq', 'Albanian']]], [2012, 'Algeria', [['fr', 'French'], ['ar', 'Arabic']]],
  [2024, 'Angola', [['pt', 'Portuguese']]], [2031, 'Azerbaijan', [['az', 'Azeri']]],
  [2032, 'Argentina', [['es', 'Spanish']]], [2036, 'Australia', [['en', 'English']]],
  [2040, 'Austria', [['de', 'German']]], [2048, 'Bahrain', [['ar', 'Arabic']]],
  [2050, 'Bangladesh', [['bn', 'Bengali']]], [2051, 'Armenia', [['hy', 'Armenian']]],
  [2056, 'Belgium', [['fr', 'French'], ['nl', 'Dutch'], ['de', 'German']]], [2068, 'Bolivia', [['es', 'Spanish']]],
  [2070, 'Bosnia and Herzegovina', [['bs', 'Bosnian']]], [2076, 'Brazil', [['pt', 'Portuguese']]],
  [2100, 'Bulgaria', [['bg', 'Bulgarian']]], [2104, 'Myanmar (Burma)', [['en', 'English']]],
  [2116, 'Cambodia', [['en', 'English']]], [2120, 'Cameroon', [['fr', 'French']]],
  [2124, 'Canada', [['en', 'English'], ['fr', 'French']]], [2144, 'Sri Lanka', [['en', 'English']]],
  [2152, 'Chile', [['es', 'Spanish']]], [2158, 'Taiwan', [['zh-TW', 'Chinese (Traditional)']]],
  [2170, 'Colombia', [['es', 'Spanish']]], [2188, 'Costa Rica', [['es', 'Spanish']]],
  [2191, 'Croatia', [['hr', 'Croatian']]], [2196, 'Cyprus', [['el', 'Greek'], ['en', 'English']]],
  [2203, 'Czechia', [['cs', 'Czech']]], [2208, 'Denmark', [['da', 'Danish']]],
  [2218, 'Ecuador', [['es', 'Spanish']]], [2222, 'El Salvador', [['es', 'Spanish']]],
  [2233, 'Estonia', [['et', 'Estonian']]], [2246, 'Finland', [['fi', 'Finnish']]],
  [2250, 'France', [['fr', 'French']]], [2276, 'Germany', [['de', 'German']]],
  [2288, 'Ghana', [['en', 'English']]], [2300, 'Greece', [['el', 'Greek'], ['en', 'English']]],
  [2320, 'Guatemala', [['es', 'Spanish']]], [2344, 'Hong Kong', [['en', 'English'], ['zh-TW', 'Chinese (Traditional)']]],
  [2348, 'Hungary', [['hu', 'Hungarian']]], [2356, 'India', [['en', 'English'], ['hi', 'Hindi']]],
  [2360, 'Indonesia', [['en', 'English'], ['id', 'Indonesian']]], [2372, 'Ireland', [['en', 'English']]],
  [2376, 'Israel', [['he', 'Hebrew'], ['ar', 'Arabic']]], [2380, 'Italy', [['it', 'Italian']]],
  [2384, "Cote d'Ivoire", [['fr', 'French']]], [2392, 'Japan', [['ja', 'Japanese']]],
  [2398, 'Kazakhstan', [['ru', 'Russian']]], [2400, 'Jordan', [['ar', 'Arabic']]],
  [2404, 'Kenya', [['en', 'English']]], [2410, 'South Korea', [['ko', 'Korean']]],
  [2428, 'Latvia', [['lv', 'Latvian']]], [2440, 'Lithuania', [['lt', 'Lithuanian']]],
  [2458, 'Malaysia', [['en', 'English'], ['ms', 'Malay']]], [2470, 'Malta', [['en', 'English']]],
  [2484, 'Mexico', [['es', 'Spanish']]], [2492, 'Monaco', [['fr', 'French']]],
  [2498, 'Moldova', [['ro', 'Romanian']]], [2504, 'Morocco', [['ar', 'Arabic'], ['fr', 'French']]],
  [2528, 'Netherlands', [['nl', 'Dutch']]], [2554, 'New Zealand', [['en', 'English']]],
  [2558, 'Nicaragua', [['es', 'Spanish']]], [2566, 'Nigeria', [['en', 'English']]],
  [2578, 'Norway', [['nb', 'Norwegian (Bokmål)']]], [2586, 'Pakistan', [['en', 'English'], ['ur', 'Urdu']]],
  [2591, 'Panama', [['es', 'Spanish']]], [2600, 'Paraguay', [['es', 'Spanish']]],
  [2604, 'Peru', [['es', 'Spanish']]], [2608, 'Philippines', [['en', 'English'], ['tl', 'Tagalog']]],
  [2616, 'Poland', [['pl', 'Polish']]], [2620, 'Portugal', [['pt', 'Portuguese']]],
  [2642, 'Romania', [['ro', 'Romanian']]], [2682, 'Saudi Arabia', [['ar', 'Arabic'], ['en', 'English']]],
  [2686, 'Senegal', [['fr', 'French']]], [2688, 'Serbia', [['sr', 'Serbian']]],
  [2702, 'Singapore', [['en', 'English'], ['zh-CN', 'Chinese (Simplified)']]], [2703, 'Slovakia', [['sk', 'Slovak']]],
  [2704, 'Vietnam', [['en', 'English'], ['vi', 'Vietnamese']]], [2705, 'Slovenia', [['sl', 'Slovenian']]],
  [2710, 'South Africa', [['en', 'English']]], [2724, 'Spain', [['es', 'Spanish']]],
  [2752, 'Sweden', [['sv', 'Swedish']]], [2756, 'Switzerland', [['de', 'German'], ['fr', 'French'], ['it', 'Italian']]],
  [2764, 'Thailand', [['th', 'Thai']]], [2784, 'United Arab Emirates', [['ar', 'Arabic'], ['en', 'English']]],
  [2788, 'Tunisia', [['ar', 'Arabic']]], [2792, 'Turkiye', [['tr', 'Turkish']]],
  [2804, 'Ukraine', [['uk', 'Ukrainian'], ['ru', 'Russian']]], [2807, 'North Macedonia', [['mk', 'Macedonian']]],
  [2818, 'Egypt', [['ar', 'Arabic'], ['en', 'English']]], [2826, 'United Kingdom', [['en', 'English']]],
  [2840, 'United States', [['en', 'English'], ['es', 'Spanish']]], [2854, 'Burkina Faso', [['fr', 'French']]],
  [2858, 'Uruguay', [['es', 'Spanish']]], [2862, 'Venezuela', [['es', 'Spanish']]],
];

/** The countries an AI visibility check can be asked in, A to Z for the picker. */
export const AI_LOCATIONS = Object.freeze(
  ROWS.map(([code, name, langs]) => Object.freeze({
    code,
    name,
    languages: Object.freeze(langs.map(([lc, ln]) => Object.freeze({ code: lc, name: ln }))),
  })).sort((a, b) => a.name.localeCompare(b.name)),
);

/** The one market the ChatGPT answers database covers. */
export const CHATGPT_MARKET = Object.freeze({ location: 2840, language: 'en' });
export const US_ENGLISH = CHATGPT_MARKET;

/** The country row for a location code, or null. */
export const aiLocation = (code) => AI_LOCATIONS.find((l) => l.code === Number(code)) ?? null;

/**
 * The AI answer sources a check in this place reads: Google's AI Overview
 * wherever the country and language are listed, ChatGPT only in the US in
 * English. Empty when the pair is not listed, so nothing is asked.
 */
export function aiPlatformsFor(location, language) {
  const loc = aiLocation(location);
  if (!loc || !loc.languages.some((l) => l.code === language)) return [];
  const chatGpt = loc.code === CHATGPT_MARKET.location && language === CHATGPT_MARKET.language;
  return chatGpt ? ['google', 'chat_gpt'] : ['google'];
}

/**
 * The place a check is asked in by default: the site's own market when the
 * answers database covers it (in its language, or the country's first one),
 * else the United States in English.
 */
export function defaultAiPlace(market) {
  const loc = aiLocation(market?.locationCode);
  if (!loc) return { location: US_ENGLISH.location, language: US_ENGLISH.language };
  const lang = loc.languages.find((l) => l.code === market?.languageCode) ?? loc.languages[0];
  return { location: loc.code, language: lang.code };
}

/**
 * CVL-463 (#29, the review of #1500): each location above as ISO 3166-1 alpha-2, for a web search asked from that
 * country. The location codes are the provider's own, so the names are checked against the runtime's region names.
 */
const ISO_BY_LOCATION = Object.freeze(Object.fromEntries((
  '2008:AL 2012:DZ 2024:AO 2031:AZ 2032:AR 2036:AU 2040:AT 2048:BH 2050:BD 2051:AM 2056:BE 2068:BO 2070:BA '
  + '2076:BR 2100:BG 2104:MM 2116:KH 2120:CM 2124:CA 2144:LK 2152:CL 2158:TW 2170:CO 2188:CR 2191:HR 2196:CY '
  + '2203:CZ 2208:DK 2218:EC 2222:SV 2233:EE 2246:FI 2250:FR 2276:DE 2288:GH 2300:GR 2320:GT 2344:HK 2348:HU '
  + '2356:IN 2360:ID 2372:IE 2376:IL 2380:IT 2384:CI 2392:JP 2398:KZ 2400:JO 2404:KE 2410:KR 2428:LV 2440:LT '
  + '2458:MY 2470:MT 2484:MX 2492:MC 2498:MD 2504:MA 2528:NL 2554:NZ 2558:NI 2566:NG 2578:NO 2586:PK 2591:PA '
  + '2600:PY 2604:PE 2608:PH 2616:PL 2620:PT 2642:RO 2682:SA 2686:SN 2688:RS 2702:SG 2703:SK 2704:VN 2705:SI '
  + '2710:ZA 2724:ES 2752:SE 2756:CH 2764:TH 2784:AE 2788:TN 2792:TR 2804:UA 2807:MK 2818:EG 2826:GB 2840:US '
  + '2854:BF 2858:UY 2862:VE'
).split(' ').map((pair) => pair.split(':'))));

/** The ISO alpha-2 code of a provider location, or null for one not in the list. */
export const isoOfLocation = (code) => ISO_BY_LOCATION[Number(code)] ?? null;

// ── Prompt explorer web-search countries ───────────────────────────────────

/** ISO 3166-1 alpha-2, 249 entries including territories (ChatGPT, Perplexity). */
export const WEB_SEARCH_COUNTRIES = Object.freeze((
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD '
  + 'CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF '
  + 'GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN '
  + 'KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA '
  + 'NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI '
  + 'SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI '
  + 'VN VU WF WS YE YT ZA ZM ZW'
).split(' '));

const CLAUDE_COUNTRIES = Object.freeze((
  'AR AT AU BE BR CA CH CL CN DE DK ES FI FR GB HK ID IN IT JP KR MX MY NL NO NZ PH PL PT RU SA SE TR TW US ZA'
).split(' '));

const MODEL_COUNTRIES = Object.freeze({
  chat_gpt: WEB_SEARCH_COUNTRIES,
  claude: CLAUDE_COUNTRIES,
  gemini: Object.freeze([]),
  perplexity: WEB_SEARCH_COUNTRIES,
});

/** Whether this assistant can be told to search from this country. */
export function searchesFrom(model, country) {
  return (MODEL_COUNTRIES[model] ?? []).includes(String(country ?? '').toUpperCase());
}

/** A country code the form may send, upper-cased, or null for "no country". */
export function cleanCountry(value) {
  const code = String(value ?? '').trim().toUpperCase();
  return WEB_SEARCH_COUNTRIES.includes(code) ? code : null;
}
