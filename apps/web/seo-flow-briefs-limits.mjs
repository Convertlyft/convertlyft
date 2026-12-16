// The brief maker's limits (seo-flow-briefs.mjs re-exports them): how many ranking pages it reads, which hosts it
// skips, how long it waits on a crawl, its advance lease and when a complete brief may be rebuilt. Moved out of
// seo-flow-briefs.mjs (CVL-482, the 500-line rule); values unchanged.
import { hostOf } from './seo-flow-text.mjs';
import { SEARCH_HOST } from './search-hosts.mjs';

export const MAX_URLS = 5;
/**
 * S1b (2026-10-15): the crawl reads up to this many candidates so an unreadable page is replaced by
 * the next result (positions 6–10) — the evidence is still the first MAX_URLS that read.
 */
export const MAX_CANDIDATES = 8;
/**
 * S1b: hosts that are not a page like the owner's — marketplaces, video, social, forums, reviews.
 * In the 2026-10-15 sample they were most of the pages we could not read (noon, amazon, youtube,
 * facebook, linkedin, quora, tripadvisor). Skipped before the crawl; they stay in the SERP record.
 */
const PLATFORM_HOST = /(^|\.)(amazon\.[a-z.]+|noon\.com|youtube\.com|facebook\.com|instagram\.com|tiktok\.com|linkedin\.com|quora\.com|reddit\.com|pinterest\.[a-z.]+|x\.com|twitter\.com|tripadvisor\.[a-z.]+|ebay\.[a-z.]+|aliexpress\.com)$/i;
export const isPlatform = (domain) => PLATFORM_HOST.test(hostOf(domain));
/** CVL-995: a search engine's own page is not a page like the owner's either; skipped before the crawl the same way. */
export const isSearchHost = (domain) => SEARCH_HOST.test(hostOf(domain));
export const CRAWL_WAIT_MS = 10 * 60_000;
/** A brief's advance lease (advance_claimed_at): one caller at a time; the sweep skips a brief inside it. */
export const BRIEF_LEASE_MINUTES = 15;
/** A complete brief (ready, suggestions ready) is rebuilt by a newer crawl only once it is this old (S1a, 2026-10-15). */
export const COMPLETE_REFRESH_DAYS = 30;

/** CVL-461 S8 (flag seo_read_crawls, default OFF): a brief's ranking pages are read, not audited (the crawler's
 *  purpose 'read'). No flag reader reads OFF. */
export const readCrawlOf = async (deps) => ((await (deps.isFlagOn ?? (async () => false))(deps.pool, 'seo_read_crawls')) ? { read: { render: 'never' } } : {});

/** The page-suggestions call's ceiling on output tokens, per attempt (seo-flow-briefs.mjs writeSuggestions). */
export const BRIEF_MAX_TOKENS = 12_000;
/**
 * CVL-626: the WHOLE time one write may take, both calls together (seo-brief-model-call.mjs). Sized from prod, read
 * 2026-11-16: the 133 first calls that ended ok since 16 Oct took 35 s at the median and 51 s at the p90, and the
 * slowest sat at the old 60-second limit, where 8 briefs were cut on every try. Seconds fit 13.6 + 6.9 per 1,000
 * output tokens (worst miss 25 s), so a reply of the full BRIEF_MAX_TOKENS needs 96 s, or 121 s at the worst miss.
 * 150 s is that plus room for what the sample cannot show: a call over 60 s was cut, so it is not in it.
 * It must also fit the functions that run the writer: tests/seo-brief-write-budget-fits-cvl626.test.ts.
 */
export const BRIEF_WRITE_BUDGET_MS = 150_000;
/** The prompt's bound per attempt, in UTF-8 bytes and so in tokens (a token is at least one byte): fitPrompt cuts the source to it. */
export const BRIEF_INPUT_TOKENS = 50_000;
/** openai/gpt-5 on OpenRouter, read off its models API on 2026-11-01: $1.25 per million prompt tokens, $10 per million completion. */
export const BRIEF_USD_PER_TOKEN = Object.freeze({ prompt: 1.25e-6, completion: 10e-6 });
/** The brief step's reserve for the site's own day and the MCP estimate (SEO_CHAIN_MAX_CREDITS), unchanged. */
export const AI_RESERVE_USD = 0.05;
/**
 * CVL-391 (review of #1928): the step's WORST CASE, held against the platform day before the call (hold only). Two
 * attempts (one retry), each BRIEF_MAX_TOKENS out and at most BRIEF_INPUT_TOKENS in (fitPrompt enforces it): $0.365.
 * A price change needs this constant changed.
 */
export const BRIEF_HOLD_USD = 2 * (BRIEF_MAX_TOKENS * BRIEF_USD_PER_TOKEN.completion + BRIEF_INPUT_TOKENS * BRIEF_USD_PER_TOKEN.prompt);
