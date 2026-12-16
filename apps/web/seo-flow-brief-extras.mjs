// App touch-ups #9 + #11 (2026-10-12) — the two reads a brief needs beyond its
// crawl, kept out of seo-flow-briefs.mjs (a shared file other lanes edit):
//   judge()   is a page like the site's the kind that ranks here? Only asked of
//             create-page briefs; an off-target one drops its opportunity
//             (acted = 'off-target', which the chain's save keeps) and gets no
//             model-written body at all.
//   source()  the text a draft body may take facts from: the site's OWN crawled
//             pages (the mapped page, the home page and its key pages, from the
//             latest full crawl) and the owner's seo_site_context. Nothing else.
//   ownPages() the site's own crawled pages (title + URL), the only link targets (§5 #10).
import { relevance, siteType } from './seo-flow-relevance.mjs';
import { CONTEXT_FIELDS } from './src/dashboard/seo/site-context.js';
import { hostOf } from './seo-flow-text.mjs';
import { fold } from './seo-draft-gate.mjs';
import { CLAIMS, CLAIM_WORD, NUMBER_WORD, PHRASE_CLAIMS, isSuperlative } from './seo-draft-gate-words.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs';

/** Draft-path audit §5 #5: six context fields at 2,000 each plus the pages' text. */
export const SOURCE_MAX_CHARS = 20_000;
/** #5: the pages that say what the site sells, read into SOURCE beside the home and mapped page. */
const KEY_PAGE = /\/(pricing|plans?|products?|features?|solutions?|how-it-works)(\/|$)/i;
const KEY_PAGES_MAX = 4;
// CVL-724: the site's legal pages, whose names (their titles) a brief may use. Never their text: that holds claims.
const LEGAL_PAGE = /^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?(?:policies\/|legal\/|pages\/)?(dpa|subprocessors?|terms(?:-of-(?:service|use|sale))?|tos|privacy(?:-policy)?|cookies?(?:-policy)?|legal|imprint|impressum)\/?$/i;
// Review #1965: every word of a kept name joins the gate's source, so a name is a short title with no figure (in any
// script, or as a number word) and no claim, superlative or promise word. Review #1965 r3: nor a whole-phrase claim the
// gate reads ("the only", "number one", "powered by", "works with Shopify", "one hour"); a fresh RegExp keeps no /g state.
const claimy = (w) => NUMBER_WORD.test(w) || CLAIM_WORD.test(w) || isSuperlative(w) || Object.values(CLAIMS).some((re) => re.test(w));
const legalName = (title) => {
  const n = String(title ?? '').split(/\s+[|–—-]\s+|:\s/)[0].trim();
  const words = n.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  const lower = fold(n).toLowerCase();
  return n && !/\d/.test(lower) && words.length <= 5 && !words.some(claimy) && !PHRASE_CLAIMS.some(([re]) => new RegExp(re.source).test(lower)) ? n : null;
};
/** #10: how many own pages the writer is offered to link to. */
export const OWN_PAGES_MAX = 40;

const linkKey = (u) => String(u ?? '').replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();
/** A page's path, for a log line: never the site's name. */
const pathOf = (u) => { try { return new URL(u).pathname; } catch { return '(no path)'; } };
/** A link's own-site path, or null when it points off the site. Root-relative links are the site's own. */
const pathOn = (url, host) => {
  if (String(url).startsWith('/') && !String(url).startsWith('//')) return linkKey(url) || '/';
  try { const u = new URL(url); return hostOf(u.href) === host ? linkKey(u.pathname) || '/' : null; } catch { return null; }
};

/** #10: a markdown link whose URL is not one of the site's own pages loses its link; its words stay. */
export function checkLinks(text, pages) {
  const host = hostOf(pages?.[0]?.url ?? '');
  const own = new Set((pages ?? []).map((p) => pathOn(p.url, host)));
  let kept = 0;
  let dropped = 0;
  const out = String(text ?? '').replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, words, url) => {
    const path = host ? pathOn(url, host) : null;
    if (path !== null && own.has(path)) { kept++; return all; }
    dropped++;
    return words;
  });
  return { text: out, kept, dropped };
}

/** Draft-path audit §5 #3: how the writer is told to frame the page, by the site's stored type. Null = no line. */
const NO_SHOP_WORDS = 'never shop words (cart, basket, shipping, delivery, returns, in stock)';
export const FRAMING = {
  shop: 'This site is an online shop: write for someone choosing a product to buy.',
  saas: `This site sells software (SaaS): write for someone choosing a tool. Talk about what the product does, its plans, trial and integrations; ${NO_SHOP_WORDS}.`,
  service: `This site sells a service: write for someone choosing who to hire; the next step is an enquiry or a booking; ${NO_SHOP_WORDS}.`,
  lead_gen: `This site collects enquiries: write for someone deciding whether to get in touch; ${NO_SHOP_WORDS}.`,
  content: 'This site publishes guides and articles: answer the searcher fully; no sales pitch.',
};

/** #4: the market's language, said so the writer spells for it. ponytail: English markets only; the rest fall back to the language code. */
const ENGLISH = { 2840: 'American English (US spelling)', 2826: 'British English (UK spelling)', 2036: 'Australian English', 2124: 'Canadian English' };
export function marketLanguage(locationCode, languageCode) {
  const lang = String(languageCode ?? 'en').toLowerCase();
  if (lang === 'en') return ENGLISH[Number(locationCode)] ?? 'English';
  return lang === 'ar' ? 'Arabic' : lang;
}

/** #4: the body's length target: the band most top pages agree on (the checklist's length item), else their median. */
export function wordTarget(b) {
  const band = (b.checklist ?? []).find((c) => c.kind === 'length');
  if (band) return `${band.item} (as ${band.agree} of ${band.of} top pages are)`;
  const counts = (b.facts ?? []).map((f) => f?.wordCount).filter((n) => typeof n === 'number' && n > 0).sort((x, y) => x - y);
  if (!counts.length) return null;
  return `about ${Math.min(2500, counts[Math.floor(counts.length / 2)]).toLocaleString('en-US')} words (the top pages' median)`;
}

/** #4: the post-gate checks a draft carries (suggestions.checks), flagged, never fixed silently. */
export function draftChecks({ title, meta }, keyword) {
  const t = String(title ?? '');
  const out = [
    { check: 'title_length', ok: t.length >= 30 && t.length <= 60, value: t.length },
    { check: 'keyword_in_title', ok: !!keyword && t.toLowerCase().includes(String(keyword).toLowerCase()) },
  ];
  if (meta) out.push({ check: 'meta_length', ok: meta.length >= 120 && meta.length <= 160, value: meta.length });
  return out;
}
/** PT27: the result kind (seo-flow-relevance.mjs pageType) a stored site type is compared as. */
const RESULT_KIND = { shop: 'shop', content: 'guide' };

export function createBriefExtras({ q, spider, env }) {
  /**
   * The newest FULL crawl (seo-full-crawl.mjs), as the brief's own-page facts are read (seo-flow-briefs.mjs). CVL-626: a
   * list run (a re-check, the pass after a crawl) finishes minutes after the full crawl and holds only its listed pages,
   * so read as "the latest run" it gave no text for the brief's page or the home page, and the gate blanked what it
   * could not source.
   */
  async function latestRun(ws) {
    const [r] = await q(`select task_id, summary -> 'templates' -> 'list' as templates from seo_audit_runs
                          where workspace_id = $1 and ${FULL_CRAWL_SQL} and task_id is not null order by finished_at desc nulls last limit 1`, [ws]);
    return r ?? null;
  }

  /** PT27: the site's stored type when it is Confirmed or Estimated (site_types), else null. */
  async function storedType(ws) {
    const [r] = await q(`select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [ws]);
    return r?.type ?? null;
  }

  /** The verdict stored on seo_briefs.relevance, or null for an improve-page brief. */
  async function judge(ws, loc, b, { serp, facts = [], ownFacts = null }) {
    if (b.page_url) return null;
    // PT27: the stored type decides when there is one. A shop is held to shop results, a content site to
    // guides; a service, lead-gen or SaaS site is no result kind, so nothing is dropped for it (as when
    // its type was null). Without one, the crawl's templates decide, as before.
    const stored = await storedType(ws);
    const run = stored ? null : await latestRun(ws);
    const site = stored ? (RESULT_KIND[stored] ?? null) : siteType({ templates: Array.isArray(run?.templates) ? run.templates : [], ownFacts });
    const r = relevance({ siteType: site, results: (serp ?? []).map((s) => ({ ...s, facts: facts.find((f) => f.url === s.url) ?? null })) });
    if (r.offTarget) {
      await q(`update seo_opportunities set acted = 'off-target', acted_at = now()
                where workspace_id = $1 and location_code = $2 and keyword = $3 and action = 'create' and acted is null`, [ws, loc, b.keyword]);
    } else {
      // A fresh brief that is no longer off target brings its opportunity back.
      await q(`update seo_opportunities set acted = null, acted_at = null
                where workspace_id = $1 and location_code = $2 and keyword = $3 and acted = 'off-target'`, [ws, loc, b.keyword]);
    }
    return { serp, siteType: stored ?? r.siteType, offTarget: r.offTarget, message: r.message, counts: r.counts, considered: r.considered, mismatched: r.mismatched };
  }

  /** #10: the latest crawl's own pages (200 documents on the site's host), title + URL, in crawl order. */
  async function ownPages(ws) {
    const run = await latestRun(ws);
    if (!run || !spider.spiderRowsPage) return [];
    const [w] = await q(`select site_url from workspaces where id = $1`, [ws]);
    const host = hostOf(w?.site_url ?? '');
    const page = await spider.spiderRowsPage(env, { ws, runId: run.task_id, query: new URLSearchParams({ documents: '1', status: '200', limit: '500' }) }).catch(() => null);
    const seen = new Set();
    const pages = [];
    for (const r of Array.isArray(page?.rows) ? page.rows : []) {
      if (typeof r?.url !== 'string' || !host || hostOf(r.url) !== host || seen.has(linkKey(r.url))) continue;
      seen.add(linkKey(r.url));
      pages.push({ url: r.url, title: r.title ?? null });
    }
    return pages;
  }

  /** The site's own words, for the prompt and the gate. Empty when there is no crawl: then every fact is a slot. */
  async function source(ws, b, ctx, pages = []) {
    const run = await latestRun(ws);
    const [w] = await q(`select site_url from workspaces where id = $1`, [ws]);
    const keyPages = pages.filter((p) => KEY_PAGE.test(new URL(p.url).pathname)).slice(0, KEY_PAGES_MAX).map((p) => p.url);
    const urls = [...new Set([b.page_url, w?.site_url, ...keyPages].filter(Boolean))];
    // The owner's notes and the mapped page's facts first, page text after, so a trim cuts page text.
    // #5: every context field whole, under its screen label (Orchestrator 2026-10-20: drafts may state it as facts).
    const own = b.own_facts ?? {};
    const parts = [
      [
        ...CONTEXT_FIELDS.filter((f) => String(ctx?.[f.key] ?? '').trim()).map((f) => `${f.label}: ${String(ctx[f.key]).trim()}`),
        ctx?.city, ...(ctx?.brand_terms ?? []),
      ].filter(Boolean).join('\n'),
      [own.title, own.meta, own.h1, ...(own.headings ?? [])].filter(Boolean).join('\n'),
    ];
    if (run && spider.spiderPageText) {
      for (const url of urls) {
        // Said, not dropped: a page with no text leaves the gate less to source lines from, and nothing else shows it.
        const t = await spider.spiderPageText(env, { ws, runId: run.task_id, url }).catch((error) => {
          console.warn(`[briefs] page text not read for ${String(ws).slice(0, 8)} ${pathOf(url)}: ${error?.message ?? error}`);
          return null;
        });
        if (t) parts.push([t.title, t.description, t.h1, ...(t.headings ?? []), t.text].filter(Boolean).join('\n'));
      }
    }
    // The gate judges against exactly the text the prompt sends.
    return parts.filter(Boolean).join('\n\n').slice(0, SOURCE_MAX_CHARS);
  }

  /**
   * Audit #3/#7 (owner 2026-10-20): what the gate needs beyond SOURCE — the site's type (its slot words), and the
   * names it may use: its brand terms, the rivals the owner named, its chosen competitors, and the sites this brief
   * studied (a "Google Analytics alternative" page names its rivals). CVL-482 2.2: here, so the draft's re-check on
   * Save (seo-draft-recheck.mjs) judges by the same names as the brief's writer. CVL-724: `pages` (ownPages) adds each
   * legal page's name, its title before ":" or "|", never one with a figure in it.
   */
  async function gateContext(ws, b, pages = []) {
    const [[ctx], comps, [st], [w]] = await Promise.all([
      q(`select brand_terms, rivals from seo_site_context where workspace_id = $1`, [ws]),
      q(`select domain from seo_competitors where workspace_id = $1 and tier in ('primary', 'secondary')`, [ws]),
      q(`select type from site_types where workspace_id = $1 and status in ('confirmed', 'estimated')`, [ws]),
      q(`select site_url from workspaces where id = $1`, [ws]),
    ]);
    const label = (d) => hostOf(String(d ?? '')).replace(/^www\./, '').split('.')[0];
    const names = [...(ctx?.brand_terms ?? []), ...String(ctx?.rivals ?? '').split(/[,;\n]+/),
      ...comps.map((c) => label(c.domain)), ...(b.top_urls ?? []).map((t) => label(t.domain ?? t.url)),
      ...pages.filter((p) => LEGAL_PAGE.test(pathOn(p.url, hostOf(p.url)) ?? '')).map((p) => legalName(p.title)).filter(Boolean)].map((n) => String(n).trim()).filter(Boolean);
    // CVL-544: the business's own names, so the gate can tell a line about the business from any other.
    const brand = [...(ctx?.brand_terms ?? []), label(w?.site_url)].map((n) => String(n ?? '').trim()).filter(Boolean);
    return { siteType: st?.type ?? null, names: [...new Set([...names, ...brand])], brand: [...new Set(brand)] };
  }

  return { judge, source, storedType, ownPages, gateContext };
}

/**
 * CVL-391 (review r2 of #1928): the brief's prompt within `maxBytes` UTF-8 bytes, a strict bound on its input tokens
 * (a token is at least one byte), so BRIEF_HOLD_USD is its true worst case. `build(source)` makes the prompt; the source
 * is cut first, at a character boundary. A prompt still over without any source throws: the brief is not written, and
 * nothing is bought.
 */
export function fitPrompt(build, source, maxBytes) {
  let s = String(source ?? '');
  for (;;) {
    const prompt = build(s);
    const over = Buffer.byteLength(prompt, 'utf8') - maxBytes;
    if (over <= 0) return prompt;
    if (s === '') throw new Error(`the prompt is ${over} bytes over its ${maxBytes}-byte input bound without any source`);
    const keep = Math.max(0, Buffer.byteLength(s, 'utf8') - over);
    // A cut inside a character decodes to U+FFFD; dropping it keeps the text valid AND makes every pass shorter, so this ends.
    s = Buffer.from(s, 'utf8').subarray(0, keep).toString('utf8').replace(/\uFFFD+$/, '');
  }
}
