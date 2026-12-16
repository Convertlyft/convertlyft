// P8 (SEO wave 2) — one question, asked of up to four AI assistants through
// the data source's live answer endpoints, each answer kept with whether it
// names the site. open-seo's Prompt Explorer (src/server/features/ai-search/
// services/promptExplorer.ts, src/server/lib/dataforseo/ai.ts and
// llm-models.ts) is the base; the differences are deliberate:
//   - the price is said before the press and reserved by the budget gate;
//   - an answer is stored, so reading it again costs nothing (open-seo keeps a
//     7-day cache and nothing an owner can come back to);
//   - NO paid retry when a model skipped its web search (open-seo buys a second
//     answer), so the charge stays inside the figure the owner was quoted;
//   - a model name the free catalog cannot confirm is NOT sent. The data source
//     bills a task that fails on an unknown `model_name`, so an unconfirmed
//     name is skipped and said, never guessed (open-seo falls back to a pinned
//     list and sends it).
import { mentionRow } from './ai-mention-rule.mjs';

export const PROMPT_MODELS = Object.freeze(['chat_gpt', 'claude', 'gemini', 'perplexity']);
export const PROMPT_MAX_CHARS = 500;
/** open-seo's cap, and the data source's per-call maximum: reasoning models
 *  spend hidden tokens against it, and at 1,024 they return near-empty text. */
export const PROMPT_MAX_OUTPUT_TOKENS = 4096;
/** What is kept of one answer and its sources. */
export const ANSWER_CHARS = 8000;
export const CITATION_CAP = 25;

export const modelsPath = (slug) => `/ai_optimization/${slug}/llm_responses/models`;
export const answerPath = (slug) => `/ai_optimization/${slug}/llm_responses/live`;

/**
 * The newest plain model name for each assistant, by open-seo's rule: a plain,
 * undated, unsuffixed family alias, highest version first (ChatGPT pinned to
 * the tier open-seo verified). Null when the catalog lists none.
 */
const PINNED = { chat_gpt: 'gpt-5.6-luna' };
const LATEST = {
  chat_gpt: /^gpt-(\d+(?:\.\d+)*)$/,
  // Version segments only: a dated release (claude-sonnet-4-6-20260101) is not the alias.
  claude: /^claude-sonnet-(\d{1,2}(?:-\d{1,2})*)$/,
  gemini: /^gemini-(\d+(?:\.\d+)*)-pro$/,
  perplexity: /^sonar-reasoning-pro$/,
};
function compareVersions(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export function pickModelName(slug, catalog) {
  const names = (Array.isArray(catalog) ? catalog : []).filter((n) => typeof n === 'string');
  if (PINNED[slug] && names.includes(PINNED[slug])) return PINNED[slug];
  const rule = LATEST[slug];
  if (!rule) return null;
  let best = null;
  for (const name of names) {
    const m = rule.exec(name);
    if (!m) continue;
    const version = (m[1] ?? '0').split(/[.-]/).map(Number);
    if (!best || compareVersions(version, best.version) > 0) best = { name, version };
  }
  return best?.name ?? null;
}

/** The catalog's names from a free models read (`posted.results` rows). */
export const catalogNames = (results) =>
  (Array.isArray(results) ? results : []).map((r) => r?.model_name).filter((n) => typeof n === 'string');

/** The one task an assistant is asked. Claude alone accepts `force_web_search`. */
// Wave 4 (B): `country` (ISO alpha-2) geolocates the web search. Every model
// refuses it when search is off, so it goes only with search on.
/** @param {string} slug @param {string} modelName @param {string} prompt @param {boolean} webSearch @param {string | null} [country] */
export function answerRequest(slug, modelName, prompt, webSearch, country = null) {
  return [
    {
      user_prompt: prompt,
      model_name: modelName,
      web_search: webSearch,
      ...(webSearch && slug === 'claude' ? { force_web_search: true } : {}),
      max_output_tokens: PROMPT_MAX_OUTPUT_TOKENS,
      ...(webSearch && country ? { web_search_country_iso_code: country } : {}),
    },
  ];
}

const web = (v) => {
  try {
    const u = new URL(String(v ?? ''));
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.toString() : null;
  } catch {
    return null;
  }
};

/**
 * One answer as stored: the visible text, the sources it cites (http(s) only,
 * de-duplicated), whether it searched the web, and whether it names `lookFor`
 * by the room's one mention rule (ai-mention-rule.mjs: the site named in the
 * answer or cited in its sources — never a match anywhere else).
 */
export function readAnswer(results, lookFor) {
  const r = (Array.isArray(results) ? results : [])[0] ?? {};
  const parts = [];
  const citations = [];
  const seen = new Set();
  for (const item of Array.isArray(r.items) ? r.items : []) {
    if (item?.type !== 'message') continue;
    for (const section of Array.isArray(item.sections) ? item.sections : []) {
      if (typeof section?.text === 'string' && section.text.trim()) parts.push(section.text.trim());
      for (const a of Array.isArray(section?.annotations) ? section.annotations : []) {
        const url = web(a?.url);
        if (!url || seen.has(url)) continue;
        seen.add(url);
        citations.push({ url, domain: new URL(url).hostname.replace(/^www\./, ''), title: typeof a?.title === 'string' ? a.title.slice(0, 200) : null });
      }
    }
  }
  const answer = parts.join('\n\n').slice(0, ANSWER_CHARS);
  const kept = citations.slice(0, CITATION_CAP);
  const mentioned = lookFor ? mentionRow(lookFor, { answer, sources: kept }).mentioned : null;
  return {
    answer,
    citations: kept,
    webSearch: r.web_search === true,
    modelName: typeof r.model_name === 'string' ? r.model_name : null,
    mentioned,
  };
}
