/**
 * WHERE A VISIT CAME FROM — the server-side labeller (EPIC-attribution-module, Story 1, Q4/Q5).
 *
 * The tag sends raw inputs only (referrer + the allowlisted landing params); this module turns
 * them into a channel and a platform, so a rule fix is a server deploy plus a relabel, never a
 * tag update on customer sites. `packages/tracker/src/channel.ts` keeps its small copy for the
 * pre-paint swaps in `boot.ts`; `tests/channel-rules.test.ts` pins every difference between them.
 *
 * Channel rules follow GA4's default channel group (support.google.com/analytics/answer/9756891):
 * paid = medium `^(.*cp.*|ppc|retargeting|paid.*)$` or an ad click id. Platform order follows
 * Plausible's source.ex: click-id type, then utm_source, then the referring domain.
 * `fbclid` alone is never paid (PostHog, Plausible, Umami, Rybbit agree); `srsltid` is Google's
 * organic-results marker, never paid.
 *
 * The source lists below are our own, hand-written from the GA4 source categories — not a copy
 * [removed when published: a note that named a real site or a private business detail]
 *
 * PURE: no I/O. Never throws.
 */

export type Channel =
  | 'paid_search' | 'paid_social' | 'paid_shopping' | 'paid_other'
  | 'organic_search' | 'organic_social' | 'organic_shopping'
  | 'email' | 'ai' | 'referral' | 'campaign' | 'direct';

export const CHANNELS: readonly Channel[] = [
  'paid_search', 'paid_social', 'paid_shopping', 'paid_other',
  'organic_search', 'organic_social', 'organic_shopping',
  'email', 'ai', 'referral', 'campaign', 'direct',
];

export interface LabelInput {
  /** document.referrer at the session's entry, '' when none. */
  readonly referrer: string;
  /** The landing URL's allowlisted query params: utm_*, click ids, srsltid, igshid. */
  readonly params: Readonly<Record<string, unknown>>;
  /** The site's own host(s) — the workspace's site and the page's own host. A referrer from one of
   *  them, or from a *.myshopify.com store domain, is the site itself, not a referral. */
  readonly host: string | readonly string[];
}

export interface Label {
  readonly channel: Channel;
  /** Lower-case platform slug ('google', 'meta', 'instagram', …) or the referring host. Null for direct. */
  readonly platform: string | null;
  readonly referring_domain: string;
  /** Kept for the readers that already group on it. */
  readonly search_engine: string;
}

/** Query keys the tag may send as landing params. Anything else is dropped at ingest. */
export const LANDING_PARAM_KEYS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'gclid', 'gbraid', 'wbraid', 'gad_source', 'gclsrc', 'dclid', 'msclkid', 'fbclid', 'ttclid', 'twclid',
  'li_fat_id', 'rdt_cid', 'sccid', 'epik', 'irclid', 'mc_cid', 'igshid', 'srsltid',
] as const;

type Kind = 'search' | 'social' | 'shopping' | 'email' | 'ai';

/** Ad click id → the platform that set it. fbclid is listed but is not paid on its own. */
const CLICK_IDS: Record<string, { platform: string; kind: Kind }> = {
  gclid: { platform: 'google', kind: 'search' },
  gbraid: { platform: 'google', kind: 'search' },
  wbraid: { platform: 'google', kind: 'search' },
  gad_source: { platform: 'google', kind: 'search' },
  gclsrc: { platform: 'google', kind: 'search' },
  dclid: { platform: 'google', kind: 'search' },
  msclkid: { platform: 'microsoft', kind: 'search' },
  ttclid: { platform: 'tiktok', kind: 'social' },
  twclid: { platform: 'x', kind: 'social' },
  li_fat_id: { platform: 'linkedin', kind: 'social' },
  rdt_cid: { platform: 'reddit', kind: 'social' },
  sccid: { platform: 'snapchat', kind: 'social' },
  epik: { platform: 'pinterest', kind: 'social' },
};

/** utm_source aliases (lower-cased, www./.com stripped before lookup). */
const ALIASES: Record<string, string> = {
  adwords: 'google', googleads: 'google', 'google ads': 'google', google_ads: 'google', gads: 'google',
  fb: 'facebook', 'facebook ads': 'meta', facebook_ads: 'meta', fbads: 'meta', meta_ads: 'meta',
  ig: 'instagram', insta: 'instagram',
  bing: 'microsoft', bingads: 'microsoft', 'microsoft ads': 'microsoft', microsoft_ads: 'microsoft',
  tw: 'x', twitter: 'x', 't.co': 'x', yt: 'youtube', 'youtu.be': 'youtube', li: 'linkedin',
  tt: 'tiktok', pin: 'pinterest', snap: 'snapchat', wa: 'whatsapp',
  'chat.openai': 'chatgpt', openai: 'chatgpt', 'chatgpt.com': 'chatgpt', perplexity: 'perplexity',
};

/** Platform → what kind of source it is. Hosts map to platforms through HOSTS below. */
const KINDS: Record<string, Kind> = {
  google: 'search', bing: 'search', microsoft: 'search', yahoo: 'search', duckduckgo: 'search',
  ecosia: 'search', brave: 'search', baidu: 'search', yandex: 'search', naver: 'search', seznam: 'search',
  meta: 'social', facebook: 'social', instagram: 'social', messenger: 'social', x: 'social', linkedin: 'social',
  youtube: 'social', tiktok: 'social', reddit: 'social', pinterest: 'social', snapchat: 'social',
  whatsapp: 'social', threads: 'social', quora: 'social', vk: 'social', telegram: 'social',
  amazon: 'shopping', ebay: 'shopping', etsy: 'shopping', shopify: 'shopping', walmart: 'shopping',
  noon: 'shopping', aliexpress: 'shopping', 'google shopping': 'shopping',
  gmail: 'email', outlook: 'email', yahoomail: 'email', klaviyo: 'email', mailchimp: 'email',
  chatgpt: 'ai', perplexity: 'ai', claude: 'ai', gemini: 'ai', copilot: 'ai',
};

/** Sign-in hosts a visit comes back from (CVL-484): read as the site's own host, so never a channel of their own. */
const SIGN_IN_HOST = /(^|\.)accounts\.google\.[a-z.]{2,6}$/;

/** Anchored host rules, checked in order. The first match names the platform. */
const HOSTS: Array<[RegExp, string]> = [
  [/(^|\.)mail\.google\.com$/, 'gmail'],
  [/(^|\.)(outlook\.live\.com|outlook\.office\.com|outlook\.office365\.com)$/, 'outlook'],
  [/(^|\.)mail\.yahoo\.com$/, 'yahoomail'],
  [/(^|\.)(chatgpt\.com|chat\.openai\.com)$/, 'chatgpt'],
  [/(^|\.)perplexity\.ai$/, 'perplexity'],
  [/(^|\.)claude\.ai$/, 'claude'],
  [/(^|\.)gemini\.google\.com$/, 'gemini'],
  [/(^|\.)copilot\.microsoft\.com$/, 'copilot'],
  [/(^|\.)shopping\.google\.[a-z.]{2,6}$/, 'google shopping'],
  [/(^|\.)google\.[a-z.]{2,6}$/, 'google'],
  [/(^|\.)bing\.com$/, 'bing'],
  [/(^|\.)yahoo\.[a-z.]{2,6}$/, 'yahoo'],
  [/(^|\.)duckduckgo\.com$/, 'duckduckgo'],
  [/(^|\.)ecosia\.org$/, 'ecosia'],
  [/(^|\.)search\.brave\.com$/, 'brave'],
  [/(^|\.)baidu\.com$/, 'baidu'],
  [/(^|\.)yandex\.[a-z.]{2,6}$/, 'yandex'],
  [/(^|\.)naver\.com$/, 'naver'],
  [/(^|\.)seznam\.cz$/, 'seznam'],
  [/(^|\.)instagram\.com$/, 'instagram'],
  [/(^|\.)messenger\.com$/, 'messenger'],
  [/(^|\.)(facebook\.com|fb\.com|fb\.me)$/, 'facebook'],
  [/(^|\.)threads\.net$/, 'threads'],
  [/(^|\.)(t\.co|twitter\.com|x\.com)$/, 'x'],
  [/(^|\.)(linkedin\.com|lnkd\.in)$/, 'linkedin'],
  [/(^|\.)(youtube\.com|youtu\.be)$/, 'youtube'],
  [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)reddit\.com$/, 'reddit'],
  [/(^|\.)pinterest\.[a-z.]{2,6}$/, 'pinterest'],
  [/(^|\.)(whatsapp\.com|wa\.me)$/, 'whatsapp'],
  [/(^|\.)snapchat\.com$/, 'snapchat'],
  [/(^|\.)quora\.com$/, 'quora'],
  [/(^|\.)(vk\.com)$/, 'vk'],
  [/(^|\.)(t\.me|telegram\.org)$/, 'telegram'],
  [/(^|\.)amazon\.[a-z.]{2,6}$/, 'amazon'],
  [/(^|\.)ebay\.[a-z.]{2,6}$/, 'ebay'],
  [/(^|\.)etsy\.com$/, 'etsy'],
  [/(^|\.)walmart\.com$/, 'walmart'],
  [/(^|\.)noon\.com$/, 'noon'],
  [/(^|\.)aliexpress\.[a-z.]{2,6}$/, 'aliexpress'],
];

const SEARCH_ENGINE: Record<string, string> = {
  google: 'google', bing: 'bing', yahoo: 'yahoo', duckduckgo: 'duckduckgo',
  ecosia: 'other', brave: 'other', baidu: 'other', yandex: 'other', naver: 'other', seznam: 'other',
};

const META_PLATFORMS = new Set(['meta', 'facebook', 'instagram', 'messenger']);
const PAID_MEDIUM = /^(.*cp.*|ppc|retargeting|paid.*|display|banner)$/;
const EMAIL_MEDIUM = /^(e[-_ ]?mail|newsletter)$/;
const SOCIAL_MEDIUM = /^(social|social[-_ ]network|social[-_ ]media|sm|organic[-_ ]social)$/;
const SHOPPING_CAMPAIGN = /(^|[^a-df-z])(shop|shopping)/;

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim().slice(0, 255) : '';
}

function hostOf(url: string): string {
  try {
    return url ? new URL(url).hostname.toLowerCase() : '';
  } catch {
    return '';
  }
}

/**
 * CVL-1005: an Android app sends android-app://<package>/ as the referrer, so the host is the app's package name.
 * Exact match only. The packages seen on live data (24 Nov); the app-referrer relabel scope reads the same list.
 */
export const ANDROID_APP_PLATFORMS: Readonly<Record<string, string>> = {
  'com.google.android.gm': 'gmail',
  'com.google.android.googlequicksearchbox': 'google',
  'com.reddit.frontpage': 'reddit',
  'com.laurencedawson.reddit_sync': 'reddit',
};

function platformOfHost(host: string): string | null {
  if (Object.hasOwn(ANDROID_APP_PLATFORMS, host)) return ANDROID_APP_PLATFORMS[host]!;
  for (const [re, p] of HOSTS) if (re.test(host)) return p;
  return null;
}

function platformOfSource(source: string): string {
  const s = source.toLowerCase();
  const alias = ALIASES[s];
  if (alias) return alias;
  const host = s.replace(/^https?:\/\//, '').split('/')[0] ?? '';
  const byHost = platformOfHost(host);
  if (byHost) return byHost;
  const bare = host.replace(/^www\./, '').replace(/\.(com|net|org|ai)$/, '');
  return ALIASES[bare] ?? bare;
}

export function label(input: LabelInput): Label {
  const params = (input && input.params) || {};
  const p = (k: string): string => str((params as Record<string, unknown>)[k]);
  const raw = input && input.host;
  const own = (Array.isArray(raw) ? raw : [raw]).map((h) => String(h || '').toLowerCase().replace(/^www\./, '')).filter(Boolean);
  let referring_domain = hostOf(str(input && input.referrer) || '');
  const bare = referring_domain.replace(/^www\./, '');
  // CVL-484 (owner decision 2026-10-26): a Google sign-in bounce (accounts.google.*) is the person coming back from
  // signing in, never search, so it reads as the site itself, like its own hosts.
  // Behind CVL_CHANNEL_THIS_VISIT with the rest of the rule (off: labelled as before), read per call so a relabel follows it.
  const signIn = process.env.CVL_CHANNEL_THIS_VISIT === '1' && SIGN_IN_HOST.test(bare);
  if (bare && (own.includes(bare) || bare.endsWith('.myshopify.com') || signIn)) referring_domain = '';

  const source = p('utm_source');
  const medium = p('utm_medium').toLowerCase();
  const campaign = p('utm_campaign').toLowerCase();
  const refPlatform = referring_domain ? platformOfHost(referring_domain) : null;
  const srcPlatform = source ? platformOfSource(source) : null;
  const click = Object.keys(CLICK_IDS).find((k) => p(k));
  const fbclid = !!p('fbclid');
  // Owner ruling 2026-10-17: fbclid alone stays organic (§3), but fbclid WITH a Meta source tag is a Meta
  // [removed when published: a note that named a real site or a private business detail]
  const metaTagged = fbclid && !!srcPlatform && META_PLATFORMS.has(srcPlatform);
  // Owner ruling 2026-10-18 (CVL-388 S5): Shopify's Google free-listing tags with no paid medium are organic shopping.
  // CVL-941 (owner 16 Nov, grill Q16) and CVL-949 (owner 17 Nov): utm_medium=product_sync and utm_content=sag_organic ride
  // on every link of Shopify's Google feed, paid Shopping and Performance Max clicks too, so a feed link is a free listing
  // only without a Google ad click id (gclid, gbraid, wbraid, or gad_source, which Google puts on some ad clicks alone;
  // owner 16 Nov); with one it is paid shopping (below). A Meta ad on the same feed link stays paid social.
  const googleAdClick = !!(p('gclid') || p('gbraid') || p('wbraid') || p('gad_source'));
  const productSync = medium === 'product_sync';
  const feedLink = !PAID_MEDIUM.test(medium) && (productSync || p('utm_content').toLowerCase() === 'sag_organic');
  const freeListing = feedLink && !googleAdClick;
  const paid = (!!click && !freeListing) || metaTagged || PAID_MEDIUM.test(medium);

  // Platform: click-id type, then utm_source, then the referring domain (Plausible source.ex).
  let platform: string | null =
    (click && CLICK_IDS[click]?.platform) ||
    (fbclid && paid && !srcPlatform ? 'meta' : null) ||
    srcPlatform ||
    refPlatform ||
    (fbclid ? (referring_domain && /(^|\.)instagram\.com$/.test(referring_domain) ? 'instagram' : 'facebook') : null) ||
    (p('igshid') ? 'instagram' : null) ||
    (p('srsltid') ? 'google' : null) ||
    (referring_domain || null);
  if (fbclid && paid && platform === 'facebook' && !click && !srcPlatform) platform = 'meta';

  const kind: Kind | undefined =
    (click && CLICK_IDS[click]?.kind) || (platform ? KINDS[platform] : undefined) || (fbclid ? 'social' : undefined);
  const search_engine = refPlatform && SEARCH_ENGINE[refPlatform] && !paid ? SEARCH_ENGINE[refPlatform] : '';

  let channel: Channel;
  if (paid) {
    if (SHOPPING_CAMPAIGN.test(campaign) || kind === 'shopping' || (feedLink && googleAdClick)) channel = 'paid_shopping';
    else if (kind === 'search') channel = 'paid_search';
    else if (kind === 'social' || fbclid) channel = 'paid_social';
    else channel = 'paid_other';
  } else if (EMAIL_MEDIUM.test(medium) || p('mc_cid') || kind === 'email') {
    channel = 'email';
  } else if (kind === 'ai') {
    channel = 'ai';
  } else if (p('srsltid') || kind === 'shopping' || freeListing) {
    channel = 'organic_shopping';
  } else if (kind === 'search' || medium === 'organic') {
    channel = 'organic_search';
  } else if (kind === 'social' || fbclid || p('igshid') || SOCIAL_MEDIUM.test(medium)) {
    channel = 'organic_social';
  } else if (source || medium) {
    channel = 'campaign';
  } else if (referring_domain) {
    channel = 'referral';
  } else {
    channel = 'direct';
  }
  return { channel, platform: channel === 'direct' ? null : platform, referring_domain, search_engine };
}

/** A tag-era code read as a label (sessions labelled before the server labeller, old-tag pageviews with no inputs). */
export function fromOldChannel(c: string): Channel {
  const m: Record<string, Channel> = { paid: 'paid_other', social: 'organic_social', llm_referral: 'ai', ai_referral: 'ai' };
  return m[c] ?? ((CHANNELS as readonly string[]).includes(c) ? (c as Channel) : 'referral');
}

/** The tag-era channel slug a new channel collapses to — for the parity test and old readers. */
export function toOldChannel(c: Channel): string {
  if (c.startsWith('paid_')) return 'paid';
  if (c === 'organic_social') return 'social';
  if (c === 'ai') return 'llm_referral';
  if (c === 'organic_shopping') return 'organic_search';
  return c;
}
