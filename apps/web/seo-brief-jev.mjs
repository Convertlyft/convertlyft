// CVL-626 B3 (owner 2026-10-30): Jev's verdicts on every written SEO content brief, new or rebuilt (0520).
//
// A sweep in the 5-minute SEO cron (judgeEndedBriefs in /api/seo-flow, a Vercel cron on the main database user; its
// tests run it as cvl_cron, which 0520 grants all it needs; review #1818 moved it out of the brief writer, so no
// press or rebuild waits on Jev and a build skipped by the hourly bound is judged later) asks Jev closed questions about
// every brief that ended Ready with no answers for its build yet, with the site's own text the writer and gate had (rebuilt
// by the same extras calls), and keeps each answer in seo_brief_judgements for the owner to grade in the Judgements tab:
//   brief:blank        a sentence the fact gate blanked: real_gap, or false_blank (ordinary, or its fact IS in the evidence);
//   brief:fabrication  a kept sentence with a specific fact (a number, a price): supported, or unsupported by the evidence;
//   brief:competitor   a top page the brief read: competitor, or not_competitor (a search engine, a directory, unrelated).
// JEV NEVER EDITS a brief and nothing here changes one. Unsure (no key, a failure, an answer outside the set) is a null
// predicted. NOTHING ACTS on a verdict until its kind's jev_floors row is live (the owner's 95% bar, fitted weekly by
// scripts/insight/jev-calibrate.ts from the owner's grades). Billed to Convertlyft: each Jev call is one vendor_calls row
// (feature brief-jev, actionKind background), never an operator_runs figure (a site's day cap) and never a credit.
// Bounded: PER_KIND questions per kind, AT_ONCE at a time, PER_HOUR calls across Convertlyft, CVL_BRIEF_JEV_OFF=1 stops it.
// It never throws, and it changes no brief.
// `acted` is derivable from the row: predicted is the kind's action answer and confidence ≥ the live floor when written.
import { askClosed, JEV_MODEL } from './seo-jev.mjs';
import { createBriefExtras } from './seo-flow-brief-extras.mjs';
import { spiderPageFacts, spiderPageText, spiderStatus, startSpiderCrawl } from './seo-spider-client.mjs';
import { recordVendorCall } from './vendor-calls.mjs';

export const BRIEF_JEV_FEATURE = 'brief-jev';
/** The question set's version: a floor is fitted per version, so rewording a question starts its kinds over. */
export const BRIEF_JEV_PROMPT = 'brief-jev-1';
export const PER_KIND = 3;
export const AT_ONCE = 3;
export const PER_HOUR = 240;
const EVIDENCE_MAX_CHARS = 6000;
const FACT = /\d|[$€£¥]|\bpercent\b/i;

const GAP = 'A fact checker removed this sentence from an SEO content brief because it could not find the sentence\'s facts in the site\'s own text. Was removing it right?';
const KEPT = 'This sentence was kept in an SEO content brief. Is every specific fact in it supported by the site\'s own text?';
const RIVAL = 'Is this page a real competitor for the search: a business page or an article that ranks for it and answers it?';
export const KINDS = Object.freeze({
  'brief:blank': {
    question: GAP, answers: ['real_gap', 'false_blank'], action: 'false_blank',
    criteria: {
      real_gap: 'The sentence states a specific fact (a number, a price, a name, a claim about this business) that the site\'s own text does not give, so removing it was right.',
      false_blank: 'The sentence is ordinary and states no specific fact, or its fact is in the site\'s own text, so removing it was wrong.',
    },
  },
  'brief:fabrication': {
    question: KEPT, answers: ['supported', 'unsupported'], action: 'unsupported',
    criteria: {
      supported: 'Every number, price, name and claim in the sentence appears in the site\'s own text.',
      unsupported: 'At least one number, price, name or claim in the sentence does not appear in the site\'s own text.',
    },
  },
  'brief:competitor': {
    question: RIVAL, answers: ['competitor', 'not_competitor'], action: 'not_competitor',
    criteria: {
      competitor: 'A business page or an article that answers the search, the kind of page the brief should learn from.',
      not_competitor: 'A search engine\'s own page, a directory or listing site, a login or error page, or a page about something else.',
    },
  },
});

const clip = (s, n = 500) => String(s ?? '').trim().slice(0, n);
const sentences = (t) => String(t ?? '').split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);

/** The questions for one written brief: up to PER_KIND of each kind. Pure. */
export function itemsOf(suggestions, topUrls, facts = []) {
  const s = suggestions && typeof suggestions === 'object' ? suggestions : {};
  const blanked = (Array.isArray(s.gate?.blanked) ? s.gate.blanked : []).map((x) => clip(x?.original)).filter(Boolean);
  const texts = [...(Array.isArray(s.body) ? s.body : []).map((x) => x?.text), ...(Array.isArray(s.faq) ? s.faq : []).map((x) => x?.a)];
  const kept = [...new Set(texts.flatMap(sentences).filter((x) => FACT.test(x) && !/\[Fill in/i.test(x)).map((x) => clip(x)))];
  const pages = (Array.isArray(topUrls) ? topUrls : []).filter((t) => t?.crawlStatus === 'ok' && t?.url).map((t) => clip(t.url));
  const page = (url) => (Array.isArray(facts) ? facts : []).find((f) => f?.url === url) ?? {};
  return [
    ...blanked.slice(0, PER_KIND).map((item) => ({ kind: 'brief:blank', item })),
    ...kept.slice(0, PER_KIND).map((item) => ({ kind: 'brief:fabrication', item })),
    ...pages.slice(0, PER_KIND).map((item) => ({ kind: 'brief:competitor', item, page: { url: item, title: clip(page(item).title, 200), h1: clip(page(item).h1, 200) } })),
  ];
}

/**
 * The judge for a brief maker: `judge(ws, loc, b, suggestions, source, siteType)` asks Jev about the brief just
 * written (b: its row, with id, build_id, keyword, top_urls, facts) and keeps the answers. Never throws.
 * `ask` (tests) replaces Jev: (question, state, answers, { criteria, onScores, onCall }) => answer | null.
 * @param {{ q: (sql: string, params?: unknown[]) => Promise<any[]>, env?: Record<string, string | undefined>, fetchImpl?: typeof fetch,
 *   ask?: ((question: string, state: unknown, answers: string[], opts: { criteria: Record<string, string>, onScores: (s: { confidence: number | null }) => void,
 *     onCall: (facts: Record<string, unknown>) => Promise<void> }) => Promise<string | null>) | null, wordModel?: string | null }} deps
 */
export function briefJudge({ q, env = process.env, fetchImpl = fetch, ask = null, wordModel = null }) {
  const asker = ask ?? ((question, state, answers, { criteria, onScores, onCall }) =>
    askClosed(question, state, answers, { env, fetchImpl, onScores, onCall }, criteria));
  return async function judge(ws, loc, b, suggestions, source, siteType) {
    try {
      if (env.CVL_BRIEF_JEV_OFF === '1' || (!ask && !env.TYPESAFE_API_KEY)) return { skipped: 'off' };
      const [busy] = await q(`select count(*)::int as n from vendor_calls where feature = $1 and created_at > now() - interval '1 hour'`, [BRIEF_JEV_FEATURE]);
      if (Number(busy?.n ?? 0) >= PER_HOUR) return { skipped: 'rate' };
      const [seen] = await q(`select 1 as y from seo_brief_judgements where brief_id = $1 and build_id is not distinct from $2 limit 1`, [b.id, b.build_id ?? null]);
      if (seen) return { skipped: 'judged' }; // a retry of the same build was judged once
      const [lang] = await q(`select language_code from seo_rank_targets where workspace_id = $1 and location_code = $2 order by is_primary desc limit 1`, [ws, loc]);
      const items = itemsOf(suggestions, b.top_urls, b.facts);
      const evidence = String(source ?? '').slice(0, EVIDENCE_MAX_CHARS);
      const versions = { jev: JEV_MODEL, word_model: wordModel ?? 'unknown', prompt: BRIEF_JEV_PROMPT, playbook: 'gate', facts: 'writer-source' };
      const language = lang?.language_code ?? 'en';
      const site = siteType ?? 'unknown';
      // The kinds proven at the owner's bar for exactly these versions: only an answer there may act (`acted`).
      const floors = new Map((await q(`select kind, floor::float8 as floor from jev_floors where live and kind like 'brief:%' and language = $1 and site_type = $2
          and jev_version = $3 and word_model = $4 and prompt_version = $5 and playbook_version = $6 and facts_version = $7`,
        [language, site, versions.jev, versions.word_model, versions.prompt, versions.playbook, versions.facts])).map((f) => [f.kind, Number(f.floor)]));
      const rows = [];
      for (let i = 0; i < items.length; i += AT_ONCE) {
        rows.push(...(await Promise.all(items.slice(i, i + AT_ONCE).map(async (x) => {
          const k = KINDS[x.kind];
          let confidence = null;
          let cost = 0;
          const state = x.kind === 'brief:competitor' ? { search: b.keyword, page: x.page } : { search: b.keyword, sentence: x.item, site_text: evidence };
          const predicted = await asker(k.question, state, k.answers, {
            criteria: k.criteria,
            onScores: (sc) => { confidence = sc.confidence; },
            onCall: async (facts) => {
              cost += Number(facts.costUsd ?? 0) || 0;
              await recordVendorCall({ query: q }, { ...facts, workspaceId: ws, feature: BRIEF_JEV_FEATURE, actionKind: 'background', billedTo: 'convertlyft' });
            },
          }).catch(() => null);
          const picked = k.answers.includes(predicted) ? predicted : null;
          return { ...x, predicted: picked, confidence: picked ? confidence : null, cost };
        }))));
      }
      if (!rows.length) return { judged: 0 };
      const actedOf = (r) => floors.has(r.kind) && r.predicted === KINDS[r.kind].action && r.confidence !== null && r.confidence >= floors.get(r.kind);
      const params = [];
      const values = rows.map((r) => {
        params.push(b.id, ws, b.build_id ?? null, b.keyword, r.kind, r.item, r.predicted, r.confidence, actedOf(r), language, site, JSON.stringify(versions), r.cost);
        const o = params.length - 13;
        return `(${Array.from({ length: 13 }, (_, j) => `$${o + j + 1}`).join(', ')})`;
      });
      // Review #1818 r2: two overlapping ticks keep one answer per question per build (0520 seo_brief_judgements_once).
      const kept = await q(`insert into seo_brief_judgements (brief_id, workspace_id, build_id, keyword, kind, item, predicted, confidence, acted, language, site_type, versions, cost_usd)
               values ${values.join(', ')} on conflict do nothing returning kind, predicted, confidence::float8 as confidence`, params);
      return { judged: kept.length, acted: kept.filter(actedOf).length };
    } catch (error) {
      console.warn(`[briefs] Jev's check not kept for ${String(ws).slice(0, 8)} "${b?.keyword}": ${String(error?.message ?? error).slice(0, 200)}`);
      return { skipped: 'error' };
    }
  };
}

/** Briefs judged per cron tick: about 2 × 9 Jev calls each 5 minutes, inside PER_HOUR. */
export const JUDGE_PER_TICK = 2;
/** A Ready build waits at most this long to be judged; older ones are left (the owner grades what is current). */
const JUDGE_WINDOW = '7 days';

/**
 * The cron's sweep: briefs that ended Ready (or not enough evidence, with a plan) and have no answers for their build yet,
 * oldest first; up to `limit` with something to ask, inside `until`. The site's own text is rebuilt the way the writer
 * built it (seo-flow-briefs.mjs writeSuggestions: the site context, its own pages, extras.source), the site type as the
 * gate read it (extras.gateContext). Returns what it judged and what it skipped; never throws.
 * @param {{ q: (sql: string, params?: unknown[]) => Promise<any[]>, env?: Record<string, string | undefined>, ask?: any, spider?: any,
 *   wordModel?: string | null, limit?: number, until?: number }} deps
 */
export async function judgeEndedBriefs({ q, env = process.env, ask = null, spider = null, wordModel = 'openai/gpt-5', limit = JUDGE_PER_TICK, until = Infinity }) {
  const out = { judged: 0, briefs: 0, skipped: 0 };
  try {
    if (env.CVL_BRIEF_JEV_OFF === '1' || (!ask && !env.TYPESAFE_API_KEY)) return { ...out, off: true };
    const extras = createBriefExtras({ q, spider: spider ?? { startSpiderCrawl, spiderStatus, spiderPageFacts, spiderPageText }, env });
    const judge = briefJudge({ q, env, ask, wordModel });
    const rows = await q(
      `select b.* from seo_briefs b
        where b.suggestions_status = 'ready' and b.status in ('ready', 'not-enough-evidence') and b.updated_at > now() - interval '${JUDGE_WINDOW}'
          and not exists (select 1 from seo_brief_judgements j where j.brief_id = b.id and j.build_id is not distinct from b.build_id)
        order by b.updated_at limit 50`);
    for (const b of rows) {
      if (out.briefs >= limit || Date.now() > until) break;
      if (!itemsOf(b.suggestions, b.top_urls, b.facts).length) continue; // nothing to ask: never rebuilds the text for it
      const [ctx] = await q(`select overview, market, goal, positioning, writing, rivals, city, brand_terms from seo_site_context where workspace_id = $1`, [b.workspace_id]);
      const source = await extras.source(b.workspace_id, b, ctx, await extras.ownPages(b.workspace_id));
      const { siteType } = await extras.gateContext(b.workspace_id, b);
      const r = await judge(b.workspace_id, Number(b.location_code), b, b.suggestions, source, siteType);
      out.briefs += 1;
      if ('judged' in r) out.judged += r.judged; else out.skipped += 1;
      if ('skipped' in r && r.skipped === 'rate') break; // the hour's bound: the rest wait for the next tick
    }
  } catch (error) {
    console.warn(`[briefs] Jev's sweep stopped: ${String(error?.message ?? error).slice(0, 200)}`);
  }
  return out;
}

