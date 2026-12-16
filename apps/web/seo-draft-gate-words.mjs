// The draft gate's word lists (seo-draft-gate.mjs): the matchers it reads a sentence with — figures, units,
// currencies, claims, credentials, platforms, addresses. Split from the gate (CVL-482) so each file stays under the
// 500-line limit (seo-money-boundary.test.ts); no behaviour of its own. Pure: no I/O.

export const NUMERAL = /\d+(?:[.,]\d+)*/g;
// Word lists as regexes, not strings: they are matchers, never owner copy
// (seo-rank-section.test.ts reads every string literal here as owner copy).
export const NUMBER_WORD = /^(two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|dozens?|half|quarter|once|twice|double|triple|decades?|centur(y|ies)|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|twentieth|hundredth|thousandth|twenties|thirties|forties|fifties|sixties|seventies|eighties|nineties)$/;
// "First, measure…" — an ordinal opening a step is how instructions are written.
export const DISCOURSE = /^\s*(first|second|third|fourth|fifth|next|then|finally|lastly)\s*,/i;
// once/twice are figures only beside a unit, price or time word.
export const MULTIPLIER = /^(once|twice)$/;
export const UNIT = /^(a|an|per|every|each)$|^(days?|weeks?|months?|years?|hours?|minutes?|daily|weekly|monthly|yearly|annually|aed|usd|dhs?|dirhams?|prices?|percent|%)$/;
export const CURRENCY = /[$€£₹¥]|د\.إ|درهم|دراهم|ريال|\b(aed|usd|eur|gbp|sar|qar|kwd|omr|bhd|inr|dhs?|dirhams?|dollars?|euros?|pounds?|riyals?|rupees?)\b/i;
export const CURRENCY_WORD = /^(aed|usd|eur|gbp|sar|qar|kwd|omr|bhd|inr|dhs?|dirhams?|dollars?|euros?|pounds?|riyals?|rupees?)$/;
export const PERCENT = /%|\bper ?cent\b|\bpercentage\b/i;
// A figure beside one of these is a price or a time: the pair must be in the source.
export const NEAR_BEFORE = /^(from|at|only|just|aed|usd|dhs?|by|until|till|before|after|over|under|within|in)$/;
export const PRICE_BEFORE = /^(from|only|just|aed|usd|dhs?)$/;
export const TIME_BEFORE = /^(at|by|until|till|before|after|within|in)$/;
export const TIME_UNIT = /^(am|pm|hours?|hrs?|days?|weeks?|months?|minutes?|mins?)$/;
export const NEAR_AFTER = /^(am|pm|hours?|hrs?|days?|weeks?|months?|years?|minutes?|mins?|off|aed|usd|dhs?|dirhams?|dollars?|percent|per|carat|ct|k|grams?|g)$/;
export const CLAIMS = {
  price: /^(price|prices|priced|cost|costs|fee|fees|discount|discounts|sale|cheap|cheaper|affordable|free)$/,
  time: /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekdays|weekends|january|february|march|april|june|july|august|september|october|november|december|overnight|hours|daily|tomorrow|today|tonight|same|next)$/,
  guarantee: /^(guarantee|guarantees|guaranteed|warranty|warranties|lifetime|refund|refunds|returns|insured|authentic|genuine)$/,
  policy: /^(ship|ships|shipping|shipped|deliver|delivers|delivered|delivery|deliveries|worldwide|international|internationally|nationwide|return|exchange|exchanges|pickup|instalments|installments|financing)$/,
};
// In a heading these name a topic ("Delivery and returns", "Prices"), not a promise.
export const HEADING_TOPIC = /^(price|prices|cost|costs|fee|fees|ship|shipping|deliver|delivery|deliveries|return|returns|exchange|exchanges|hours)$/;
// "same day" / "next day" are time claims; "same" alone is not.
export const NEEDS_NEXT = { same: /^(day|week|hour)s?$/, next: /^(day|week|hour|morning)s?$/ };
// Credentials and superlatives: allowed only when the source carries the same phrase.
export const CLAIM_WORD = /^(best|leading|award|awarded|trusted|premium|exclusive|licensed|licenced|accredited|approved|official|officially|certified|hallmarked|ethical|ethically|conflict|rated|renowned|famous|unmatched|unrivalled|unrivaled|unbeatable|finest|cheapest|favourite|favorite|complimentary|generation|generations|partner|partners|partnered|partnership|partnerships|sponsor|sponsors|sponsored|endorsed|endorsement|verified|featured|integrated|integrates|integration|integrations|backed|backing|collaboration|collaborations|collaborated|collaborating|affiliated|affiliate|affiliates|affiliation|alliance|alliances)$/;
// pp1080: a business relationship ("Partnered with Shopify", "integrated with HubSpot") is a credential too, so a
// platform name beside it never makes it safe; "member of …" is one only as that phrase ("members of your team" is not).
// A certificate is a document the site either mentions or does not: the word itself must be in the source.
export const DOC_WORD = /^(certificate|certificates|certification)$/;
const NOT_SUPERLATIVE = /^(interest|forest|honest|modest|request|guest|west|rest|test|nest|chest|suggest|harvest|manifest|contest|protest|invest|digest|arrest|quest|crest|pest|vest|zest|jest|attest|detest|conquest|inquest|behest|earnest|priest|tempest|midwest|everest|latest|unrest|bequest|lest|wrest|retest|pretest|backtest)$/;
// Owner 2026-10-19: the platforms a page talks about are not claims about the business ("where your site appears in
// Google"); a name slot is for a customer, a person or a place the source never said.
const BRAND_WORDS = 'google|bing|yahoo|duckduckgo|chatgpt|openai|gemini|perplexity|shopify|woocommerce|wordpress|wix|squarespace|webflow|whatsapp|instagram|facebook|meta|tiktok|youtube|linkedin|pinterest|twitter|chrome|safari|firefox|iphone|ipad|android|ios|windows|macos|stripe|paypal|klaviyo|mailchimp|hubspot|zapier|gmail|outlook|lighthouse|pagespeed';
// The brand names plus the product words they come with ("Search Console", "Business Profile").
// QA-113: Google's own product nouns ("Export to Google Sheets") are platform words too.
const PLATFORM_WORDS = `${BRAND_WORDS}|googlebot|bingbot|core|web|vitals|x|edge|mac|search|console|analytics|ads|maps|business|profile|insights|sheets|docs|drive|calendar|shopping|merchant|slides|forms|workspace|meet`;
export const PLATFORM = new RegExp(`^(${PLATFORM_WORDS})$`);
export const isSuperlative = (w) => w.length > 5 && w.endsWith('est') && !NOT_SUPERLATIVE.test(w);
// Owner 2026-10-20 (draft 63f1ad70): everyday technical acronyms are words, not names ("guessing UI steps").
export const TECH_ACRONYM = /^(ui|ux|api|apis|html|css|js|javascript|json|xml|url|urls|http|https|seo|ai|faq|faqs|pdf|csv|sdk|cli|cta|ctas|cms|crm|saas|kpi|kpis|roi|id|ids|ip|dns|ssl|tls|cdn|svg|png|jpg|qr|sms|llm|llms|mcp|os|vpn|usb|gps|pwa|rss|utm|gsc|gtm|cwv|lcp|inp|cls|ttfb|ctr|cpc|cro)$/;
// A hyphenated word is common when every part is: "Re-run", "sign-up", "step-by-step"; "Jean-Luc" is not.
export const PREFIX = /^(re|pre|co|non|un|self|multi|anti|sub|semi|mid|post|e)$/;
// Owner 2026-10-20: "return"/"returns" is a returns term only beside one ("free returns", "return policy",
// "returns within 14 days"), never as a verb ("return later", "the HTML your server returns").
export const RETURNS_NEAR = /^(free|easy|hassle|no|policy|policies|window|windows|period|within|accept|accepts|accepted|exchange|exchanges|return|returns|refund|refunds|label|labels|shipping|our)$/;
// [removed when published: a note that named a real site or a private business detail]
// gram"), not a price the site must have stated; a price with a figure, or "discount"/"sale"/"cheap", still is one.
export const PRICE_NOUN = /^(price|prices|priced|cost|costs)$/;
// "today" / "daily" / "free" are judged by the word: a site that says it may say it again in its own way.
export const WORD_LEVEL = /^(free|today|daily)$/;
// CVL-544: "today" / "tonight" are a time the business promises ("We can see you today", "Appointments available
// today"), except inside a sentence's opening "If you …" clause, where it is the reader's ("If you are not ready to add
// code today, …"; review #1794: only there, and never with we/our).
export const TODAY = /^(today|tonight)$/;
export const READER_CLAUSE = /^\s*(if|when|whether|unless|until|before)\s+you\b[^,;:—–]*\b(today|tonight)\b[^,;:—–]*,/i;
// CVL-544 r3: the same reader's clause later in the sentence, to the end of its clause ("… useful if you … want to see
// how Acme looks at your site today."). Only when it holds EVERY today/tonight of a line with no we/our.
export const READER_CLAUSE_ANY = /\b(?:if|when|whether|unless|until|before)\s+you\b[^,;:—–]*/gi;
// CVL-544: a product's provenance words — a shop's guarantee ("genuine gold", "conflict-free"), never a SaaS or
// content site's ("only genuine visits are counted"). "insured" stays a claim on every type ("fully insured").
export const PRODUCT_WORD = /^(authentic|genuine|hallmarked|conflict)$/;
// The writer's hyphens (U+2011 non-breaking, U+2010, U+2012, U+2043, U+FE63) read as the plain one.
// CVL-544 (owner direction 10-30): the gate judges claims ABOUT THE BUSINESS. A sentence is about it when it says we/our,
// names the brand, speaks of the reader's dealings with it, or compares ("unlike Hotjar, plans start at…").
export const YOUR_DEALINGS = /\byour (order|orders|purchase|purchases|booking|bookings|appointment|appointments|delivery|parcel|package|refund|warranty|subscription)\b/i;
// Review #1794 round 3: these name the business too ("this tool costs $32", "$32 here", "when they switch").
export const HERE_BUSINESS = /\b(this (tool|app|one|platform|product|service|office|site|software|team)|here|switch\w*)\b/i;
// What a list-count number word is worth ("three basics:" must be followed by three items).
export const NUMBER_VALUE = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
export const COMPARE = /\b(unlike|compared (to|with)|versus|vs\.?|instead of)\b/i;
// "faster than Hotjar" compares; "more than one rule", "rather than synthetic tests" do not.
export const THAN_NAME = /\bthan\s+\p{Lu}/u;
// A file name ("robots.txt", "sitemap.xml") and a placeholder address ("https://example.com/robots.txt") are not addresses.
// No .zip: it is a real top-level domain (review #1794: "Visit acme-deals.zip").
export const FILE_NAME = /^[\w.-]+\.(txt|xml|html?|json|js|mjs|cjs|css|php|csv|pdf|png|jpe?g|gif|svg|webp|ico|ya?ml|tsx?|jsx|wasm|webmanifest)$/i;
export const PLACEHOLDER_HOST = /^(?:https?:\/\/)?(?:www\.)?(?:[\w-]+\.)*(?:(?:example|yourdomain|your-domain|yoursite|your-site|yourwebsite|mydomain|mysite)\.[a-z]{2,24}|[\w-]+\.(?:example|test|invalid|localhost))(?=[/:?#]|$)/i;
// "confirm three basics: 1) Location …; 2) …": a list item a colon or semicolon opens is how a list is written, never a
// figure; "Our team of 1) engineers" and "Plans from (1) dollar" are not (review #1794).
export const INLINE_ORDINAL = /([:;])\s*\(?\d{1,2}\)(?=\s+\p{L})/gu;
// CVL-544 r2: "…is: 1) Define …, 2) Instrument …, 3) …": a run that a colon or semicolon opens at 1) and counts on by
// one is a list, so its later ", 2)" markers are list marks too, and the word after each opens an item. A stray
// ", 3)" is not (INLINE_ORDINAL alone still never takes a comma). Review #1957: each item opens with a capitalised
// everyday word (`common`, "Define", "Check"); "1) day for email", "1) Acme, 2) Hotjar", "1) faster setup" keep the figure.
const ORDINAL_RUN = /([:;,])\s*\(?(\d{1,2})\)(?=\s+(\p{L}+))/gu;
// Review #1957 r2: an item opening with the previous item's word made plural ("1) Day …, 2) Days …") counts, so no list.
// Review #1957 r3: so does its -ies plural ("1) Copy, 2) Copies") and an item opening with a time unit ("1) Hour …").
export const listRun = (t, common) => {
  let n = 0, prev = '';
  return t.replace(ORDINAL_RUN, (m, sep, d, w) => {
    const lw = w.toLowerCase();
    if (Number(d) !== n + 1 || (n === 0 && sep === ',') || !/^\p{Lu}/u.test(w) || !common(w) || lw === `${prev}s` || lw === `${prev}es` || lw === `${prev.replace(/y$/, 'i')}es` || TIME_UNIT.test(lw)) return m;
    n++; prev = lw;
    return `${sep} •`;
  });
};
// An opener ("Trace", "Instrument") reads as an imperative, never a brand, unless a verb form, a modal or an adverb
// follows it ("Trace is …", "Trace also offers …", "Trace never sells …"; review #1957 r2 and r3). Orch 11-01: any -ly
// word counts as an adverb ("Trace reportedly sells …"), except the -ly verbs ("Trace supply chains …").
const CLAIM_NEXT = /^(is|was|are|were|has|had|have|does|did|can|will|could|would|should|may|might|must|shall|won|also|still|never|only|just|now|already|even|often|always|usually|rarely|recently|then|soon|later)$/;
const LY_VERB = /^(apply|reply|supply|rely|ally|fly|multiply|comply|imply)$/;
export const claimNext = (w) => CLAIM_NEXT.test(w) || (/ly$/.test(w) && !LY_VERB.test(w));
// "the most specific block applies" is how-to; any other word after "the most" is a claim ("the most private",
// "the most widely used"): an allow-list, never a deny-list (review #1794).
export const MOST_NEUTRAL = /^(specific|recent|common|important|relevant|restrictive|permissive|likely)$/;
// A heading's topic noun ("Plans, trial and integrations"), not a credential ("integrated with HubSpot").
export const TOPIC_CLAIM = /^integrations?$/;
// "confirm three basics: 1) …", "want three quick answers:": a number word that counts the how-to list a colon opens.
// Only these list nouns ("five seats:", "fifty dollars:", "twelve languages:" are the business's; review #1794).
// CVL-544 r2 (review #1957): only "… two ways to <verb> …:" (its list follows) and "does two things: …" (not about the
// business) count how-to options (gateSentence, two to ten); "two plans", "ten ways to grow", "three things better
// than Hotjar" are the business's or a rival's figures.
// CVL-544 r2: "if / when a week is (too) quiet" is a condition. "If a week passes without a result …", "while a week
// is all Acme needs" are promises: only a conditional before it AND a quiet / slow / busy / calm period after it.
export const QUIET_AFTER = /^\s*(is|was|seems|feels|looks)\s+(too\s+)?(quiet|slow|busy|calm)\b/;
export const CONDITIONAL = /^(if|when|whenever|unless)$/;
export const LIST_NOUN = 'answers|questions|things|steps|basics|choices|options|ways|reasons|rules|checks|tips';
export const LIST_COUNT = new RegExp(`\\b(?<n>${NUMBER_WORD.source.slice(1, -1)})\\s+(?<mid>(?:[\\p{L}'’-]+\\s+){0,2})(?:${LIST_NOUN}):`, 'gu');
// CVL-544: the words of robots.txt and a page's head, written as code ("a Disallow or Allow rule"), are not names.
export const DIRECTIVE = /^(allow|disallow|noindex|nofollow|nosnippet|noarchive|canonical|hreflang|sitemap|user-agent|crawl-delay)$/;
export const HYPHENS = /[\u2010\u2011\u2012\u2043\uFE63]/g;
// A purity or size scale the site itself uses ("18K gold") makes the rest of that scale a fact (24K, 22K, 21K).
export const SCALE = /^\d{1,2}(k|kt|ct)$/;
// Whole-phrase claims (lowercased, folded text), each allowed only verbatim from the source.
export const PHRASE_CLAIMS = [
  [/\bnumber\s+(one|1)\b|\bno\.\s*(one|1)\b|#\s?1\b/g, 'claim'],
  [/\bthe (most|only)\b|\bmost (popular|loved|trusted|requested|wanted|famous|reliable|experienced|beautiful|affordable|luxurious|exclusive)\b|\bonly (one|jeweller|jeweler|store|shop|place|studio|brand|company)\b/g, 'claim'],
  [/\bprice match(es|ed|ing)?\b/g, 'price'],
  [/\b(one|an?)\s+(hour|week|fortnight|century|decade)s?\b|\ba score of\b/g, 'time'],
  [/\ba couple of (days|weeks|hours|minutes)\b|\bopen late\b|\bby the weekend\b/g, 'time'],
  [/\b(the|a) top\b(?!\s+of\s+(this|the|our|your)\s+(page|list|table|screen))|\bgo-to\b|\bbuy one,? get one\b|\bgift with every\b/g, 'claim'],
  [/\b(a |an )?members? of (the|an?)\b/g, 'claim'],
  // pp1080: "in association with", "powered by", and "works with Shopify" (compatibility with a named platform).
  [/\bin association with\b|\bpowered by\b/g, 'claim'],
  [new RegExp(`\\bworks? (with|on) (${BRAND_WORDS})\\b`, 'g'), 'claim'],
];
// Minutes and hours are a service promise next to a service verb ("We resize rings in minutes"), not for the reader's own step.
export const MINUTE_PHRASE = /\b(?:(?:a|an|one|few|a few|couple of)\s+)?(?:minute|hour)s?\b/g;
export const SERVICE_CONTEXT = /\b(engrav\w*|resiz\w*|repl(?:y|ies|ied)|repair\w*|deliver\w*|ship\w*|ready|respond\w*|dispatch\w*)\b/;
// [removed when published: a note that named a real site or a private business detail]
export const SPOKEN_ADDRESS = /\b[a-z0-9-]+\s+dot\s+(com|ae|net|org|co|shop|store|uk|io|info)\b/g;
// A question that opens like one; a headline with a "?" on the end is still a headline.
export const INTERROGATIVE = /^\s*(how|what|why|when|where|which|who|whose|is|are|was|were|can|could|do|does|did|will|would|should|shall|may|might|has|have|had)\b/i;
export const FIRST_PERSON = /\b(we|our|ours|us)\b/i;
export const DAY_PHRASE = /\b(a|one)\s+(day|month|year)\b/g;
export const DAY_CONTEXT = /\b(deliver\w*|ready|experience\w*|ship\w*|dispatch\w*|turnaround|made|make|craft\w*|wait\w*)\b/;
export const ADDRESS = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+|https?:\/\/[^\s)\]]+|\bwww\.[^\s)\]]+|\b(?:[a-z0-9-]+\.)+[a-z]{2,24}\b/gi;
export const ARABIC = /\p{Script=Arabic}/u;

// CVL-749 (live leak): a price figure belongs to what its own clause prices. Only ever blanks more.
const CURRENCY_TOKEN = /^([$€£₹¥]|aed|usd|eur|gbp|sar|qar|kwd|omr|bhd|inr|dhs?|dirhams?|dollars?|euros?|pounds?|riyals?|rupees?)$/;
const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const isNumberWord = (w) => w in ONES || w in TENS || w === 'hundred' || w === 'thousand';
/** Words and numbers in reading order; "1,500" reads as 1500, a currency symbol is a word, "24K" / "9am" stay one word. */
const tokensOf749 = (t) => (String(t ?? '').toLowerCase().replace(/(\d),(?=\d{3}\b)/g, '$1').replace(/(\d)\s*\/\s*(?=\p{L})/gu, '$1 per ').match(/[$€£₹¥]|\d[\d.]*\p{L}*|\p{L}+/gu) ?? []);
/**
 * The price figures of a token list: a plain number, or a number written in words, within two words of a currency word
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 */
function priceFiguresOf(toks) {
  const out = [];
  const nearCurrency = (k) => [k - 2, k - 1, k + 1, k + 2].some((j) => CURRENCY_TOKEN.test(toks[j] ?? ''));
  for (let k = 0; k < toks.length; k++) {
    if (/^\d[\d.]*$/.test(toks[k])) { if (nearCurrency(k)) out.push({ at: k, value: String(Number(toks[k])) }); continue; }
    if (!isNumberWord(toks[k])) continue;
    let total = 0, cur = 0, j = k;
    for (; j < toks.length && (isNumberWord(toks[j]) || (toks[j] === 'and' && isNumberWord(toks[j + 1] ?? ''))); j++) {
      const w = toks[j];
      if (w in ONES) cur += ONES[w]; else if (w in TENS) cur += TENS[w]; else if (w === 'hundred') cur = (cur || 1) * 100; else if (w === 'thousand') { total += (cur || 1) * 1000; cur = 0; }
    }
    if (CURRENCY_TOKEN.test(toks[j] ?? '') || CURRENCY_TOKEN.test(toks[k - 1] ?? '')) out.push({ at: j - 1, value: String(total + cur), spelled: true });
    k = j - 1;
  }
  return out;
}
const SUBJECT_STOP_749 = /^(the|for|and|with|per|from|our|your|you|are|was|were|each|every|all|any|this|that|its|both|also|plus|start|starts|starting|begin|begins|only|just|rising|rises|price|prices|priced|cost|costs|fee|fees|charge|charges|total|how|much|what|which|does|did|will|can|yes|aed|usd|eur|gbp|dhs|dirham|dirhams|dollars|euros)$/;
const CLAUSE_CUT = /^(and|while|same|like|than|but)$/;
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
const RATE_ADVERB_748 = { hourly: 'hour', daily: 'day', nightly: 'night', weekly: 'week', monthly: 'month', yearly: 'year', annually: 'year', annual: 'year' };
function unitsOf(toks, figs, n) {
  const f = figs[n], from = figs[n - 1] ? figs[n - 1].at + 1 : 0, to = figs[n + 1] ? figs[n + 1].at : toks.length;
  const units = new Set();
  for (let j = from; j < to; j++) {
    if (RATE_ADVERB_748[toks[j]]) units.add(RATE_ADVERB_748[toks[j]]);
    if (j <= f.at || !/^(per|each|every)$/.test(toks[j])) continue;
    const w = toks[j + 1] ?? '';
    units.add(/^\p{L}{3,}$/u.test(w) && !SUBJECT_STOP_749.test(w) ? w.replace(/s$/, '') : 'each');
  }
  return units;
}
let owned749 = { raw: null, ties: new Map(), said: new Set(), units: new Map() };
/** For each source word, the figures it goes with: its sentence's only price figure within twelve words. */
function sourceTies(raw) {
  if (owned749.raw === raw) return owned749;
  const ties = new Map();
  const said = new Set();
  const units = new Map();
  for (const sentence of String(raw ?? '').split(/[.!?;\n\u0001]+/)) {
    const toks = tokensOf749(sentence);
    const figs = priceFiguresOf(toks);
    figs.forEach((f, n) => { for (const u of unitsOf(toks, figs, n)) (units.get(f.value) ?? units.set(f.value, new Set()).get(f.value)).add(u); });
    for (const t of toks) if (/^\d[\d.]*$/.test(t)) said.add(String(Number(t)));
    toks.forEach((t, j) => {
      if (!/^\p{L}{3,}$/u.test(t)) return;
      const near = figs.filter((f) => Math.abs(f.at - j) <= 12);
      if (near.length !== 1) return;
      for (const w of new Set([t, t.replace(/s$/, ''), `${t.replace(/s$/, '')}s`])) (ties.get(w) ?? ties.set(w, new Set()).get(w)).add(near[0].value);
    });
  }
  owned749 = { raw, ties, said, units };
  return owned749;
}
/**
 * CVL-749: whether every price figure of `text` belongs to what it prices. Its clause gives the subject words; each
 * word the source ties to a price must be tied to this figure, and at least one must be. Review #2065: a clause is cut
 * (at and/while/same/like/than/but) only between two price figures, so a service named before a cut word with no figure
 * of its own stays in the next figure's clause; with no cut word between two figures, the words between go to both.
 * `about` (a FAQ answer's question, a body text's heading) stands in only when the clause has no tied subject of its
 * own; a "per <unit>" word is no subject. A figure written in words must be one the source gives in figures. No price
 * figure in the line: true.
 */
export function figuresOwned(text, raw, about = '') {
  const toks = tokensOf749(text);
  const figs = priceFiguresOf(toks);
  if (!figs.length) return true;
  const { ties, said, units } = sourceTies(raw);
  const subjects = (list) => list.filter((w) => /^\p{L}{3,}$/u.test(w) && !SUBJECT_STOP_749.test(w) && !isNumberWord(w) && !CURRENCY_TOKEN.test(w));
  const unitless = (list) => list.filter((w, k) => list[k - 1] !== 'per');
  const tied = (list) => subjects(unitless(list)).map((w) => ties.get(w)).filter(Boolean);
  const context = tied(tokensOf749(about));
  return figs.every((f, n) => {
    if (f.spelled && !said.has(f.value)) return false;
    if ([...unitsOf(toks, figs, n)].some((u) => !units.get(f.value)?.has(u))) return false; // CVL-748: per what
    const prev = figs[n - 1], next = figs[n + 1];
    const cutBetween = (a, b) => toks.slice(a + 1, b).findIndex((t) => CLAUSE_CUT.test(t));
    const left = prev ? cutBetween(prev.at, f.at) : -1;
    const right = next ? cutBetween(f.at, next.at) : -1;
    const from = !prev ? 0 : left < 0 ? prev.at + 1 : prev.at + 1 + left + 1;
    const to = !next ? toks.length - 1 : right < 0 ? next.at - 1 : f.at + right;
    const own = tied(toks.slice(from, to + 1));
    const known = own.length ? own : context;
    return known.length > 0 && known.every((t) => t.has(f.value));
  });
}
/** Review #2065: charge words get the yes/no check too ("no cancellation charges", "we charge nothing for …"). */
export const CHARGE_WORD = /^(charge|charges|charged|charging)$/;
const NOT_THE_PRICE = /\b(?:without|no)\s+(?:an?\s+)?(?:credit\s+)?(?:account|card|sign-?up|login|log-?in|registration)s?\b(?![\s-]*(?:fees?|charges?|costs?|prices?|payments?))/gi; // review #2308 F1: "no card charges" denies a charge
const NEGATION_749 = /\b(no|not|never|nobody|none|nothing|zero|without)\b|n['’]t\b/i;
/**
 * CVL-749 (CVA-122 review, Builder's probes): a price word's pair is backed only by a source sentence that STATES it.
 * Never a question ("Is there a courier fee for weekends?", or an FAQ line "Is the courier fee extra" with no "?"; a
 * wh-word asks only with a verb after it: "When you file online, …" states), never a denial of the pair unless the
 * line denies too ("No discounts are available." does not back "Discounts are available"; a denial counts in the
 * pair's own clause, up to 3 words before it or right after is/are, so "The fee covers postage, not translation." still
 * [removed when published: a note that named a real site or a private business detail]
 * does not back "The filing fee is waived"; a figure there is the figure check's). It only narrows saidPhrase.
 * CVL-778: nor a sentence the next one rebuts with denial words alone ("Many think the courier fee is extra. It is not.",
 * "That's a myth.", "Not anymore."); a next sentence with words of its own ("No other fees apply.") rebuts nothing.
 * CVL-782: the list is partial (Builder's #2174 review), so it also takes "That is incorrect.", "It was dropped.",
 * "Wrong again.", "Nope, not here." and a date ("Not since May.", "Not in 2025."); and a rebuttal two sentences on
 * counts past an aside about the claim, a sentence that opens with a word pointing back ("Some say the courier fee is
 * extra. They read it online. It is not."). A sentence between that asks, or makes its own claim, takes the rebuttal
 * itself ("Is that all? No.", "The courier fee is extra. No." after "The setup fee is waived.").
 */
const REBUT_WORD_778 = /^(no|not|never|nope|wrong|false|untrue|myth|incorrect|inaccurate|dropped|scrapped|abolished|removed|it|is|isn|was|wasn|has|been|t|that|this|s|true|so|a|an|quite|actually|really|the|case|anymore|longer|any|more|at|all|again|here|since|in|january|february|march|april|may|june|july|august|september|october|november|december|(19|20)\d\d\.?)$/;
const REBUTS_782 = /^(no|not|never|nope|wrong|false|untrue|myth|incorrect|inaccurate|dropped|scrapped|abolished|removed)$/;
const rebuts778 = (s) => { const t = tokensOf749(s); return t.every((x) => REBUT_WORD_778.test(x)) && t.some((x, j) => REBUTS_782.test(x) || (x === 't' && /n$/.test(t[j - 1] ?? ''))); };
const ASKS_749 = /^[\s\u0001]*(?:(is|are|was|were|do|does|did|can|could|will|would|should|may)\b|(how|what|why|when|where|which|who)\s+(is|are|was|were|do|does|did|can|could|will|would|should|may|much|many|long)\b)/i;
const asks749 = (s) => /\?[\s\u0001]*$/.test(s) || ASKS_749.test(s);
// [removed when published: a note that named a real site or a private business detail]
const ASIDE_782 = /^[\s\u0001]*(it|they|this|that|these|those|he|she|we|you|i)\b/i;
const rebutted782 = (all, k) => rebuts778(all[k + 1] ?? '') || (ASIDE_782.test(all[k + 1] ?? '') && !asks749(all[k + 1] ?? '') && rebuts778(all[k + 2] ?? ''));
const DENIES_749 = (toks, j) => /^(no|not|never|nobody|none|nothing|zero|without)$/.test(toks[j] ?? '') || (toks[j] === 't' && /n$/.test(toks[j - 1] ?? ''));
export function priceStated(words, i, text, raw) {
  const w = words[i], next = words[i + 1], after = words[i + 2];
  const pair = tokensOf749((!next ? [words[i - 1] ?? '', w] : /^(is|are|was|were|be)$/.test(next) && after && !/^\d/.test(after) ? [w, next, after] : [w, next]).join(' '));
  const denies = NEGATION_749.test(String(text ?? ''));
  const stated = (clause) => {
    const toks = tokensOf749(clause);
    return toks.some((_, k) => pair.every((p, n) => toks[k + n] === p) && (denies || ![1, 2, 3].some((d) => DENIES_749(toks, k - d))
      && !(/^(is|are|was|were|be)$/.test(toks[k + 1]) && (DENIES_749(toks, k + 2) || DENIES_749(toks, k + 3)))));
  };
  return (String(raw ?? '').match(/[^.!?;\n\u0001]+[.!?;\n\u0001\s]*/g) ?? []).some((s, k, all) => !asks749(s) && !rebutted782(all, k)
    && s.split(/[,:;–—]|\bbut\b/i).some(stated));
}
/**
 * CVL-749: a price word's clause and the source must agree on yes or no. A negated clause ("there is no cancellation
 * fee", "nobody pays a cancellation fee", "isn't charged") needs a source sentence with the same word (and its
 * qualifier) and a negation. A clause that is not negated must not be one only the source's denials hold ("the courier
 * fee is included" where every source sentence with "courier fee" says no). True when they disagree (blanked).
 */
export function priceNegationUnsaid(text, w, raw) {
  if (/\?\s*$/.test(String(text))) return false; // a question asserts neither (the rest of the gate still judges it)
  // CVL-544 r3: "without an account" / "no card" deny the account or card, not the price ("free tools you can run without
  // an account"); the price word's own negation ("no setup fee") still counts.
  const clauses = String(text).split(/[,;:—–]|\b(?:and|but|while|whereas|although|though)\b/i).filter((c) => new RegExp(`\\b${w}\\b`, 'i').test(c))
    .map((c) => c.replace(NOT_THE_PRICE, ' '));
  if (!clauses.length) return false;
  const sentences = String(raw ?? '').split(/[.!?;\n\u0001]+/);
  return clauses.some((c) => {
    const toks = tokensOf749(c);
    const at = toks.indexOf(w);
    const qualifier = at > 0 && /^\p{L}{3,}$/u.test(toks[at - 1]) && !SUBJECT_STOP_749.test(toks[at - 1]) ? `${toks[at - 1]} ` : '';
    // Fee and charge read as one word ("no hidden charges" where the source says "No hidden fees").
    const nouns = /^(fee|fees|charge|charges)$/.test(w) ? ['fee', 'fees', 'charge', 'charges'] : [w];
    // With no qualifier ("we charge nothing for courier delivery"), the source sentence must also hold the clause's own
    // words ("courier", "delivery"): any other denial of a fee is not this one.
    const content = qualifier ? [] : toks.filter((t, k) => k !== at && /^\p{L}{3,}$/u.test(t) && !SUBJECT_STOP_749.test(t) && !NEGATION_749.test(t) && !/^(fee|fees|charge|charges|nothing|nobody)$/.test(t));
    const holding = sentences.filter((s) => {
      const flat = ` ${tokensOf749(s).join(' ')} `;
      return nouns.some((n) => flat.includes(` ${qualifier}${n} `)) && content.every((t) => flat.includes(` ${t} `));
    });
    if (NEGATION_749.test(c)) return !holding.some((s) => NEGATION_749.test(s));
    return qualifier !== '' && holding.length > 0 && holding.every((s) => NEGATION_749.test(s));
  });
}

// CVL-544 r4 (the SEO v2 Lead's close-out, 10 Nov): markup and HTTP talk are not figures about the business.
// An HTML heading tag ("H1s", "h2") is never a figure or a name.
export const HTML_HEADING_TAG = /^h[1-6]s?$/;
// A status code is HTTP talk after "HTTP", "status", "soft" or "hard" ("soft 404s", "HTTP 500"). A code that is never a
// round count is HTTP talk too when plural or before an error, redirect, page, response or code ("404 errors", "a 301
// redirect"), but not on a line about the business. Before an error, redirect or page it needs a determiner ("a 301
// redirect", "your 404 errors"), and a plural ("404s") no count word before it: "We fixed 503 errors", "Handled 429
// errors", "Over 404s" count work (review #2468). "500 errors", "500 pages" and "404 clients" stay counts.
const HTTP_CODE = /^([1-5]\d\d)(s?)$/;
const ODD_CODE = /^(301|302|303|307|308|401|403|404|410|429|502|503|504)$/;
const HTTP_BEFORE = /^(soft|hard|http|https|status)$/;
const HTTP_AFTER = /^(errors?|redirects?|page|responses?|codes?)$/;
const COUNT_BEFORE = /^(over|more|than|about|around|nearly|almost|approximately|roughly|some|up|to|under|least|of|by|just|only|exactly)$/;
const DETERMINER = /^(a|an|the|any|every|each|your|no|these|those)$/;
/** Token i of the gate's lowercased tokens is a heading tag or a status code in HTTP talk, not a figure. */
export const markupFigure = (toks, i, business = false) => {
  if (HTML_HEADING_TAG.test(toks[i])) return true;
  const m = HTTP_CODE.exec(toks[i]);
  if (!m) return false;
  if (HTTP_BEFORE.test(toks[i - 1] ?? '')) return true;
  if (business || !ODD_CODE.test(m[1])) return false;
  return m[2] === 's' ? !COUNT_BEFORE.test(toks[i - 1] ?? '') : DETERMINER.test(toks[i - 1] ?? '') && HTTP_AFTER.test(toks[i + 1] ?? '');
};
// "Safety first:", "Mobile first." — "first" ending its clause, every time it is in the line, orders priorities. After a
// ranking verb, a copula or a possessive anywhere earlier in its clause ("came first", "named it first", "was first",
// "the region's first") it is a ranking (review #2468; the verb list closed in its round 3). Only "first": "loads in a
// second." is a time.
const RANK_BEFORE = /(?:\b(?:crown|crowned|pick|picked|picks|chose|chosen|choose|call|called|calls|judge|judged|score|scored|award|awarded|top|topped|rank|ranks|ranked|rate|rated|place|placed|came|come|comes|finish|finished|voted|named|listed|is|was|are|were|be|been|being)\b|['’]s\b)[^.:;!?,—–]*\bfirst\b/;
/** The number word w, in the lowercased line, is a clause-ending "first", not a figure. */
export const clauseEndFirst = (w, lower) => w === 'first' && !RANK_BEFORE.test(lower)
  && (lower.match(/\bfirst\b/g) ?? []).length === (lower.match(/\bfirst\s*(?=[:;,.!?—–]|$)/g) ?? []).length;
// CVL-992 (from CVA-234): an instruction to the reader. Its verb opens the line, after any list marker, label ("Noise:"),
// lead-in ("If your goal is …,", "Under each theme,") or adverb; or a label says what the reader must check ("Policies
// you must confirm …:"). Verbs of choosing and checking only: a call to act ("book", "enjoy", "get", "use") is not one.
export const READER_VERB = /^(?:choose|compare|check|confirm|ask|look|consider|prioriti[sz]e|list|note|review|read|verify|decide|plan|capture|observe|comply|respect|understand|add|create|insert|write|research|shortlist|weigh|think|identify|define|match|pick)$/i;
const READER_MUST = /\byou (?:must|should|need to|(?:will|'ll|might|may) want to)\b/i;
const LIST_OPEN = /^\s*(?:\(?\d{1,2}[.)]|[-•*–])\s+/;
const LEAD_IN = /^(?:(?:if|when|whether|before|once|while)\s+your?\b[^,:]*|(?:under|for|in|on|instead of|within|across|after|to)\b[^,:]{0,60})[,:]\s*/i;
const LABEL = /^([^:.!?]{1,80}):\s*/;
export function readerLine(text) {
  let t = String(text ?? '');
  for (let k = 0; k < 8; k++) {
    t = t.replace(LIST_OPEN, '').replace(/^(?:also|then|next|finally|always|just|simply|now)\s+/i, '');
    if (READER_VERB.test((t.match(/^[\p{L}-]+/u) ?? [''])[0])) return true;
    const lead = LEAD_IN.exec(t) ?? LABEL.exec(t);
    if (!lead) return false;
    if (READER_MUST.test(lead[0])) return true;
    t = t.slice(lead[0].length);
  }
  return false;
}
