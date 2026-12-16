// CVL-446 #16d (owner decisions 2026-10-23): AI visibility asks the assistants LIVE, on the site's own money searches.
//
// WHY. DataForSEO's LLM-mentions index holds ChatGPT answers for United States / English only, and Google AI answers
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// monthly read asks, for the top LIVE_QUESTIONS tracked money searches (by volume) in the site's own market:
//   - ChatGPT itself (the llm_scraper: the real ChatGPT answer, searched from the market's location), and
//   - GPT-5 mini with web search (llm_responses, the market named in the prompt),
// and records per answer whether it NAMES the site and whether it CITES the site's own domain, with its sources.
// The passive index read stays only for United States / English, where it holds ChatGPT answers.
//
// HONEST WORDS. A cited answer is "cited by <engine>" in one answer; a name with no link is "named, not linked"; an
// answer that does neither says so. Never "recommends you", never a share of a market: each is one draw.
// Pure: no I/O. The run (lib/ai-visibility-run.ts) does the calls; the room (AiVisibility.jsx) reads the same rule.

/** Money searches asked per site per month (owner decision 1). */
export const LIVE_QUESTIONS = 10;
export const SCRAPER_PATH = '/ai_optimization/chat_gpt/llm_scraper/live/advanced';
export const RESPONSES_PATH = '/ai_optimization/chat_gpt/llm_responses/live';
export const RESPONSES_MODEL = 'gpt-5-mini';
/** GPT-5 mini bills by tokens: its answer is bounded as the room's prompt explorer bounds its own (PROMPT_MAX_OUTPUT_TOKENS). */
export const RESPONSES_MAX_TOKENS = 4096;
/** platform values on seo_ai_mentions rows (one per engine). */
export const ENGINES = Object.freeze({ scraper: 'chat_gpt', responses: 'chat_gpt_web' });
export const ENGINE_NAMES = Object.freeze({ chat_gpt: 'ChatGPT', chat_gpt_web: 'GPT-5 mini (web search)' });
const SOURCE_CAP = 20;
const EXCERPT_CHARS = 500;

const host = (d) => String(d ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^www\./, '');
const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The site's own host (no scheme, port, path or www.). */
export function siteOf(domain) {
  return { domain: host(domain) };
}

/* [removed when published: a note that named a real site or a private business detail] */
export function isSiteHost(sourceDomain, domain) {
  const h = host(sourceDomain);
  const d = host(domain);
  return d !== '' && (h === d || h.endsWith(`.${d}`));
}

/**
 * The answer NAMES the site when it writes the site's own domain, as a whole host: not inside a longer one
 * [removed when published: a note that named a real site or a private business detail]
 * [removed when published: a note that named a real site or a private business detail]
 * a false "named" is the wrong way to be wrong.
 */
export function namesSite(text, domain) {
  const d = host(domain);
  if (!d || !text) return false;
  const re = new RegExp(`(^|[^a-z0-9.-])(www\\.)?${escape(d)}($|[^a-z0-9.-]|\\.(?![a-z0-9]))`);
  return re.test(String(text).toLowerCase());
}

/** Only links a person could open are kept as sources. */
const web = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null);

/** One stored answer row. `kind`: 'cited' (links the site), 'named' (says its name, no link) or 'neither'. */
function row(platform, question, text, sources, domain) {
  const kept = sources.slice(0, SOURCE_CAP);
  const cited = kept.some((s) => isSiteHost(s.domain ?? s.url, domain));
  const named = namesSite(text, domain);
  return {
    platform, question, mentioned: cited || named, cited, named,
    sources: kept, excerpt: text ? String(text).slice(0, EXCERPT_CHARS) : null,
  };
}

/** The ChatGPT scraper's answer (result[0] of the task). Null when it holds no answer at all (a failed read). */
export function scraperRow(question, result, domain) {
  if (!result || typeof result !== 'object') return null;
  const text = typeof result.markdown === 'string' ? result.markdown : null;
  const sources = (Array.isArray(result.sources) ? result.sources : [])
    .map((s) => ({ domain: host(s?.domain ?? web(s?.url)) || null, url: web(s?.url), title: s?.title ?? null }))
    .filter((s) => s.domain || s.url);
  if (text === null && sources.length === 0) return null;
  return row(ENGINES.scraper, question, text, sources, domain);
}

/** GPT-5 mini's answer with web search (result[0]): the message text and its url annotations. Null when empty. */
export function responsesRow(question, result, domain) {
  if (!result || typeof result !== 'object') return null;
  const sections = (Array.isArray(result.items) ? result.items : []).filter((i) => i?.type === 'message').flatMap((i) => (Array.isArray(i.sections) ? i.sections : []));
  const text = sections.map((s) => (typeof s?.text === 'string' ? s.text : '')).join('\n').trim() || null;
  const seen = new Set();
  const sources = sections.flatMap((s) => (Array.isArray(s?.annotations) ? s.annotations : []))
    .filter((a) => web(a?.url) && !seen.has(a.url) && seen.add(a.url))
    .map((a) => ({ domain: host(a.url) || null, url: a.url, title: a.title ?? null }));
  if (text === null && sources.length === 0) return null;
  return row(ENGINES.responses, question, text, sources, domain);
}

/**
 * The question both engines are asked for one money search: a person looking for it, in the market's country, asking
 * where to go. The same words on both engines, so their answers compare (review of #1500: the bare search is not a
 * question). The country is left out when the search already names it.
 */
export function liveQuestion(keyword, countryName) {
  const k = String(keyword ?? '').trim();
  const where = countryName && !k.toLowerCase().includes(countryName.toLowerCase()) ? ` in ${countryName}` : '';
  return `I am looking for ${k}${where}. Which businesses or websites would you suggest?`;
}

/** The same rule for a stored row, for the room: 'cited' | 'named' | 'neither' (an older row without `cited` reads its sources). */
export function mentionKind(stored, domain) {
  const sources = Array.isArray(stored?.sources) ? stored.sources : [];
  if (sources.some((s) => isSiteHost(s?.domain ?? s?.url, domain))) return 'cited';
  return stored?.mentioned ? 'named' : 'neither';
}

/** The words a kind reads as, per engine: one answer each, never a ranking. */
export const KIND_WORDS = Object.freeze({ cited: 'Cites your site', named: 'Writes your address, no link', neither: 'Not named' });

/** The run's sentence: per engine, how many of the asked searches cited or named the site. No figures but counts. */
export function liveSentence(rows, asked, placeName) {
  const parts = Object.entries(ENGINE_NAMES).map(([platform, name]) => {
    const mine = rows.filter((r) => r.platform === platform);
    if (mine.length === 0) return null;
    const cited = mine.filter((r) => r.cited).length;
    const named = mine.filter((r) => !r.cited && r.named).length;
    return `${name} cited your site in ${cited} of ${mine.length} answer${mine.length === 1 ? '' : 's'}${named ? ` and named you without a link in ${named}` : ''}`;
  }).filter(Boolean);
  const where = placeName ? ` in ${placeName}` : '';
  const said = parts.length ? ` ${parts.join('; ')}.` : ' None of the answers could be read.';
  return `We asked your ${asked} top money search${asked === 1 ? '' : 'es'}${where}.${said} Each is one answer, not a ranking.`;
}
