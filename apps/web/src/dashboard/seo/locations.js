/**
 * Country + language tables for the SEO provider (DataForSEO).
 *
 * Ported from open-seo (github.com/every-app/open-seo, MIT, (c) 2026 Ben Senescu),
 * src/shared/keyword-locations.ts. Their table is the authority on which
 * country/language pairs DataForSEO actually serves.
 *
 * Why this matters in money terms: the keyword-data APIs only serve a
 * country's own languages. Sending anything else comes back as an opaque
 * "Invalid Field: 'language_code'" failure that is still CHARGED. So the
 * language picker is restricted per country, and every outbound market is
 * resolved through resolveKeywordDataLanguage() first.
 *
 * `adsOnly` countries are not in the DataForSEO Labs set — they are served by
 * the Google Ads keyword endpoints, which return no difficulty and no intent.
 */

export const DEFAULT_LOCATION_CODE = 2840;

/** code = DataForSEO location_code, lang = that country's primary search language. */
export const LOCATIONS = [
  {"code":2008,"label":"Albania","short":"AL","lang":"sq"},
  {"code":2012,"label":"Algeria","short":"DZ","lang":"fr"},
  {"code":2020,"label":"Andorra","short":"AD","lang":"ca","adsOnly":1},
  {"code":2024,"label":"Angola","short":"AO","lang":"pt"},
  {"code":2032,"label":"Argentina","short":"AR","lang":"es"},
  {"code":2051,"label":"Armenia","short":"AM","lang":"hy"},
  {"code":2036,"label":"Australia","short":"AU","lang":"en"},
  {"code":2040,"label":"Austria","short":"AT","lang":"de"},
  {"code":2031,"label":"Azerbaijan","short":"AZ","lang":"az"},
  {"code":2044,"label":"Bahamas","short":"BS","lang":"en","adsOnly":1},
  {"code":2048,"label":"Bahrain","short":"BH","lang":"ar"},
  {"code":2050,"label":"Bangladesh","short":"BD","lang":"bn"},
  {"code":2052,"label":"Barbados","short":"BB","lang":"en","adsOnly":1},
  {"code":2056,"label":"Belgium","short":"BE","lang":"nl"},
  {"code":2084,"label":"Belize","short":"BZ","lang":"en","adsOnly":1},
  {"code":2068,"label":"Bolivia","short":"BO","lang":"es"},
  {"code":2070,"label":"Bosnia and Herzegovina","short":"BA","lang":"bs"},
  {"code":2072,"label":"Botswana","short":"BW","lang":"en","adsOnly":1},
  {"code":2076,"label":"Brazil","short":"BR","lang":"pt"},
  {"code":2096,"label":"Brunei","short":"BN","lang":"ms","adsOnly":1},
  {"code":2100,"label":"Bulgaria","short":"BG","lang":"bg"},
  {"code":2854,"label":"Burkina Faso","short":"BF","lang":"fr"},
  {"code":2116,"label":"Cambodia","short":"KH","lang":"en"},
  {"code":2120,"label":"Cameroon","short":"CM","lang":"fr"},
  {"code":2124,"label":"Canada","short":"CA","lang":"en"},
  {"code":2152,"label":"Chile","short":"CL","lang":"es"},
  {"code":2170,"label":"Colombia","short":"CO","lang":"es"},
  {"code":2188,"label":"Costa Rica","short":"CR","lang":"es"},
  {"code":2384,"label":"Cote d'Ivoire","short":"CI","lang":"fr"},
  {"code":2191,"label":"Croatia","short":"HR","lang":"hr"},
  {"code":2196,"label":"Cyprus","short":"CY","lang":"el"},
  {"code":2203,"label":"Czechia","short":"CZ","lang":"cs"},
  {"code":2208,"label":"Denmark","short":"DK","lang":"da"},
  {"code":2214,"label":"Dominican Republic","short":"DO","lang":"es","adsOnly":1},
  {"code":2218,"label":"Ecuador","short":"EC","lang":"es"},
  {"code":2818,"label":"Egypt","short":"EG","lang":"ar"},
  {"code":2222,"label":"El Salvador","short":"SV","lang":"es"},
  {"code":2233,"label":"Estonia","short":"EE","lang":"et"},
  {"code":2231,"label":"Ethiopia","short":"ET","lang":"en","adsOnly":1},
  {"code":2242,"label":"Fiji","short":"FJ","lang":"en","adsOnly":1},
  {"code":2246,"label":"Finland","short":"FI","lang":"fi"},
  {"code":2250,"label":"France","short":"FR","lang":"fr"},
  {"code":2268,"label":"Georgia","short":"GE","lang":"en","adsOnly":1},
  {"code":2276,"label":"Germany","short":"DE","lang":"de"},
  {"code":2288,"label":"Ghana","short":"GH","lang":"en"},
  {"code":2300,"label":"Greece","short":"GR","lang":"el"},
  {"code":2320,"label":"Guatemala","short":"GT","lang":"es"},
  {"code":2831,"label":"Guernsey","short":"GG","lang":"en","adsOnly":1},
  {"code":2328,"label":"Guyana","short":"GY","lang":"en","adsOnly":1},
  {"code":2332,"label":"Haiti","short":"HT","lang":"fr","adsOnly":1},
  {"code":2340,"label":"Honduras","short":"HN","lang":"es","adsOnly":1},
  {"code":2344,"label":"Hong Kong","short":"HK","lang":"zh-TW"},
  {"code":2348,"label":"Hungary","short":"HU","lang":"hu"},
  {"code":2352,"label":"Iceland","short":"IS","lang":"is","adsOnly":1},
  {"code":2356,"label":"India","short":"IN","lang":"en"},
  {"code":2360,"label":"Indonesia","short":"ID","lang":"id"},
  {"code":2368,"label":"Iraq","short":"IQ","lang":"ar","adsOnly":1},
  {"code":2372,"label":"Ireland","short":"IE","lang":"en"},
  {"code":2833,"label":"Isle of Man","short":"IM","lang":"en","adsOnly":1},
  {"code":2376,"label":"Israel","short":"IL","lang":"he"},
  {"code":2380,"label":"Italy","short":"IT","lang":"it"},
  {"code":2388,"label":"Jamaica","short":"JM","lang":"en","adsOnly":1},
  {"code":2392,"label":"Japan","short":"JP","lang":"ja"},
  {"code":2832,"label":"Jersey","short":"JE","lang":"en","adsOnly":1},
  {"code":2400,"label":"Jordan","short":"JO","lang":"ar"},
  {"code":2398,"label":"Kazakhstan","short":"KZ","lang":"ru"},
  {"code":2404,"label":"Kenya","short":"KE","lang":"en"},
  {"code":2414,"label":"Kuwait","short":"KW","lang":"ar","adsOnly":1},
  {"code":2417,"label":"Kyrgyzstan","short":"KG","lang":"ru","adsOnly":1},
  {"code":2418,"label":"Laos","short":"LA","lang":"en","adsOnly":1},
  {"code":2428,"label":"Latvia","short":"LV","lang":"lv"},
  {"code":2422,"label":"Lebanon","short":"LB","lang":"ar","adsOnly":1},
  {"code":2438,"label":"Liechtenstein","short":"LI","lang":"de","adsOnly":1},
  {"code":2440,"label":"Lithuania","short":"LT","lang":"lt"},
  {"code":2442,"label":"Luxembourg","short":"LU","lang":"fr","adsOnly":1},
  {"code":2450,"label":"Madagascar","short":"MG","lang":"fr","adsOnly":1},
  {"code":2454,"label":"Malawi","short":"MW","lang":"en","adsOnly":1},
  {"code":2458,"label":"Malaysia","short":"MY","lang":"en"},
  {"code":2462,"label":"Maldives","short":"MV","lang":"en","adsOnly":1},
  {"code":2470,"label":"Malta","short":"MT","lang":"en"},
  {"code":2480,"label":"Mauritius","short":"MU","lang":"en","adsOnly":1},
  {"code":2484,"label":"Mexico","short":"MX","lang":"es"},
  {"code":2498,"label":"Moldova","short":"MD","lang":"ro"},
  {"code":2492,"label":"Monaco","short":"MC","lang":"fr"},
  {"code":2496,"label":"Mongolia","short":"MN","lang":"en","adsOnly":1},
  {"code":2499,"label":"Montenegro","short":"ME","lang":"sr","adsOnly":1},
  {"code":2504,"label":"Morocco","short":"MA","lang":"ar"},
  {"code":2508,"label":"Mozambique","short":"MZ","lang":"pt","adsOnly":1},
  {"code":2104,"label":"Myanmar (Burma)","short":"MM","lang":"en"},
  {"code":2516,"label":"Namibia","short":"NA","lang":"en","adsOnly":1},
  {"code":2524,"label":"Nepal","short":"NP","lang":"en","adsOnly":1},
  {"code":2528,"label":"Netherlands","short":"NL","lang":"nl"},
  {"code":2554,"label":"New Zealand","short":"NZ","lang":"en"},
  {"code":2558,"label":"Nicaragua","short":"NI","lang":"es"},
  {"code":2566,"label":"Nigeria","short":"NG","lang":"en"},
  {"code":2807,"label":"North Macedonia","short":"MK","lang":"mk"},
  {"code":2578,"label":"Norway","short":"NO","lang":"nb"},
  {"code":2512,"label":"Oman","short":"OM","lang":"ar","adsOnly":1},
  {"code":2586,"label":"Pakistan","short":"PK","lang":"en"},
  {"code":2275,"label":"Palestine","short":"PS","lang":"ar","adsOnly":1},
  {"code":2591,"label":"Panama","short":"PA","lang":"es"},
  {"code":2598,"label":"Papua New Guinea","short":"PG","lang":"en","adsOnly":1},
  {"code":2600,"label":"Paraguay","short":"PY","lang":"es"},
  {"code":2604,"label":"Peru","short":"PE","lang":"es"},
  {"code":2608,"label":"Philippines","short":"PH","lang":"en"},
  {"code":2616,"label":"Poland","short":"PL","lang":"pl"},
  {"code":2620,"label":"Portugal","short":"PT","lang":"pt"},
  {"code":2634,"label":"Qatar","short":"QA","lang":"ar","adsOnly":1},
  {"code":2642,"label":"Romania","short":"RO","lang":"ro"},
  {"code":2646,"label":"Rwanda","short":"RW","lang":"en","adsOnly":1},
  {"code":2674,"label":"San Marino","short":"SM","lang":"it","adsOnly":1},
  {"code":2682,"label":"Saudi Arabia","short":"SA","lang":"ar"},
  {"code":2686,"label":"Senegal","short":"SN","lang":"fr"},
  {"code":2688,"label":"Serbia","short":"RS","lang":"sr"},
  {"code":2702,"label":"Singapore","short":"SG","lang":"en"},
  {"code":2703,"label":"Slovakia","short":"SK","lang":"sk"},
  {"code":2705,"label":"Slovenia","short":"SI","lang":"sl"},
  {"code":2710,"label":"South Africa","short":"ZA","lang":"en"},
  {"code":2410,"label":"South Korea","short":"KR","lang":"ko"},
  {"code":2724,"label":"Spain","short":"ES","lang":"es"},
  {"code":2144,"label":"Sri Lanka","short":"LK","lang":"en"},
  {"code":2740,"label":"Suriname","short":"SR","lang":"nl","adsOnly":1},
  {"code":2752,"label":"Sweden","short":"SE","lang":"sv"},
  {"code":2756,"label":"Switzerland","short":"CH","lang":"de"},
  {"code":2158,"label":"Taiwan","short":"TW","lang":"zh-TW"},
  {"code":2762,"label":"Tajikistan","short":"TJ","lang":"ru","adsOnly":1},
  {"code":2834,"label":"Tanzania","short":"TZ","lang":"en","adsOnly":1},
  {"code":2764,"label":"Thailand","short":"TH","lang":"th"},
  {"code":2780,"label":"Trinidad and Tobago","short":"TT","lang":"en","adsOnly":1},
  {"code":2788,"label":"Tunisia","short":"TN","lang":"ar"},
  {"code":2792,"label":"Turkiye","short":"TR","lang":"tr"},
  {"code":2795,"label":"Turkmenistan","short":"TM","lang":"ru","adsOnly":1},
  {"code":2800,"label":"Uganda","short":"UG","lang":"en","adsOnly":1},
  {"code":2804,"label":"Ukraine","short":"UA","lang":"uk"},
  {"code":2784,"label":"United Arab Emirates","short":"AE","lang":"en"},
  {"code":2826,"label":"United Kingdom","short":"UK","lang":"en"},
  {"code":2840,"label":"United States","short":"US","lang":"en"},
  {"code":2858,"label":"Uruguay","short":"UY","lang":"es"},
  {"code":2860,"label":"Uzbekistan","short":"UZ","lang":"ru","adsOnly":1},
  {"code":2862,"label":"Venezuela","short":"VE","lang":"es"},
  {"code":2704,"label":"Vietnam","short":"VN","lang":"vi"},
  {"code":2894,"label":"Zambia","short":"ZM","lang":"en","adsOnly":1},
  {"code":2716,"label":"Zimbabwe","short":"ZW","lang":"en","adsOnly":1},
];

/** Countries DataForSEO Labs does not cover; keyword data comes from Google Ads instead. */
const ADS_ONLY = new Set(LOCATIONS.filter((l) => l.adsOnly).map((l) => l.code));
const BY_CODE = new Map(LOCATIONS.map((l) => [l.code, l]));

export const LANGUAGES = [
  {"code":"af","label":"Afrikaans"},
  {"code":"ak","label":"Akan"},
  {"code":"sq","label":"Albanian"},
  {"code":"am","label":"Amharic"},
  {"code":"ar","label":"Arabic"},
  {"code":"hy","label":"Armenian"},
  {"code":"az","label":"Azerbaijani"},
  {"code":"ban","label":"Balinese"},
  {"code":"eu","label":"Basque"},
  {"code":"be","label":"Belarusian"},
  {"code":"bn","label":"Bengali"},
  {"code":"bs","label":"Bosnian"},
  {"code":"bg","label":"Bulgarian"},
  {"code":"my","label":"Burmese"},
  {"code":"ca","label":"Catalan"},
  {"code":"ceb","label":"Cebuano"},
  {"code":"ny","label":"Chichewa"},
  {"code":"zh-CN","label":"Chinese (Simplified)"},
  {"code":"zh-TW","label":"Chinese (Traditional)"},
  {"code":"hr","label":"Croatian"},
  {"code":"cs","label":"Czech"},
  {"code":"da","label":"Danish"},
  {"code":"nl","label":"Dutch"},
  {"code":"en","label":"English"},
  {"code":"et","label":"Estonian"},
  {"code":"ee","label":"Ewe"},
  {"code":"fo","label":"Faroese"},
  {"code":"fa","label":"Farsi"},
  {"code":"fil","label":"Filipino"},
  {"code":"fi","label":"Finnish"},
  {"code":"fr","label":"French"},
  {"code":"fy","label":"Frisian"},
  {"code":"gaa","label":"Ga"},
  {"code":"gl","label":"Galician"},
  {"code":"lg","label":"Ganda"},
  {"code":"ka","label":"Georgian"},
  {"code":"de","label":"German"},
  {"code":"el","label":"Greek"},
  {"code":"gu","label":"Gujarati"},
  {"code":"ht","label":"Haitian"},
  {"code":"ha","label":"Hausa"},
  {"code":"he","label":"Hebrew"},
  {"code":"hi","label":"Hindi"},
  {"code":"hu","label":"Hungarian"},
  {"code":"is","label":"Icelandic"},
  {"code":"bem","label":"IciBemba"},
  {"code":"ig","label":"Igbo"},
  {"code":"id","label":"Indonesian"},
  {"code":"ga","label":"Irish"},
  {"code":"it","label":"Italian"},
  {"code":"ja","label":"Japanese"},
  {"code":"kn","label":"Kannada"},
  {"code":"kk","label":"Kazakh"},
  {"code":"km","label":"Khmer"},
  {"code":"rw","label":"Kinyarwanda"},
  {"code":"rn","label":"Kirundi"},
  {"code":"kg","label":"Kongo"},
  {"code":"ko","label":"Korean"},
  {"code":"mfe","label":"Kreol morisien"},
  {"code":"crs","label":"Kreol Seselwa"},
  {"code":"kri","label":"Krio"},
  {"code":"ckb","label":"Kurdish"},
  {"code":"ky","label":"Kyrgyz"},
  {"code":"lo","label":"Lao"},
  {"code":"lv","label":"Latvian"},
  {"code":"ln","label":"Lingala"},
  {"code":"lt","label":"Lithuanian"},
  {"code":"ach","label":"Luo"},
  {"code":"mk","label":"Macedonian"},
  {"code":"mg","label":"Malagasy"},
  {"code":"ms","label":"Malay"},
  {"code":"ml","label":"Malayalam"},
  {"code":"mt","label":"Maltese"},
  {"code":"mi","label":"Maori"},
  {"code":"mr","label":"Marathi"},
  {"code":"mn","label":"Mongolian"},
  {"code":"ne","label":"Nepali"},
  {"code":"nso","label":"Northern Sotho"},
  {"code":"nb","label":"Norwegian (Bokmål)"},
  {"code":"nyn","label":"Nyankole"},
  {"code":"om","label":"Oromo"},
  {"code":"ps","label":"Pashto"},
  {"code":"pcm","label":"Pidgin"},
  {"code":"pl","label":"Polish"},
  {"code":"pt","label":"Portuguese"},
  {"code":"pt-BR","label":"Portuguese (Brazil)"},
  {"code":"pt-PT","label":"Portuguese (Portugal)"},
  {"code":"pa","label":"Punjabi"},
  {"code":"qu","label":"Quechua"},
  {"code":"ro","label":"Romanian"},
  {"code":"rm","label":"Romansh"},
  {"code":"ru","label":"Russian"},
  {"code":"sr","label":"Serbian"},
  {"code":"sr-Latn","label":"Serbian (Latin)"},
  {"code":"sr-ME","label":"Serbian (Montenegro)"},
  {"code":"st","label":"Sesotho"},
  {"code":"sn","label":"Shona"},
  {"code":"loz","label":"Silozi"},
  {"code":"sd","label":"Sindhi"},
  {"code":"si","label":"Sinhalese"},
  {"code":"sk","label":"Slovak"},
  {"code":"sl","label":"Slovenian"},
  {"code":"so","label":"Somali"},
  {"code":"es","label":"Spanish"},
  {"code":"es-419","label":"Spanish (Latin America)"},
  {"code":"sw","label":"Swahili"},
  {"code":"sv","label":"Swedish"},
  {"code":"tl","label":"Tagalog"},
  {"code":"tg","label":"Tajik"},
  {"code":"ta","label":"Tamil"},
  {"code":"te","label":"Telugu"},
  {"code":"th","label":"Thai"},
  {"code":"ti","label":"Tigrinya"},
  {"code":"to","label":"Tonga (Tonga Islands)"},
  {"code":"lua","label":"Tshiluba"},
  {"code":"tn","label":"Tswana"},
  {"code":"tum","label":"Tumbuka"},
  {"code":"tr","label":"Turkish"},
  {"code":"tk","label":"Turkmen"},
  {"code":"uk","label":"Ukrainian"},
  {"code":"ur","label":"Urdu"},
  {"code":"uz","label":"Uzbek"},
  {"code":"vi","label":"Vietnamese"},
  {"code":"cy","label":"Welsh"},
  {"code":"wo","label":"Wolof"},
  {"code":"xh","label":"Xhosa"},
  {"code":"yo","label":"Yoruba"},
  {"code":"zu","label":"Zulu"},
];

const LANG_LABEL = new Map(LANGUAGES.map((l) => [l.code, l.label]));

/** Countries with more than one served language. Everything else is single-language. */
const MULTI_LANGUAGE = {
  2012: ["ar", "fr"],
  2056: ["nl", "fr", "de"],
  2124: ["en", "fr"],
  2196: ["en", "el"],
  2300: ["en", "el"],
  2344: ["zh-TW", "en"],
  2356: ["en", "hi"],
  2360: ["en", "id"],
  2376: ["ar", "he"],
  2458: ["en", "ms"],
  2504: ["ar", "fr"],
  2586: ["en", "ur"],
  2608: ["en", "tl"],
  2702: ["zh-CN", "en"],
  2704: ["en", "vi"],
  2756: ["fr", "de", "it"],
  2784: ["ar", "en"],
  2804: ["ru", "uk"],
  2818: ["ar", "en"],
  2840: ["en", "es"],
};

export function getLocation(locationCode) {
  return BY_CODE.get(Number(locationCode)) ?? null;
}

export function getLocationLabel(locationCode) {
  return getLocation(locationCode)?.label ?? `location ${locationCode}`;
}

export function getLanguageLabel(languageCode) {
  return LANG_LABEL.get(languageCode) ?? languageCode;
}

/** The country's primary search language — what the country picker snaps to. */
export function getLanguageCode(locationCode) {
  return getLocation(locationCode)?.lang ?? 'en';
}

/** Languages worth offering for a country. Length 1 means the picker is not a real choice. */
export function getLanguageOptions(locationCode) {
  const codes = MULTI_LANGUAGE[Number(locationCode)] ?? [getLanguageCode(locationCode)];
  return codes.map((code) => ({ code, label: getLanguageLabel(code) }));
}

/**
 * The language to actually send to the keyword-data APIs. SERP serves any
 * language in any country (rank tracking relies on that); the keyword-data
 * APIs do not. Falls back to the country's own language rather than paying
 * for a rejection.
 */
export function resolveKeywordDataLanguage(locationCode, languageCode) {
  return getLanguageOptions(locationCode).some((o) => o.code === languageCode)
    ? languageCode
    : getLanguageCode(locationCode);
}

export function isSupportedLocationCode(locationCode) {
  return BY_CODE.has(Number(locationCode));
}

/** 'labs' returns difficulty + intent; 'google_ads' returns volume only. */
export function getKeywordDataProvider(locationCode) {
  return ADS_ONLY.has(Number(locationCode)) ? 'google_ads' : 'labs';
}

/**
 * The country a domain's own suffix names, or null when it names none.
 *
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * United Kingdom. Everything else falls through to the caller's default rather
 * [removed when published: a note that named a real site or a private business detail]
 * ended up on a Shopify store.
 */
export function countryFromDomain(domain) {
  const parts = String(domain ?? '').trim().toLowerCase().split('.');
  const tld = parts[parts.length - 1];
  // Two letters only: .com/.net/.org and the newer gTLDs name no country.
  if (!tld || tld.length !== 2) return null;
  const iso = tld === 'uk' ? 'UK' : tld.toUpperCase();
  return LOCATIONS.find((l) => l.short === iso) ?? null;
}
