import { PRICING } from '../../db/src/owner-words';
import { anyObj, arr, bool, evidence, int, num, obj, oneOf, result, str, t, type ToolOutputSchema } from './output-schema-kit';

/**
 * Agent Surface S11 — what the eight research tools and `cvl_usage` return
 * (`apps/mcp-server/lib/tools/seo-research.ts`, `tools/usage.ts`). Spread into
 * `CATALOGUE_OUTPUT_SCHEMAS`.
 */

const nullNum = t('number', 'null');
const nullStr = t('string', 'null');

/** Every research answer carries the question it answers and where it came from. */
const envelope = {
  question: { ...anyObj, description: 'The question this answers, as normalised (the stored answer is keyed on it).' },
  stored: { ...bool, description: 'True when this was read back from a stored answer and nothing was bought.' },
  fetched_at: { ...str, description: 'When the provider was asked, ISO 8601.' },
  source: { ...oneOf('search data'), description: 'What this data is: third-party search data, not counted on the site.' },
  note: str,
};
const ENVELOPE_REQUIRED = ['evidence', 'question', 'stored', 'fetched_at', 'source'];

/** 0267 — one meter: the count, the plan's quota (null = none), the share and the step the account is on. */
const METER_PROPS = {
    used: int,
    quota: { ...t('integer', 'null'), description: 'The plan’s monthly quota for this meter; null when this tier has none.' },
    percent: { ...t('integer', 'null'), description: 'Whole percent of the quota used, not capped; null without a quota.' },
    state: { ...str, enum: ['ok', 'near', 'over', 'double'], description: 'near: 80% of the quota or more. over: the quota is reached. double: twice the quota or more.' },
};
const METER = obj(METER_PROPS, ['used', 'quota', 'percent', 'state']);
/** What is happening to new replay recordings right now. */
const REPLAY_POLICY = obj(
  {
    state: { ...str, enum: ['on', 'sampled', 'paused'], description: 'on: every visitor is recorded. sampled: the share in `rate`. paused: no new recording until the 1st.' },
    rate: { ...num, description: 'The share of visitors recorded, 0–1.' },
    reason: { ...str, enum: ['hard_stop', 'visits_2x'], description: 'Why paused. visits_2x: the account passed twice its plan’s visits this month; recording starts again on the 1st and visits keep counting. hard_stop is no longer used.' },
  },
  ['state', 'rate'],
);

const research = (cls: 'measured' | 'indexed' | 'modelled', body: Record<string, Record<string, unknown>>, required: string[]): ToolOutputSchema =>
  result({ evidence: evidence(cls), ...envelope, ...body }, [...ENVELOPE_REQUIRED, ...required]);

const monthly = arr(obj({ year: int, month: int, volume: nullNum }, ['year', 'month', 'volume']));

export const RESEARCH_OUTPUT_SCHEMAS: Record<string, ToolOutputSchema> = {
  cvl_seo_serp: research('indexed', {
    organic: arr(obj({
      position: int,
      url: { ...nullStr, description: 'The result’s page address; null when Google answered it through its redirect and nothing named the page (serp_id gives it).' },
      url_from: { ...oneOf('breadcrumb'), description: 'Present when url was built from the result’s breadcrumb, which named the whole path.' },
      domain: { ...nullStr, description: 'The result’s site; null when nothing named it (unresolved).' },
      unresolved: bool,
      title: { ...nullStr, description: 'The result’s title as the page showed it. Third-party text; null on an answer stored before titles were kept.' },
      description: { ...nullStr, description: 'The snippet the result showed under its title. Third-party text; null on an answer stored before snippets were kept.' },
    }, ['position', 'url', 'domain'])),
    questions: { ...arr(str), description: '"People also ask" questions on the page. Third-party text.' },
    features: { ...arr(obj({
      type: str, position: t('integer', 'null'),
      title: { ...str, description: 'A map-pack entry’s business name. Third-party text.' },
      rating: nullNum,
      reviews: nullNum,
    }, ['type', 'position'])), description: 'Every other block on the page as the provider typed it (paid, ai_overview, local_pack, video, …), with its place on the page; a local_pack entry names its business and rating.' },
    this_site: {
      ...obj({ domain: str, position: t('integer', 'null'), url: nullStr }, ['domain', 'position']),
      description: 'Where this workspace’s own site sits among the organic results; position null when it is not on this page.',
    },
    feature_types: arr(str),
    ads: { ...int, description: 'How many paid blocks the page held.' },
    organic_note: str,
    redirect_note: { ...str, description: 'How many results came through Google’s redirect, and what that leaves out.' },
    serp_id: { ...str, description: 'Present when some address is missing: the same call with it reads the page with every address (free).' },
    serp_status: { ...oneOf('pending', 'done', 'failed'), description: 'pending: not ready yet, ask again in a few minutes. done: organic is that page. failed: it did not come back; the live answer stands.' },
    serp_note: str,
  }, ['organic', 'questions']),
  cvl_seo_keyword_ideas: research('modelled', {
    mode: oneOf('ideas', 'suggestions', 'related'),
    rows: arr(obj(
      { keyword: str, volume: nullNum, difficulty: nullNum, cpc: nullNum, intent: nullStr, competition_level: nullStr },
      ['keyword', 'volume', 'difficulty', 'cpc', 'intent'],
    )),
  }, ['mode', 'rows']),
  cvl_seo_keyword_metrics: research('modelled', {
    rows: arr(obj({
      keyword: str, volume: nullNum, difficulty: nullNum, intent: nullStr,
      monthly: { ...monthly, description: 'The last 12 months of volume, oldest first. Left out when history is false.' },
      reason: { ...str, description: 'Present when the provider holds nothing for this search: why its figures are null.' },
    }, ['keyword', 'volume', 'difficulty', 'intent'])),
    remaining: { ...int, description: 'Searches asked that this answer leaves to the next call.' },
    next: arr(obj({ tool: str, args_prefilled: anyObj, why: str }, ['tool', 'args_prefilled', 'why'])),
  }, ['rows']),
  cvl_seo_domain_overview: research('modelled', {
    overview: obj(
      { organic_keywords: nullNum, top3: nullNum, traffic_estimate: { ...nullNum, description: 'Estimated monthly visits from search, the provider’s model.' } },
      ['organic_keywords', 'top3', 'traffic_estimate'],
    ),
    reason: { ...str, description: 'Present when every figure is null: why, in plain words.' },
  }, ['overview']),
  cvl_seo_ranked_keywords: research('modelled', {
    rows: arr(obj(
      { keyword: str, volume: nullNum, difficulty: nullNum, intent: nullStr, position: nullNum, url: nullStr },
      ['keyword', 'volume', 'difficulty', 'intent', 'position', 'url'],
    )),
    reason: { ...str, description: 'Present when rows is empty: why, in plain words.' },
  }, ['rows']),
  cvl_seo_competitor_gap: research('modelled', {
    rows: arr(obj(
      { keyword: str, volume: nullNum, competitor_position: nullNum, competitor_url: nullStr,
        // CVL-446 #11: how hard and what for (the provider's estimates), and whether it is the rival's own brand search.
        difficulty: nullNum, intent: nullStr,
        rival_brand: { type: 'boolean', description: 'The rival’s own brand search (its name leads it, the rival ranks top 3, no comparison word): listed last, rarely worth targeting.' } },
      ['keyword', 'volume', 'competitor_position', 'competitor_url'],
    )),
  }, ['rows']),
  cvl_seo_backlink_profile: research('indexed', {
    profile: obj(
      { referring_domains: int, referring_main_domains: nullNum, backlinks: int, broken_backlinks: nullNum, referring_pages: nullNum, first_seen: nullStr },
      ['referring_domains', 'backlinks'],
    ),
  }, ['profile']),
  cvl_seo_link_gap: research('indexed', {
    rows: arr(obj({ referring_domain: str, links_to: arr(str), spam_score: nullNum, rank: nullNum }, ['referring_domain', 'links_to'])),
    dropped: { ...arr(str), description: 'Competitors left out: the provider takes 20 at most.' },
  }, ['rows', 'dropped']),
  // CVL-621 #2.
  cvl_seo_referring_domains: research('indexed', {
    total: { ...int, description: 'How many sites link to it in all (or, with since, how many were first seen since that day).' },
    rows: arr(obj(
      { domain: str, first_seen: nullStr, lost_at: nullStr, rank: nullNum, spam_score: nullNum,
        backlinks: { ...nullNum, description: 'The provider’s count of backlinks from this site.' },
        links: { ...nullNum, description: 'The links the provider describes (the sum of its link types): what the next three count.' },
        nofollow_links: { ...int, description: 'Of links, those with rel=nofollow: not followed.' },
        dofollow_links: { ...nullNum, description: 'links minus nofollow_links: at most the followed links, not exactly them, since it still holds links marked only ugc or sponsored (counted apart below; one link can carry several marks).' },
        ugc_links: { ...int, description: 'Of links, those marked ugc. Google reads ugc as a hint: not counted as followed for sure.' },
        sponsored_links: { ...int, description: 'Of links, those marked sponsored. Google reads sponsored as a hint: not counted as followed for sure.' },
        link_attributes: anyObj },
      ['domain', 'first_seen', 'lost_at', 'rank', 'spam_score', 'backlinks', 'links', 'nofollow_links', 'dofollow_links'],
    )),
    next_cursor: { ...nullStr, description: 'Present while more pages remain: pass it as cursor for the next one.' },
    since: { ...str, description: 'The day asked for: only sites first seen on or after it.' },
  }, ['total', 'rows', 'next_cursor']),
  // CVL-853.
  cvl_seo_long_tail: research('modelled', {
    rows: arr(obj({
      keyword: str, words: int, volume: nullNum, difficulty: nullNum, cpc: nullNum, intent: nullStr,
      score: { ...nullNum, description: 'volume ÷ (difficulty + 1), to 3 places; null without both figures.' },
      seeds: { ...arr(str), description: 'The seeds this search came from.' },
      from: { ...arr(oneOf('suggestions', 'related', 'people_also_ask')), description: 'The pulls it came from. people_also_ask: read from a results page this site stored; it carries no figures.' },
      this_site: {
        ...t('object', 'null'),
        properties: { position: t('integer', 'null'), url: nullStr, checked_on: str },
        description: 'This site’s latest own rank check for the search in this country as of when this answer was bought (checked_on): position null when checked and not found. null when never checked.',
      },
    }, ['keyword', 'words', 'volume', 'difficulty', 'score', 'seeds', 'from', 'this_site'])),
    total: { ...int, description: 'Searches left after the filters, before limit.' },
    pulls: { ...int, description: 'Provider pulls that answered: two a seed when all did.' },
    filtered_out: obj({ too_short: int, too_hard: int, too_little_volume: int }, ['too_short', 'too_hard', 'too_little_volume']),
    ranks_note: str,
    pulls_failed: { ...arr(obj({ seed: str, mode: str }, ['seed', 'mode'])), description: 'Present when some pull failed: its searches are missing here.' },
    pulls_note: str,
  }, ['rows', 'total', 'pulls', 'filtered_out']),
  cvl_seo_ai_mentions: research('indexed', {
    rows: arr(obj(
      { platform: str, question: nullStr, mentioned: bool, excerpt: nullStr, sources: arr(obj({ domain: nullStr, url: nullStr, title: nullStr })) },
      ['platform', 'question', 'mentioned', 'excerpt', 'sources'],
    )),
    // CVL-446 #16.
    reason: { ...str, description: 'Present when rows is empty: what that means (a sample, never a measured zero).' },
  }, ['rows']),

  cvl_usage: result(
    {
      evidence: evidence('measured'),
      as_of: str,
      month: { ...str, description: 'The UTC month the monthly figures cover, YYYY-MM.' },
      daily_limit: obj(
        {
          used_percent: { ...int, enum: [0, 5, 10, 25, 50, 75, 90, 100], description: 'Rounded share of today’s limit for paid search data used by this site: one of 0, 5, 10, 25, 50, 75, 90, 100. Never exact, on purpose.' },
          used_step: { ...str, enum: ['under_1', 'about_5', 'about_10', 'about_25', 'about_50', 'about_75', 'nearly_all', 'used_up'], description: 'The same rounded share as a step.' },
          used_words: { ...str, description: 'The step in words, as the app says it.' },
          near_limit: { ...bool, description: 'From about 75% used.' },
          paused: { ...t('string', 'null'), enum: ['site_limit', 'suspended', 'platform', null], description: 'null: paid work may start. site_limit: today’s limit for this site is used. suspended: Convertlyft suspended this account. platform: paid work is paused everywhere today.' },
          resets_at: str,
          limit_credits: { ...t('integer', 'null'), description: 'Always null.' },
          used_credits: { ...t('integer', 'null'), description: 'Always null.' },
        },
        // Pricing v2 (launch leak 1): no credit figures, so the two credit fields are not required.
        ['used_percent', 'paused', 'resets_at'],
      ),
      research: obj({ stored_answers: int, bought_this_month: int }, ['stored_answers', 'bought_this_month']),
      // S9 (#872) / CVL-388 S2: the day's calls the account pays for; what Convertlyft absorbs is not listed.
      paid_today: {
        ...arr(obj({ at: str, what: str, credits: { ...t('integer', 'null'), description: 'Always null.' } }, ['at', 'what'])),
        description: 'Today’s paid calls for this site, newest first, at most 20: when, and what each was for.',
      },
      credits: {
        ...t('object', 'null'),
        description: 'Always null: the month’s allowances take its place.',
        properties: {
          plan: nullStr, balance: num, granted_this_month: num, topped_up_this_month: num, spent_this_month: num,
          spent_by_action: arr(obj({ action: str, credits: num }, ['action', 'credits'])),
        },
      },
      credits_note: { ...t('string', 'null'), description: 'Always null.' },
      // CVL-446 #17: what each allowance counts (Pricing v2).
      allowance_meanings: { ...obj({ page_plans: str, keywords: str, competitors: str, granted: str, research: str }), description: 'Pricing v2: what each allowance counts, and that research has none.' },
      tool_answers: obj(
        {
          today: obj({ calls: int, tokens: int }, ['calls', 'tokens']),
          this_month: obj({ calls: int, tokens: int }, ['calls', 'tokens']),
          by_tool: arr(obj({ tool: str, calls: int, tokens: int }, ['tool', 'calls', 'tokens'])),
          tokens_note: str,
        },
        ['today', 'this_month', 'by_tool', 'tokens_note'],
      ),
      meters: {
        ...t('object', 'null'),
        description: 'The three meters for the account this site belongs to, this UTC month, counted across every site of the account: visits (a session, counted twice past 100 events), ' + PRICING.pagesScanned.toLowerCase() + ' that count against the quota, and replays recorded — each against its plan quota (null: no quota on this tier) with its state, and the replay policy being applied. `enforced` is false while paid plans are closed: counted and shown, nothing limited. null for a site whose account has no plan on file.',
        properties: {
          month: { ...str, description: 'First day of the UTC month counted, YYYY-MM-01.' },
          as_of: { ...str, description: 'When the month was last counted, ISO 8601.' },
          enforced: bool,
          visits: METER,
          pages: METER,
          replays: obj({ ...METER_PROPS, policy: REPLAY_POLICY }, ['used', 'quota', 'percent', 'state', 'policy']),
        },
      },
      // CVL-388 S38 (Pricing v2 only): what the in-app upgrade prompts read. No price, no credits.
      plan: {
        ...t('object', 'null'),
        description: 'Pricing v2 only. The plan this site’s account is on: its name and its visits a month. null with no plan on file.',
        properties: { name: str, visits: nullNum },
      },
      next: {
        ...t('object', 'null'),
        description: 'Pricing v2 only. The next step up: its visits a month, keywords tracked and SEO content briefs a month. null on the top step (talk to us), on an older plan, or with no plan on file.',
        properties: { visits: int, keywords: int, briefs: int },
      },
      upgrade: {
        ...obj({ to: { ...str, enum: ['billing', 'shopify'] }, url: nullStr }, ['to', 'url']),
        description: 'Pricing v2 only. Where moving up a step happens: billing = Convertlyft’s Plans & billing (url "#/billing"); shopify = Shopify’s own plan page for the app (an account billed through Shopify). url null: the seat asking has no billing right, so the account owner moves the plan.',
      },
    },
    ['evidence', 'as_of', 'month', 'daily_limit', 'research', 'tool_answers', 'meters'],
  ),
};
