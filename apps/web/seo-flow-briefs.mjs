// SEO room rebuild (PRD 2026-10-07) — competitor page briefs, as a small state
// machine on seo_briefs: queued → crawling → ready | not-enough-evidence.
//   1. top 3–5 ranking URLs: from the SERPs rank tracking already bought, or one
//      live SERP when nobody tracks the keyword (paid, gated);
//   2. crawl them with our spider in list mode (robots honoured; max 5 URLs, 30 s
//      each) — a block, timeout or 4xx is recorded as that URL's crawl status;
//   3. facts (structure only) → briefFor (≥3 pages AND ≥60% agreement);
//   4. AI suggestions written for OUR site from the workspace's daily ceiling;
//      never copied from a competitor (noCopy), never a ranking promise.
// Any GET only reads what this stored; "Generate brief" (make-brief) runs it.
// Touch-ups #9/#11 (2026-10-12): authority/government results are never crawled
// as a page to learn from; a create-page brief whose results are not the
// site's kind is judged off target before any model call (seo-flow-brief-extras);
// the model's body + FAQ pass the gate against the site's own text (seo-draft-gate).
import { briefFor, noCopy } from './seo-flow-engine.mjs';
import { briefRestarts, startBriefRow } from './seo-brief-row.mjs'; // CVL-537
import { MIN_AGREE } from './seo-flow-brief.mjs';
import { isAuthority } from './seo-flow-relevance.mjs';
import { createBriefExtras, SOURCE_MAX_CHARS, FRAMING, marketLanguage, draftChecks, wordTarget, checkLinks, OWN_PAGES_MAX, fitPrompt } from './seo-flow-brief-extras.mjs';
import { gateDraft } from './seo-draft-gate.mjs';
import { hostOf } from './seo-flow-text.mjs';
import { startSpiderCrawl, spiderStatus, spiderPageFacts, spiderPageText } from './seo-spider-client.mjs';
import * as defaultProvider from './seo-flow-provider.mjs';
import { recordVendorCall } from './vendor-calls.mjs';
import { keepVersion, REBUILD_FEATURE } from './seo-brief-versions.mjs'; // CVL-626 B1 (0516): versions; the free rebuild
import { allowanceRefusal, countedThisMonth } from './seo-allowances.mjs';
import { FULL_CRAWL_SQL } from './seo-full-crawl.mjs'; // CVL-388 S3
import { briefMarket, storedSerp } from './seo-research-store.mjs'; import { addressRows, preFixEvidence, readDeepTask, readSerpTask, redirectedRows, SERP_DEEP_DEPTH, SERP_TASK_WAIT_MS, titleMatches } from './seo-brief-serp.mjs'; // CVL-788 (iv), CVL-813
import { BRIEF_READ_FLAG, readTiming } from './seo-brief-read.mjs'; // CVL-461 S16/S8
import { queueAutoBriefs } from './seo-briefs-list.mjs'; // CVL-482 3.4

/** The chain's run type (seo-flow-chain.mjs FLOW_RUN_TYPE) as a ledger feature; spelled here because
 *  that module imports this one. Pinned equal by seo-flow-briefs-refused.test.ts. */
export const CHAIN_FEATURE = 'run:seo_flow_auto';

export { MAX_URLS, MAX_CANDIDATES, isPlatform, isSearchHost, CRAWL_WAIT_MS, BRIEF_LEASE_MINUTES, COMPLETE_REFRESH_DAYS, AI_RESERVE_USD } from './seo-flow-briefs-limits.mjs';
import { MAX_URLS, MAX_CANDIDATES, isPlatform, isSearchHost, CRAWL_WAIT_MS, BRIEF_LEASE_MINUTES, COMPLETE_REFRESH_DAYS, readCrawlOf, AI_RESERVE_USD, BRIEF_HOLD_USD, BRIEF_INPUT_TOKENS } from './seo-flow-briefs-limits.mjs';
import { askBriefModel } from './seo-brief-model-call.mjs'; // CVL-626: the model call and its time budget
import { isPlan, planFailure, planJson, refundPlan } from './seo-plan-json.mjs'; import { failureOf, kindOf } from './seo-brief-failure.mjs'; import { siteFields } from './seo-serp-site.mjs'; // CVL-621: results by their site, never Google's redirect; a site-only one (url null) is in `relevance`, never read
/** Mirrors OPERATOR_MODEL_ROUTING.proposal (packages/db/src/operator-routing.ts); a test pins the two equal. */
export const BRIEF_MODEL = 'openai/gpt-5';
const TERMINAL = new Set(['done', 'failed', 'cancelled', 'interrupted']);
// No ranking or traffic promises in anything we suggest (PRD D10).
export const PROMISE_RE = /\b(you will rank|guarantee[sd]?|#\s?1 in|rank (number one|#?1|first)|more traffic by|top of google)\b/i;
const urlHost = (u) => { try { return new URL(u).hostname; } catch { return ''; } };

/** 0330: a brief build is one action — every paid call it makes carries its id, so credits round once. */
const actionOf = (b, endpoint) => ({ actionId: b?.build_id ?? null, actionKind: 'plan', ...(endpoint ? { endpoint } : {}) });
/** CVL-388 S2: what a brief buys before WORD is ours to pay, so a brief that fails is free; the model
 *  pass that writes it (WORD) stays the account's, and the allowance counts a brief only once Ready. */
const beforeWord = (b, endpoint) => ({ ...actionOf(b, endpoint), billedTo: 'convertlyft' });

export function createBriefMaker(deps) {
  const { env, dfsCtx, q, spend, now } = deps;
  const provider = deps.provider ?? defaultProvider;
  const spider = deps.spider ?? { startSpiderCrawl, spiderStatus, spiderPageFacts, spiderPageText };
  const fetchImpl = deps.fetchImpl ?? fetch;
  const extras = createBriefExtras({ q, spider, env });

  const save = (ws, loc, keyword, patch, pendingOnly = false) => { // CVL-506: a ready write loses to a refund (0485)
    const cols = Object.keys(patch);
    const sets = cols.map((c, i) => `${c} = $${i + 4}`).join(', ');
    return q(`update seo_briefs set ${sets}, updated_at = now() where workspace_id = $1 and location_code = $2 and keyword = $3${pendingOnly ? " and suggestions_status = 'pending'" : ''}`,
      [ws, loc, keyword, ...cols.map((c) => (patch[c] !== null && typeof patch[c] === 'object' ? JSON.stringify(patch[c]) : patch[c]))]);
  };

  async function own(ws) {
    const [w] = await q(`select site_url from workspaces where id = $1`, [ws]);
    return hostOf(w?.site_url ?? '');
  }

  /**
   * Ensure a brief exists for (site, keyword, market) and move it one stage on. Returns its status.
   * `onBusy` (#7) is called when another caller holds the brief's lease and nothing was done.
   * `page` (CVL-482 1.1, owner Q2): the page a press named ("Refresh this page"); the brief is LOCKED to it
   * (locked_page, 0467) and every later rebuild keeps it. Naming another page re-makes the brief for that page.
   */
  async function advance(ws, loc, keyword, { force = false, fresh = false, onBusy = null, page = null, free = false, suggestionsOnly = false } = {}) {
    // The restart rule (seo-brief-row.mjs, shared with make-brief's claim). S1a (2026-10-15: a ready brief with a draft
    // came back "read 0 of 5"): a complete brief is not rebuilt by every new crawl. #7: a failed brief starts over.
    const { brief, restart } = await briefRestarts(q, ws, loc, keyword, { force, page });
    let b = brief;
    // CVL-739: Try again on failed suggestions (seo-brief-retry.mjs) writes just them again, never the whole brief
    // (owner 2026-10-19). A start-over from that press would buy results and a crawl outside make-brief's allowance gate
    // and account lock, and a free rebuild's would be paid by the owner.
    if (suggestionsOnly) return b && movable(b) ? claimed(ws, loc, keyword, onBusy, free) : (b?.status ?? 'missing');
    if (restart) {
      // CVL-482 1.1: a press locked to another page that raced past make-brief's check writes nothing here; it answers
      // 'locked' and the press refuses (409), so the last of two presses never silently moves the page.
      if (!(await startBriefRow(q, ws, loc, keyword, page, free))) return 'locked';
      // S1d: "fresh" forgets the evidence, so the rebuild buys the results and reads every page again.
      if (fresh) await q(`update seo_briefs set top_urls = '[]', facts = '[]', relevance = '{"fresh":true}' where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
      [b] = await q(`select * from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
    }
    if (!movable(b)) return b.status;
    return claimed(ws, loc, keyword, onBusy, free);
  }

  const movable = (b) => b.status === 'queued' || b.status === 'crawling'
    || ((b.status === 'ready' || b.status === 'not-enough-evidence') && b.suggestions_status === 'pending');

  /**
   * #7: ONE CALLER AT A TIME moves a brief a stage — the watch sweep, a press, the chain — so two
   * of them never buy the same SERP or model pass. The lease (advance_claimed_at, 15 min) is taken
   * atomically; a caller that does not get it answers the brief's status and buys nothing. It is
   * given back when the stage ends, and when the spend gate refused (nothing was bought); any other
   * failure keeps it, so a brief that may already have bought its SERP is not re-bought inside it.
   *
   * THE ROW THE LEASE RETURNS IS THE ONE ACTED ON, never the one read before it: between the read
   * and the claim another caller may have started the brief and let go, and acting on the old
   * 'queued' would buy the SERP and the crawl a second time. The suggestions pass (ready/pending) is
   * under the same lease, so it is paid once too.
   */
  async function claimed(ws, loc, keyword, onBusy, free = false) {
    const [b] = await q(
      `update seo_briefs set advance_claimed_at = now(), build_id = coalesce(build_id, gen_random_uuid())
        where workspace_id = $1 and location_code = $2 and keyword = $3 and free_build = $4::boolean -- CVL-626: a free build moves only for the free rebuild, which moves no paid one
          and (advance_claimed_at is null or advance_claimed_at < now() - interval '${BRIEF_LEASE_MINUTES} minutes')
          and (status in ('queued', 'crawling') or (status in ('ready', 'not-enough-evidence') and suggestions_status = 'pending'))
        returning *`, [ws, loc, keyword, free]);
    if (!b) {
      const [now] = await q(`select status, advance_claimed_at from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
      if (now?.advance_claimed_at) onBusy?.();
      return now?.status ?? 'queued';
    }
    const release = () => q(`update seo_briefs set advance_claimed_at = null where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
    let out;
    try {
      out = b.status === 'queued' ? await start(ws, loc, b) : b.status === 'crawling' ? await finish(ws, loc, b) : await suggest(ws, loc, b);
    } catch (error) {
      if (error?.cap) await release();
      throw error;
    }
    await release();
    return out;
  }

  async function start(ws, loc, b) {
    const kept = reusable(b); // CVL-788 review: unread evidence tries the paid read, and is the fallback when it cannot happen
    if (kept && !preFixEvidence(b)) return startFromEvidence(ws, loc, b);
    const site = await own(ws);
    const want = { ...(await briefMarket(q, ws, loc)), keyword: b.keyword }; // CVL-446 #8: the dry run's market too
    let top = await q(
      `select s.url, s.domain, s.position from seo_competitor_sightings s join seo_rank_intents i on i.workspace_id = s.workspace_id and i.tag = s.tag
        where s.workspace_id = $1 and i.location_code = $2 and lower(i.keyword) = $3 and s.position is not null
          and i.run_date = (select max(run_date) from seo_rank_intents where workspace_id = $1 and location_code = $2 and lower(keyword) = $3)
        order by s.position limit ${MAX_URLS * 2}`, [ws, loc, b.keyword]); // touch-ups #9: room to replace authority results (and S1b: unreadable ones)
    let questions = [], serpFrom = null, live = false;
    const enough = top.filter((t) => t.url).length >= 3; // CVL-788: a redirect row has no address; sightings and stored SERPs keep no token (CVL-807)
    const deep = b.relevance?.serpDeep?.build === b.build_id ? await readDeepTask(dfsCtx, b.relevance.serpDeep, site, now(), deps.serpGet) : null; if (deep === 'queued') return 'queued'; // CVL-813: page two, once asked, is waited on
    if (deep) ({ rows: top, questions } = deep); else if (!enough || redirectedRows(top, site)) {
      // CVL-446 #8: a results page this site bought or checked for the search within SERP_FRESH_DAYS is read, not bought; "fresh" buys it (S1d).
      try { // CVL-788 (iv): the page bought in task mode (real addresses), ONE task a build, polled until read; 3 tracked addresses still build the brief if that fails
        let serp = b.relevance?.fresh === true ? null : await storedSerp(q, ws, want, now());
        if (serp && redirectedRows(serp.organic, site)) serp = null; // CVL-788: a stored page with a redirect row names no page there
        const task = !serp && b.relevance?.serpTask?.build === b.build_id ? b.relevance.serpTask : null; // a task of an earlier build is not this one's
        if (!serp && !task) { const { taskId } = await spend(ws, provider.RESERVE_USD.serpTask, () => provider.postSerpTask(dfsCtx, want), beforeWord(b, 'serp/google/organic/task_post')); await save(ws, loc, b.keyword, { relevance: { ...(b.relevance ?? {}), serpTask: { id: taskId, build: b.build_id, at: now().toISOString() } } }); return 'queued'; }
        const read = serp ? null : await readSerpTask(dfsCtx, task.id, deps.serpGet); // refused, empty or unreadable: the live page, never a stuck brief
        if (read?.pending && now().getTime() - Date.parse(task.at) < SERP_TASK_WAIT_MS) return 'queued';
        const stored = serp; serp = serp ?? read?.serp ?? await spend(ws, provider.RESERVE_USD.serpAfterTask, () => provider.liveSerp(dfsCtx, want), beforeWord(b, 'serp/google/organic/live/advanced'));
        top = addressRows(serp.organic.filter((o) => o.domain && o.domain !== site && !o.domain.endsWith(`.${site}`)).slice(0, MAX_URLS * 2));
        questions = serp.questions; serpFrom = stored?.from ?? null; live = !stored && !read?.serp;
      } catch (error) { const why = `${String(ws).slice(0, 8)} "${b.keyword}": ${String(error?.message ?? error).slice(0, 120)}`; if (!enough && kept) { console.warn(`[briefs] stored evidence kept for ${why}`); return startFromEvidence(ws, loc, b); } if (!enough) throw error; console.warn(`[briefs] tracked results kept for ${why}`); }
    }
    top = top.map((t) => ({ ...t, ...siteFields(t) })).filter((t) => t.domain && hostOf(t.domain) !== site).slice(0, deep ? SERP_DEEP_DEPTH : MAX_URLS * 2);
    if (!live && b.relevance?.serpDeep?.build !== b.build_id && top.filter((t) => t.url && !isAuthority(t.domain) && !isPlatform(t.domain) && !isSearchHost(t.domain)).length < MAX_CANDIDATES) { const posted = await spend(ws, provider.RESERVE_USD.serpDeep, () => provider.postSerpTask(dfsCtx, { ...want, depth: SERP_DEEP_DEPTH }), beforeWord(b, 'serp/google/organic/task_post')).catch((error) => console.warn(`[briefs] page two not bought for ${String(ws).slice(0, 8)} "${b.keyword}": ${String(error?.message ?? error).slice(0, 120)}`)); if (posted) { await save(ws, loc, b.keyword, { relevance: { ...(b.relevance ?? {}), serpDeep: { id: posted.taskId, build: b.build_id, at: now().toISOString() } } }); return 'queued'; } } // CVL-813 (owner, option a): page one leaves too few pages to read, so positions 11-20 in task mode, once a build; never after a live page
    // Touch-ups #9: relevance reads the real top results, government pages included;
    // the crawl never studies a government or authority page as one to copy.
    const unresolved = top.filter((t) => !t.url).map((t) => ({ position: t.position, domain: t.domain, why: t.why ?? 'page-not-bought' })); // CVL-788: said, and why (tracked rows kept when the page could not be bought)
    const relevance = { serp: top.slice(0, MAX_URLS).map((t) => ({ url: t.url, domain: t.domain, position: t.position, title: t.title ?? null })), ...(serpFrom ? { serpFrom } : {}), ...(unresolved.length ? { unresolved } : {}) };
    top = top.filter((t) => t.url && !isAuthority(t.domain) && !isPlatform(t.domain) && !isSearchHost(t.domain)).slice(0, MAX_CANDIDATES);
    const topUrls = top.map((t) => ({ url: t.url, domain: t.domain, position: t.position, crawlStatus: 'pending', ...(t.title ? { title: t.title } : {}), ...(t.fromCrumb ? { fromCrumb: true } : {}) }));
    if (topUrls.length === 0) {
      await save(ws, loc, b.keyword, { top_urls: [], status: 'not-enough-evidence', reason: 'No ranking pages to study for this search yet', generated_at: now().toISOString(), suggestions_status: 'pending', relevance });
      return 'not-enough-evidence';
    }
    // The crawler refuses the whole list (400) when it refuses one address and
    // names that host. Mark the named page "could not be read" and crawl the rest.
    let listed = topUrls;
    let runId;
    while (!runId) {
      try {
        ({ runId } = await spider.startSpiderCrawl(env, { ws, url: listed[0].url, maxPages: listed.length, listUrls: listed.map((t) => t.url), ...(await readCrawlOf(deps)) }));
      } catch (error) {
        const words = new Set(String(error?.message ?? '').split(/\s+/));
        const refused = error?.status === 400 ? listed.filter((t) => words.has(t.url) || words.has(urlHost(t.url))) : [];
        if (refused.length === 0) throw error;
        for (const t of refused) t.crawlStatus = 'error';
        listed = listed.filter((t) => !refused.includes(t));
        if (listed.length === 0) {
          await save(ws, loc, b.keyword, { top_urls: topUrls, status: 'not-enough-evidence', reason: `Not enough evidence (0 crawled, ${topUrls.length} could not be read)`, generated_at: now().toISOString(), suggestions_status: 'pending', relevance });
          return 'not-enough-evidence';
        }
      }
    }
    await save(ws, loc, b.keyword, { top_urls: topUrls, status: 'crawling', crawl_job_id: runId, groups: { ...(b.groups ?? {}), questionsFromSerp: questions }, relevance });
    return 'crawling';
  }

  /**
   * S1d (2026-10-16): a rebuild within COMPLETE_REFRESH_DAYS of the evidence it has reuses it — the
   * results it bought (relevance.serp) and the pages it read (their stored facts). Only pages that
   * were not read are crawled again; with none, nothing is crawled. "fresh" (advance) forgets it.
   */
  function reusable(b) {
    const top = Array.isArray(b.top_urls) ? b.top_urls : [];
    const age = b.generated_at ? now().getTime() - new Date(b.generated_at).getTime() : Infinity;
    return top.length > 0 && Array.isArray(b.relevance?.serp) && b.relevance.serp.length > 0 && age < COMPLETE_REFRESH_DAYS * 86_400_000;
  }

  async function startFromEvidence(ws, loc, b) {
    const old = Array.isArray(b.facts) ? b.facts : [];
    const topUrls = b.top_urls.map((t) => (t.crawlStatus === 'ok' && old.some((f) => f.url === t.url)
      ? { ...t, reused: true }
      : { url: t.url, domain: t.domain, position: t.position, crawlStatus: 'pending', ...(t.title ? { title: t.title } : {}), ...(t.fromCrumb ? { fromCrumb: true } : {}) })); // CVL-788: a breadcrumb's page is title-checked again
    const toRead = topUrls.filter((t) => !t.reused);
    let runId = null;
    if (toRead.length) {
      try {
        ({ runId } = await spider.startSpiderCrawl(env, { ws, url: toRead[0].url, maxPages: toRead.length, listUrls: toRead.map((t) => t.url), ...(await readCrawlOf(deps)) }));
      } catch {
        for (const t of toRead) t.crawlStatus = 'error';
      }
    }
    await save(ws, loc, b.keyword, { top_urls: topUrls, status: 'crawling', crawl_job_id: runId, relevance: b.relevance });
    return 'crawling';
  }

  async function finish(ws, loc, b) {
    // CVL-461 S16/S8: whether to keep the read's timing (seo_queue_lanes), read first — its own query, before any
    // write of this step. A reader that fails, or none passed (a door without flags), is off.
    const keepRead = deps.isFlagOn ? await deps.isFlagOn(deps.pool, BRIEF_READ_FLAG).catch(() => false) : false;
    let status = null;
    if (b.crawl_job_id) {
      try {
        status = await spider.spiderStatus(env, { ws, runId: b.crawl_job_id });
      } catch {
        status = null;
      }
    }
    // CVL-461 S16/S8 (0471): the crawler's record of this read — its wait for a slot, its length — for the Briefs step.
    // Not save(): the wait below is measured from updated_at, which this must not move.
    // Only while the flag is on, and never this step's failure (a database without 0471 included): logged and dropped.
    const timing = keepRead ? readTiming(status) : null;
    if (timing) {
      await q(`update seo_briefs set read_crawl = $4 where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, b.keyword, JSON.stringify({ runId: b.crawl_job_id, ...timing })])
        .catch((err) => console.warn(`[briefs] read timing not kept: ${String(err?.message ?? err).slice(0, 160)}`));
    }
    // S1d: nothing was crawled (every page reused) — there is no run to wait for.
    const runStatus = b.crawl_job_id ? status?.run?.status ?? status?.status ?? null : 'done';
    const waited = now().getTime() - new Date(b.updated_at).getTime();
    if (!TERMINAL.has(runStatus) && waited < CRAWL_WAIT_MS) return 'crawling';
    const top = Array.isArray(b.top_urls) ? b.top_urls : [];
    const facts = [];
    for (const t of top) {
      if (t.crawlStatus === 'error') continue; // refused before the crawl started: never read, nothing to look up
      if (t.reused) { // S1d: read within the month; its stored facts stand
        delete t.reused;
        const kept = (Array.isArray(b.facts) ? b.facts : []).find((f) => f.url === t.url);
        if (kept) { facts.push(kept); continue; }
      }
      try {
        const f = await spider.spiderPageFacts(env, { ws, runId: b.crawl_job_id, url: t.url });
        t.crawlStatus = f.blockedByRobots ? 'blocked' : f.statusCode >= 400 || f.statusCode === 0 ? 'error' : t.fromCrumb && !titleMatches(t.title, f, t.domain) ? 'mismatch' : 'ok'; // CVL-788: a breadcrumb's page must be the result's
        if (t.crawlStatus === 'ok') facts.push({ url: t.url, ...f });
      } catch {
        t.crawlStatus = TERMINAL.has(runStatus) ? 'error' : 'timeout';
      }
    }
    let ownFacts = null;
    if (b.page_url) {
      const [audit] = await q(`select task_id from seo_audit_runs where workspace_id = $1 and ${FULL_CRAWL_SQL} and task_id is not null order by finished_at desc nulls last limit 1`, [ws]);
      if (audit) ownFacts = await spider.spiderPageFacts(env, { ws, runId: audit.task_id, url: b.page_url }).catch(() => null);
    }
    // Judged before the paid lookup: nothing below it can undo the verdict, and a failure here costs nothing.
    const relevance = await extras.judge(ws, loc, b, { serp: b.relevance?.serp ?? top, facts, ownFacts });
    const [market] = await q(`select language_code from seo_rank_targets where workspace_id = $1 and location_code = $2 limit 1`, [ws, loc]);
    let competitorKeywords = [];
    const okUrls = top.filter((t) => t.crawlStatus === 'ok').map((t) => t.url).slice(0, MAX_URLS);
    if (okUrls.length >= 2) {
      try {
        const got = await spend(ws, provider.RESERVE_USD.intersection, () => provider.pageIntersection(dfsCtx, { urls: okUrls, locationCode: loc, languageCode: market?.language_code ?? 'en' }), beforeWord(b, 'labs/google/page_intersection/live'));
        competitorKeywords = got.rows;
      } catch (error) {
        if (!error?.cap) throw error; // capped: the brief keeps its facts and checklist without supporting keywords
      }
    }
    const pooled = (await q(`select keyword from seo_flow_keyword_pool where workspace_id = $1 and location_code = $2 and source = 'question' and seed = $3 limit 10`, [ws, loc, b.keyword])).map((r) => r.keyword);
    const serpQs = b.groups?.questionsFromSerp ?? [];
    // S1b: readable pages first, in rank order — an unreadable page is replaced by the next result.
    const ranked = [...top.filter((t) => t.crawlStatus === 'ok'), ...top.filter((t) => t.crawlStatus !== 'ok')];
    const brief = briefFor({
      keyword: b.keyword,
      topPages: ranked.map((t) => ({ url: t.url, crawlStatus: t.crawlStatus, facts: facts.find((f) => f.url === t.url) ?? null })),
      ownPage: ownFacts, competitorKeywords, questions: [...new Set([...serpQs, ...pooled])].slice(0, 10),
    });
    // S1a: a rebuild that reads less than the brief already had never replaces it. The previous
    // facts, checklist, keywords and suggestions are still on the row (start() only set the new
    // top pages), so the brief goes back to them; the new reading is dropped.
    const kept = Array.isArray(b.facts) ? b.facts : [];
    if (brief.status !== 'ready' && kept.length >= MIN_AGREE && isPlan(b.suggestions)) { // CVL-790 review: a failed write's {failure} (or {retries}) is no plan to go back to
      await save(ws, loc, b.keyword, {
        status: 'ready', reason: null, suggestions_status: 'ready', ready_at: now().toISOString(), // CVL-482 1.11 (0468)
        top_urls: kept.map((f) => ({ url: f.url, crawlStatus: 'ok' })),
      });
      await ended(ws, loc, b); return 'ready';
    }
    await save(ws, loc, b.keyword, {
      relevance: relevance && b.relevance?.unresolved ? { ...relevance, unresolved: b.relevance.unresolved } : relevance, // CVL-788: rows said stay said
      top_urls: top, facts, own_facts: ownFacts, checklist: brief.checklist, groups: brief.groups,
      status: brief.status, reason: brief.status === 'ready' ? null : `Not enough evidence (${brief.evidence.crawled} crawled, ${brief.evidence.blocked} could not be read)`,
      generated_at: now().toISOString(), suggestions_status: 'pending',
    });
    return suggest(ws, loc, { ...b, top_urls: top, facts, own_facts: ownFacts, checklist: brief.checklist, groups: brief.groups, status: brief.status, relevance });
  }

  const ended = (ws, loc, b) => keepVersion(q, ws, loc, b.keyword, b.free_build ? 'rebuild' : 'build'); // CVL-626 B1: every ended build kept
  // CVL-790: every failed write keeps its failure on the brief (seo-brief-failure.mjs); the retry count beside it stays.
  // Never without a failure, and never a NULL suggestions: jsonb_set is STRICT, and a NULL there wipes retries and presses.
  const failWith = async (ws, loc, b, failure = failureOf('writer_error', b, now())) => {
    await q(`update seo_briefs set suggestions_status = 'failed', suggestions = coalesce(suggestions, '{}'::jsonb) || jsonb_build_object('failure', $4::jsonb), updated_at = now()
              where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, b.keyword, JSON.stringify(failure)]);
    await ended(ws, loc, b);
  };
  const failed = async (ws, loc, b, failure) => { await refundPlan(q, b); await failWith(ws, loc, b, failure); }; // CVL-506
  async function suggest(ws, loc, b) {
    // Touch-ups #9: relevance BEFORE generating — an off-target create page gets no suggestions and no body.
    if (b.relevance?.offTarget) { await failWith(ws, loc, b, failureOf('off_target', b, now())); return b.status; }
    if (!env.OPENROUTER_API_KEY) { await failWith(ws, loc, b, failureOf('no_model_key', b, now())); return b.status; }
    let out;
    try {
      out = await spend(ws, AI_RESERVE_USD, () => writeSuggestions(ws, b), (b.free_build ? beforeWord : actionOf)(b, '/chat/completions'), BRIEF_HOLD_USD);
    } catch (error) {
      // CVL-496: a failed write said nothing anywhere (the model call itself was 'ok'). The log names the brief and why.
      if (!error?.cap) console.warn(`[briefs] plan not written for ${String(ws).slice(0, 8)} "${b.keyword}": ${planFailure(error)}`);
      await (error?.cap ? save(ws, loc, b.keyword, { suggestions_status: 'credits-out' }).then(() => ended(ws, loc, b)) : failed(ws, loc, b, failureOf(kindOf(error), b, now(), error)));
      return b.status;
    }
    if (out.fit) return misfit(ws, loc, b, out.fit.why); // CVL-992 item 2
    const topPages = (b.facts ?? []).map((f) => ({ facts: f }));
    const clean = noCopy(out.suggestions, topPages);
    const safe = (s) => (s && !PROMISE_RE.test(s) ? s : null);
    const suggestions = { ...clean, title: safe(clean.title), meta: safe(clean.meta), outline: clean.outline.filter(safe), questions: clean.questions.filter(safe) };
    // Touch-ups #11: every model-written field keeps only what the site's own text says — body and
    // answers get [Fill in: …] slots; title, meta, outline, questions and FAQ pairs that fail are dropped.
    const draft = {
      title: suggestions.title, meta: suggestions.meta, outline: suggestions.outline, questions: suggestions.questions,
      body: out.suggestions.body ?? [], faq: out.suggestions.faq ?? [],
    };
    // CVL-388 S4: no second opinion. The Jev grounding pass could keep a sentence this gate rejected,
    // with no measured floor; the gate's rule stands until a calibrated CHECK (S12) replaces it.
    const { siteType, names, brand } = await extras.gateContext(ws, b, out.ownPages); // CVL-482 2.2, CVL-724: shared with the draft's re-check
    Object.assign(suggestions, gateDraft(draft, out.source ?? '', { keyword: b.keyword, fallbackMeta: b.own_facts?.meta ?? null, fallbackTitle: b.own_facts?.title ?? null, siteType, names, brand }));
    suggestions.checks = draftChecks(suggestions, b.keyword); // draft-path audit §5 #4: flagged, not re-asked
    // #10: a link survives only to one of the site's own crawled pages.
    const link = (t) => checkLinks(t, out.ownPages).text;
    suggestions.body = (suggestions.body ?? []).map((x) => (typeof x?.text === 'string' ? { ...x, text: link(x.text) } : x));
    suggestions.faq = (suggestions.faq ?? []).map((x) => (typeof x?.a === 'string' ? { ...x, a: link(x.a) } : x));
    if (!isPlan(suggestions)) { // #1646 review: the checks above can strip the title or every heading; never shown as done
      console.warn(`[briefs] plan not written for ${String(ws).slice(0, 8)} "${b.keyword}": the checks left no title or no heading`);
      await failed(ws, loc, b, failureOf('no_plan', b, now())); // CVL-790 (Orch review): this path too keeps its failure
      return b.status;
    }
    await save(ws, loc, b.keyword, { suggestions, suggestions_status: 'ready', ready_at: now().toISOString() }, true); await ended(ws, loc, b); // CVL-482 1.11 (0468): the brief reads Ready
    return b.status;
  }
  /** CVL-992 item 2: only the chain's own first build of an auto brief for a page is asked whether the search fits it. */
  const asksFit = async (b) => Boolean(b.auto && b.page_url && !b.free_build && !(b.notify_requested_by ?? []).length)
    && !(await q(`select 1 from seo_brief_versions where brief_id = $1 limit 1`, [b.id])).length;
  /**
   * CVL-992 item 2 (CVA-234): the model's own verdict that an auto brief's search is about something its page is not. The
   * brief is not written (no plan shown, its charge refunded), it says why, and its search is marked Not for us, as an
   * off-target new page's is (seo-flow-brief-extras.mjs judge), so the chain never briefs it again.
   */
  async function misfit(ws, loc, b, why) {
    const relevance = { ...(b.relevance ?? {}), offTarget: true, fits: false, message: `This search is about something its page is not${why ? `: ${why}` : '.'}` };
    await save(ws, loc, b.keyword, { relevance });
    await q(`update seo_opportunities set acted = 'off-target', acted_at = now() where workspace_id = $1 and location_code = $2 and keyword = $3 and acted is null`, [ws, loc, b.keyword]);
    await failed(ws, loc, { ...b, relevance }, failureOf('off_page', b, now()));
    return b.status;
  }
  async function writeSuggestions(ws, b) {
    const [ctx] = await q(`select overview, market, goal, positioning, writing, rivals, city, brand_terms from seo_site_context where workspace_id = $1`, [ws]);
    const ownPages = await extras.ownPages(ws);
    const source = await extras.source(ws, b, ctx, ownPages);
    const own = b.own_facts ?? {};
    // Draft-path audit §5 #3/#4: the type frames the page; the brief goes in whole.
    const siteType = await extras.storedType(ws);
    const [opp] = await q(`select intent from seo_opportunities where workspace_id = $1 and location_code = $2 and keyword = $3 and intent is not null limit 1`, [ws, b.location_code, b.keyword]);
    const [market] = await q(`select language_code from seo_rank_targets where workspace_id = $1 and location_code = $2 limit 1`, [ws, b.location_code]);
    const decided = b.decisions ?? {};
    const keywords = [...new Set([
      ...(b.groups?.supporting ?? []).map((k) => (typeof k === 'string' ? k : k?.keyword)),
      ...Object.keys(decided).filter((k) => decided[k] === 'add'),
    ].filter((k) => k && decided[k] !== 'skip'))].slice(0, 20);
    const target = wordTarget(b);
    const askFit = await asksFit(b);
    const prompt = fitPrompt((src) => [ // CVL-391: within BRIEF_INPUT_TOKENS bytes, so BRIEF_HOLD_USD bounds it
      `Write page suggestions for the search "${b.keyword}" on our own site${b.page_url ? ` (page ${b.page_url})` : ' (a new page)'}.`,
      ...(FRAMING[siteType] ? [FRAMING[siteType]] : []),
      `Our page today: title "${own.title ?? ''}", meta "${own.meta ?? ''}", H1 "${own.h1 ?? ''}", headings: ${JSON.stringify((own.headings ?? []).slice(0, 20))}.`,
      `What most top-ranking pages have that ours lacks: ${JSON.stringify((b.checklist ?? []).map((c) => `${c.kind}: ${c.item} (${c.agree} of ${c.of} top pages)`))}.`,
      ...(keywords.length ? [`Related searches to work in where they fit naturally: ${JSON.stringify(keywords)}.`] : []),
      ...(opp?.intent ? [`Search intent: ${opp.intent}.`] : []),
      `Write in ${marketLanguage(b.location_code, market?.language_code)}.`,
      `Questions searchers ask: ${JSON.stringify(b.groups?.questions ?? [])}.`,
      `Writing rules: ${String(ctx?.writing ?? '')} Plain English. Do not copy any competitor wording. Do not promise rankings or traffic. Do not invent facts, prices or numbers about the business.`,
      `SOURCE — the site's own pages and the owner's notes, the ONLY facts you may state about the business:
${src}`,
      `For "body", write under each H2 of your outline as much as it needs${target ? `, so the whole body is ${target}` : ''}. For "faq", answer each FAQ question. Use only facts in SOURCE. Where a sentence needs a fact SOURCE does not give (a price, time, figure, guarantee, delivery or returns term, or a name), write [Fill in: what the owner must add] instead of guessing.`,
      ...(ownPages.length ? [`Our own pages, to link to: ${JSON.stringify(ownPages.slice(0, OWN_PAGES_MAX).map((p) => `${p.title ?? ''} — ${p.url}`))}. In "body", link to 2–4 of them where they help the reader, as markdown links [words](url), using only these URLs.`] : []),
      // Owner 2026-10-19: the "Site Ranking Checker" meta never said whose page it was.
      `The meta description names the business${(ctx?.brand_terms ?? [])[0] ? ` ("${String(ctx.brand_terms[0])}")` : ''} and what this page does for the searcher.`,
      ...(askFit ? ['First judge the fit. Set "fits" to false only when our page today (its title, H1 and headings above) is about something other than what this search wants, so that no honest rewrite of it answers the search, and say why in "fitsWhy": one short sentence naming what the page is about and what the search wants. Otherwise set "fits" to true. Add both to the JSON below.'] : []),
      'Answer with JSON only: {"title": string (30-60 chars), "meta": string (120-160 chars), "outline": [H1 then H2s], "questions": [FAQ questions], "schema": [schema.org types], "body": [{"heading": H2, "text": string}], "faq": [{"q": question, "a": answer}]}.',
    ].join('\n'), source.slice(0, SOURCE_MAX_CHARS), BRIEF_INPUT_TOKENS);
    // 0265: EVERY ATTEMPT IS ONE vendor_calls ROW, written the moment the vendor answers or the write runs out of
    // time (CVL-626, seo-brief-model-call.mjs) — a failed first attempt, a reply whose JSON then fails to parse, a
    // timeout. The row is the credit charge; the chain's `spend` sees `ledgerRecorded` below and lands only the legacy figure.
    const record = (facts) => recordVendorCall({ query: q }, {
      workspaceId: ws, vendor: 'openrouter', endpoint: '/chat/completions', feature: b.free_build ? REBUILD_FEATURE : CHAIN_FEATURE, modelRequested: BRIEF_MODEL, costUsd: null,
      ...(b.free_build ? beforeWord : actionOf)(b), ...facts, // CVL-626: the free rebuild's model call is ours, like its search pulls
    });
    const body = await askBriefModel({ fetchImpl, key: env.OPENROUTER_API_KEY, model: BRIEF_MODEL, prompt, record, budgetMs: deps.writeBudgetMs });
    const text = String(body?.choices?.[0]?.message?.content ?? '').replace(/^```(json)?|```$/gm, '').trim();
    const parsed = planJson(text);
    return {
      costUsd: Number(body?.usage?.cost) || 0,
      ledgerRecorded: true,
      suggestions: {
        title: String(parsed.title ?? '').slice(0, 120) || null,
        meta: String(parsed.meta ?? '').slice(0, 320) || null,
        outline: (Array.isArray(parsed.outline) ? parsed.outline : []).map(String).slice(0, 20),
        questions: (Array.isArray(parsed.questions) ? parsed.questions : []).map(String).slice(0, 10),
        schema: (Array.isArray(parsed.schema) ? parsed.schema : []).map(String).slice(0, 6),
        body: (Array.isArray(parsed.body) ? parsed.body : []).slice(0, 20).map((x) => ({ heading: String(x?.heading ?? '').slice(0, 200), text: String(x?.text ?? '').slice(0, 8000) })),
        faq: (Array.isArray(parsed.faq) ? parsed.faq : []).slice(0, 10).map((x) => ({ q: String(x?.q ?? '').slice(0, 300), a: String(x?.a ?? '').slice(0, 1200) })),
      },
      source,
      ownPages,
      fit: askFit && parsed.fits === false ? { why: String(parsed.fitsWhy ?? '').replace(/\s+/g, ' ').trim().slice(0, 300) } : null, // fails open
    };
  }

  /**
   * The chain's step. CVL-482 3.4 (owner Q10, Q13): a new brief only into a free "your turn" place, and automatic
   * briefs stay within half the month's allowance (autoBriefPicks); its own briefs still being made move on. Extra
   * ideas stay free opportunity rows. `n` caps the new briefs of one market (AUTO_BRIEFS).
   */
  async function autoBriefs(ws, n) {
    let ready = 0;
    let read = 0;
    let unread = 0;
    let pending = false;
    const markets = await q(`select location_code from seo_rank_targets where workspace_id = $1 order by is_primary desc, location_code`, [ws]);
    for (const m of markets) {
      const loc = Number(m.location_code);
      // Review 5: picks + queueing (auto = true, deploy gate 0479) in one transaction under the site's lock; null = busy.
      const picks = await queueAutoBriefs({ pool: deps.pool, q }, ws, loc, { env, now: now?.() ?? new Date(), n,
        refusal: (one, k) => allowanceRefusal(one, ws, 'page_plans', k, env, { shown: false }) });
      if (!picks) continue;
      const fresh = new Set(picks.fresh);
      for (const t of [...picks.moving, ...fresh].map((keyword) => ({ keyword }))) {
        // Pricing v2: automatic briefs use the month's SEO content briefs too; past the allowance they wait for the 1st.
        // A brief this run just queued was admitted with its place counted (allowanceRefusal counts it as being made).
        const [had] = await q(`select status, suggestions_status, generated_at, free_build from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, t.keyword]);
        if (!fresh.has(t.keyword) && !countedThisMonth(had) && (await allowanceRefusal(async (s, p) => (await q(s, p))[0] ?? null, ws, 'page_plans', 1, env, { shown: false }))) continue;
        const st = await advance(ws, loc, t.keyword);
        if (st === 'crawling' || st === 'queued') pending = true;
        if (st === 'ready') ready++;
        const [row] = await q(`select top_urls from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, t.keyword]);
        for (const u of Array.isArray(row?.top_urls) ? row.top_urls : []) {
          if (u.crawlStatus === 'ok') read++;
          else if (u.crawlStatus !== 'pending') unread++;
        }
      }
    }
    if (pending) return 'pending';
    // Some pages could not be read and not one could: no brief has evidence, so the step says so.
    if (unread > 0 && read === 0) throw new Error(`All ${unread} top-ranking pages could not be read, so no brief has evidence yet`);
    return unread > 0 ? { ready, unread } : { ready };
  }
  return { advance, autoBriefs };
}
