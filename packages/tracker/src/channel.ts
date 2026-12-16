/**
 * WHICH CHANNEL THIS VISIT CAME FROM — ONE classifier, two callers.
 *
 * This ladder was inside `tracker.ts` as a closure over `document`, `location`
 * and `navigator`. It is lifted out UNCHANGED (the ordering, the anchors and
 * the comments below are the originals) for one reason: the swap engine in
 * `boot.ts` has to answer "is this person from Instagram?" BEFORE PAINT, and
 * `tracker-main.js` has not loaded at that moment. A second copy of this
 * ladder in the boot artifact would be two definitions of the word "social" in
 * one product, and the day they disagree is the day a swap fires for a
 * population the Analytics room says does not exist. That is the same failure
 * `site-config.ts` documents at length — two switches that never met.
 *
 * So: one file, two importers. `tracker.ts` calls it with the live globals and
 * emits `channel_type` on the pageview exactly as before — WHAT IS INGESTED IS
 * UNCHANGED, and the 216 tests in `tests/tracker.test.ts` are the proof of
 * that, not this sentence. `swap.ts` calls it to decide a rule.
 *
 * PURE, and it has to be: the boot artifact runs before anything is measured,
 * so the classifier may read no storage, make no request, and set nothing.
 */

/** The five UTM keys, captured and used to classify. */
export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const;

/** Every click identifier the tag recognises on a landing URL. */
export const CLICK_ID_KEYS = [
  'gclid', 'gbraid', 'wbraid', 'gad_source', 'gclsrc', 'dclid', 'msclkid', 'fbclid', 'ttclid', 'twclid',
  'li_fat_id', 'rdt_cid', 'mc_cid', 'igshid', 'irclid', 'epik', 'sccid',
] as const;

// BUG-27: mc_cid is a Mailchimp EMAIL id and igshid an ORGANIC Instagram share
// id — captured/retained like the rest, but neither may imply paid.
export const AD_CLICK_ID_KEYS = CLICK_ID_KEYS.filter((k) => k !== 'mc_cid' && k !== 'igshid');

/** Everything the ladder reads, passed in rather than reached for. */
export interface ChannelInput {
  /** `document.referrer`. */
  readonly referrer: string;
  /** `location.search`, with or without its leading `?`. */
  readonly search: string;
  /** `navigator.userAgent`. */
  readonly userAgent: string;
  /** `location.hostname` — a referrer from our own host is not a referral. */
  readonly hostname: string;
}

export interface ChannelReading {
  readonly referring_domain: string;
  readonly search_engine: string;
  readonly channel_type: string;
}

/** The UTM values on this URL. Capped at 255 exactly as the tag's own capture
 *  caps them, so a pathological query string is never carried around whole. */
export function utmFrom(search: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const p = new URLSearchParams(search);
    for (const k of UTM_KEYS) {
      const v = p.get(k);
      if (v) out[k] = v.slice(0, 255);
    }
  } catch {
    /* unparseable */
  }
  return out;
}

/** Marketing channel classification from referrer + UTM + click-ids. */
export function classifyChannel(input: ChannelInput): ChannelReading {
  const ref = input.referrer || '';
  let referring_domain = '';
  try {
    if (ref) referring_domain = new URL(ref).hostname;
  } catch {
    /* bad referrer */
  }
  const utm = utmFrom(input.search);
  let params: URLSearchParams;
  try {
    params = new URLSearchParams(input.search);
  } catch {
    params = new URLSearchParams('');
  }
  const hasClickId = AD_CLICK_ID_KEYS.some((k) => params.has(k));
  const medium = (utm.utm_medium || '').toLowerCase();

  // S3: AI traffic detection — Claude/ChatGPT via UA pattern
  const ua = input.userAgent || '';
  let channel_type = 'direct';
  // DECLARED OUT HERE, and it has to be. The AI-referral branch (d5f7fe4)
  // wrapped this block in an if/else and left `search_engine` scoped inside
  // the else, so the return below could no longer name it and the property
  // stopped being emitted at all — `channel_type: 'organic_search'` with no
  // engine beside it. Two suites caught it; this is the declaration they
  // were failing on.
  let search_engine = '';
  if (/Claude|ChatGPT|GPT-4|Claude-Web/i.test(ua)) {
    channel_type = 'ai_referral';
  } else {
    // Email must win over search-engine: mail.google.com is a Gmail referral,
    // not organic Google. Decide email first, then only classify a search
    // engine for non-mail hosts.
    const isEmail = medium === 'email' || params.has('mc_cid') || /(^|\.)(mail|webmail|e?mail)\./.test(referring_domain);
    // OBS-31 — a PERSON who clicked a citation in an assistant's answer.
    //
    // A different population from the `ai_referral` branch above, which
    // fires on the USER AGENT and therefore describes an agent FETCHING the
    // page. That branch is also unreachable in production: `chatgpt`,
    // `perplexity`, `claudebot` and `anthropic` are all in
    // `packages/db/src/ua-denylist.ts`, so those agents are dropped before
    // ingest. The human arrives in an ordinary browser and only the
    // referrer says where from — which is why both sites could see ChatGPT
    // traffic in their own logs and nothing here.
    //
    // ANCHORED per host, exactly like the search-engine ladder below:
    // [removed when published: a note that named a real site or a private business detail]
    // substring test would say they were. Only hosts that actually serve an
    // answer with citations are listed — `openai.com` is deliberately
    // absent, because a link from their blog is a plain referral.
    const isLlm = /(^|\.)(chatgpt\.com|chat\.openai\.com|perplexity\.ai|claude\.ai|copilot\.microsoft\.com|gemini\.google\.com)$/.test(referring_domain);
    // Same reason email wins over the search engine: `gemini.google.com` is
    // an assistant referral, not organic Google. An AI Overview inside the
    // results page still arrives from `www.google.com` and stays organic.
    if (!isEmail && !isLlm) {
      if (/(^|\.)google\./.test(referring_domain)) search_engine = 'google';
      else if (/(^|\.)bing\./.test(referring_domain)) search_engine = 'bing';
      else if (/(^|\.)yahoo\./.test(referring_domain)) search_engine = 'yahoo';
      else if (/duckduckgo/.test(referring_domain)) search_engine = 'duckduckgo';
      // Each branch anchored — a bare "brave"/"baidu"/"yandex" substring
      // [removed when published: a note that named a real site or a private business detail]
      else if (/(^|\.)(ecosia|brave|baidu|yandex)\./.test(referring_domain)) search_engine = 'other';
    }
    if (hasClickId || /^(cpc|ppc|paid|paidsearch|cpm|display)$/.test(medium)) channel_type = 'paid';
    else if (isEmail) channel_type = 'email';
    // Before social and referral, which is where these clicks used to land.
    else if (isLlm) channel_type = 'llm_referral';
    else if (search_engine) channel_type = 'organic_search';
    // BUG-12: anchored per host exactly like the search/LLM ladders above —
    // [removed when published: a note that named a real site or a private business detail]
    // organic Instagram in-app click.
    else if (params.has('igshid') || /(^|\.)(facebook\.com|instagram\.com|fb\.com|fb\.me|t\.co|twitter\.com|x\.com|linkedin\.com|youtube\.com|youtu\.be|tiktok\.com|reddit\.com|pinterest\.[a-z.]{2,6}|whatsapp\.com|wa\.me)$/.test(referring_domain) || /^(social|social-network|social-media)$/.test(medium)) channel_type = 'social';
    else if (utm.utm_source || medium) channel_type = 'campaign';
    else if (referring_domain && referring_domain !== input.hostname) channel_type = 'referral';
  }
  return { referring_domain, search_engine, channel_type };
}
