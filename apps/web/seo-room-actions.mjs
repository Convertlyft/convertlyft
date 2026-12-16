// SEO room rebuild (PRD 2026-10-07) — the room's /seo/action handlers.
// FREE writes (track, pin/dismiss, act on an opportunity, money flag, map a
// page, briefs → drafts, wizard, schedule, drafts) and the two PAID ones that
// only ever reach the provider through the chain's gate (run-flow, make-brief).
// Every write is idempotent; each answers the inverse an Undo needs.
import { cleanKeywords, cleanDomain } from './seo-guards.mjs';
import { takeBriefPlace } from './seo-brief-row.mjs'; // CVL-537
import { trackedRefusal } from './seo-tracked-checks.mjs';
import { CAP_REASON, accountPins, allowanceRefusal } from './seo-allowances.mjs'; import { markIssue, markPage } from './seo-issue-marks.mjs'; import { pageListed } from './seo-audit-issue-types.mjs';
import { hostOf, norm } from './seo-flow-text.mjs'; import { addPlaceholder, reshuffleUsed } from './seo-competitor-state.mjs';
import { FLOW_STEPS, marketOf } from './seo-room-reads.mjs'; import { CRAWL_MAX_PAGES } from './seo-crawl-config.mjs'; import { CRAWL_DEFAULT } from './seo-crawl-defaults.mjs'; // CVL-872
import { createMarketActions, syncKeywordMeta } from './seo-room-markets.mjs';
import { parseMarketKey } from './src/dashboard/seo/room/markets.js';
import { PRESSES_TODAY, retrySuggestions } from './seo-brief-retry.mjs';
import { keepEdited, keepOwn, noTitleRefusal, saveDraft } from './seo-brief-to-draft.mjs'; // #1178, CVL-482 2.2
import { recheckDraft } from './seo-draft-recheck.mjs'; // CVL-482 2.2
import { setBriefEmail } from './notify-requests.mjs';
import { ownPageOf, pageBeforeOfBrief, publishDraft } from './seo-page-done.mjs'; // CVL-446
import { SWAP_NOT_NEEDED, briefPublished } from './seo-brief-live.mjs'; import { MARKS, markOpportunity } from './seo-brief-stages.mjs'; // CVL-482 2.1, 3.4
import { lockedElsewhere, pageTopic, pressedPage } from './seo-brief-page.mjs'; // CVL-482 1.1

/**
 * CVL-446 #7b: the in-process preview flag for track-keywords and set-competitor-state (every check, no write). A
 * Symbol.for key, so a JSON body from the room or REST can never carry it: only the MCP door sets it.
 */
export const DRY_RUN = Symbol.for('convertlyft.seo.dryRun');

export const ROOM_PAID_ACTIONS = Object.freeze(['run-flow', 'make-brief', 'brief-retry']);
export const DISMISS_DAYS = 180;
const SCHEDULES = ['daily', 'weekly', 'monthly', 'off']; // CVL-482 3.6: off stops scheduled crawls (seo-flow-cron reads only the three)
const URL_RE = /^https?:\/\/[^\s]{1,2000}$/i;

const rowsOf = (r) => (Array.isArray(r) ? r : r?.rows ?? []);
/** Touch-ups #9: a partial brief's paid "Try again" waits this long after the last attempt (server-side). */
export const BRIEF_RETRY_COOLDOWN_MIN = 10;

/** Touch-ups #11: a checklist item as the plain sentence a draft's "Why" shows. Numbers are the brief's own counts. */
export function whyLine(c, hasPage) {
  const yours = hasPage ? "yours doesn't" : 'you have no page for this yet';
  const n = `${c.agree} of ${c.of} top pages`;
  if (c.kind === 'question') return `${n} answer "${c.item}"; ${yours}.`;
  if (c.kind === 'schema') return `${n} use ${c.item} markup; ${yours}.`;
  if (c.kind === 'topic') return `${n} cover "${c.item}"; ${yours}.`;
  if (c.kind === 'title') return `${n} use "${c.item}" in their title; ${yours}.`;
  if (c.kind === 'h1') return `${n} use "${c.item}" in their main heading; ${yours}.`;
  if (c.kind === 'length') return `${n} run ${c.item}; ${hasPage ? `yours is ${c.yours} words` : 'you have no page for this yet'}.`;
  return `${c.item} (${n})`;
}
const bad = (reason) => ({ _status: 400, error: 'bad_request', reason });

/** @param ctx { pool, bust, chain, spider? } (spider: CVL-482 1.1's page-title read, stubbed in tests) */
export function createRoomActions(ctx) {
  const { pool, bust, chain } = ctx;
  const env = ctx.env ?? process.env; // S3d: the fix writer's model key
  const q = async (sql, params) => rowsOf(await pool.query(sql, params));
  const one = async (sql, params) => (await q(sql, params))[0] ?? null;
  const market = (ws, body) => marketOf(pool, ws, body.market);
  const done = (ws, out) => { bust?.(ws); return out; };
  const COOLDOWN = { _status: 429, error: 'cooldown', reason: `This brief was tried less than ${BRIEF_RETRY_COOLDOWN_MIN} minutes ago. Try again after that.` };

  /**
   * Touch-ups #9 fix round 1: a forced (paid) re-run claims the brief in ONE
   * conditional update, so two quick presses cannot both pass the cooldown.
   * The claim stamps generated_at; the run stamps it again when it finishes.
   */
  /** `run`: the query function to claim with (make-brief's allowance transaction, CVL-537); the pool by default. */
  async function claimRerun(ws, loc, keyword, run = q) {
    const [won] = await run(`update seo_briefs set generated_at = now()
                            where workspace_id = $1 and location_code = $2 and keyword = $3 and status not in ('queued', 'crawling')
                              and (generated_at is null or generated_at <= now() - interval '${BRIEF_RETRY_COOLDOWN_MIN} minutes')
                            returning id`, [ws, loc, keyword]);
    if (won) return { claimed: true, id: won.id };
    const [b] = await run(`select id, status from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
    if (!b) return { none: true };
    if (b.status === 'queued' || b.status === 'crawling') return { running: true, id: b.id, status: b.status };
    return { cooldown: true };
  }

  /**
   * Final review I3: advance() saves the brief as queued BEFORE its spend gate refuses. A refused
   * press must not leave that row for the sweep to buy later with nobody pressing, so the brief goes
   * back to exactly what it was (or away, if this press created it). The reply uses the block's own
   * words: suspended and the platform pause each say why.
   */
  const snapshot = (ws, loc, keyword) => // Deploy gate: locked_page (here and in undoRefused) is migration 0467
    one(`select status, suggestions_status, reason, generated_at, updated_at, page_url, locked_page, free_build from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
  async function undoRefused(ws, loc, keyword, before, error) {
    // advance() already gave its lease back on the refusal; a row someone has claimed since is theirs.
    if (before) {
      await q(`update seo_briefs set status = $4, reason = $5, generated_at = $6, updated_at = $7, page_url = $8, locked_page = $9, free_build = $10
                where workspace_id = $1 and location_code = $2 and keyword = $3 and advance_claimed_at is null`,
        [ws, loc, keyword, before.status, before.reason, before.generated_at, before.updated_at, before.page_url, before.locked_page, before.free_build === true]); // CVL-626: a refused press leaves a free build free
    } else {
      await q(`delete from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3
                and status = 'queued' and advance_claimed_at is null and cardinality(notify_requested_by) = 0`, [ws, loc, keyword]);
    }
    return { _status: 429, error: 'cap_reached', reason: error.ownerReason ?? CAP_REASON };
  }

  // Touch-ups #8: the full market key (country + language + device) when the caller names one.
  async function rankTarget(ws, loc, key = null) {
    return one(`select target_domain, depth, location_code, language_code, device, keywords from seo_rank_targets
                 where workspace_id = $1 and location_code = $2 and ($3::text is null or language_code = $3) and ($4::text is null or device = $4)
                 order by is_primary desc limit 1`, [ws, loc, key?.languageCode ?? null, key?.device ?? null]);
  }

  /**
   * The tracked list of one existing market, with the plan's keyword cap checked
   * before the write — the same cap set-rank-targets applies. Checks then follow
   * the market's own schedule; nothing is bought here.
   */
  // CVL-446 #7b: dryRun runs every check and writes nothing; it answers what would be added and the first refusal.
  async function setTracked(ws, loc, next, key = null, source = 'you', dryRun = false) {
    const t = await rankTarget(ws, loc, key);
    if (!t) return bad('Set a market for rank tracking first (SEO setup, step 1).');
    // CVL-446 #7b: the cap, the allowance and the monthly start cap (seo-tracked-checks.mjs); dryRun writes nothing.
    const { refused, added } = await trackedRefusal({ q, one, env }, ws, t, next, dryRun);
    if (refused || dryRun) return refused;
    await q(`update seo_rank_targets set keywords = $5, updated_at = now()
              where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4`,
      [ws, t.location_code, t.language_code, t.device, next]);
    // 0274: where each newly tracked keyword came from, and when.
    await syncKeywordMeta(q, ws, t, { keep: next, added, source });
    // Live walk 2026-10-20: a search tracked between two Keywords steps had no row there, so Keywords said
    // "Tracked 27" while Rankings checked 36. It gets its row now, as the Keywords step adds one ('added').
    await q(`insert into seo_keyword_page_map (workspace_id, location_code, keyword, sources)
             select $1, $2, k, '{added}' from unnest($3::text[]) k
             on conflict (workspace_id, location_code, keyword) do nothing`, [ws, loc, next]);
    await q(`update seo_keyword_page_map set tracked = (keyword = any($3::text[])) where workspace_id = $1 and location_code = $2`, [ws, loc, next]);
    return null;
  }

  const A = {
    async 'run-flow'(ws, body) {
      const fromStep = body.fromStep == null ? null : String(body.fromStep);
      if (fromStep && !FLOW_STEPS.includes(fromStep)) return bad('fromStep is one of the chain steps');
      const out = await chain.enqueue(ws, { crawlId: body.crawlId ?? null, requestedBy: 'user', fromStep });
      if (out.error === 'no_crawl') return { _status: 409, error: 'no_crawl', reason: 'Run a crawl first: the chain starts from it.' };
      if (out.skipped) return { _status: 409, error: 'list_crawl', reason: 'A list crawl reads only its listed pages, so the chain runs from the next full crawl.' };
      if (out.conflict) return { _status: 409, error: 'run_active', runId: out.runId };
      // A short first push in the request; the cron carries on from here.
      await chain.tick({ ws, budgetMs: 8_000 }).catch(() => null);
      return done(ws, { runId: out.runId });
    },

    async 'make-brief'(ws, body) {
      // CVL-482 1.1 (owner Q2): "Refresh this page" names its page (pageUrl); the brief is locked to it, and with no
      // search it takes the page's own title as its topic (seo-brief-page.mjs).
      const pressed = body.pageUrl ? await pressedPage(pool, ws, body.pageUrl) : null;
      if (pressed?.refused) return pressed.refused;
      const page = pressed?.page ?? null;
      const keyword = norm(body.keyword) || (page ? await pageTopic(pool, ws, page, { env, ...(ctx.spider ? { spider: ctx.spider } : {}) }) ?? '' : '');
      if (!keyword) return page ? { _status: 409, error: 'no_title', reason: 'The last crawl has no title for this page, so there is no search to plan it for. Run a crawl, then press again.' } : bad('keyword is required');
      const loc = await market(ws, body); // Deploy gate: seo_briefs.locked_page (read just below) is migration 0467
      const elsewhere = page ? lockedElsewhere(await one(`select page_url, locked_page from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]), page, keyword) : null;
      if (elsewhere) return elsewhere;
      const fresh = await one(`select id, status, suggestions_status, page_url, locked_page, free_build, ${PRESSES_TODAY} from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3
                                 and status in ('ready', 'not-enough-evidence', 'crawling') and updated_at > now() - interval '7 days'`, [ws, loc, keyword]);
      const samePage = !page || (fresh?.locked_page && fresh.page_url === page); // a brief for this search on another page is re-made for this one
      if (fresh && samePage && body.force !== true && body.retrySuggestions === true && fresh.suggestions_status === 'failed') {
        return retrySuggestions({ q, one, chain, done, pool, env }, ws, loc, keyword, fresh);
      }
      if (fresh && samePage && body.force !== true) return { briefId: fresh.id, status: fresh.status, keyword, existing: true }; // CVL-532: kept, uses none
      // Taken before the claim stamps generated_at, so a refused press restores the real time.
      const before = await snapshot(ws, loc, keyword);
      // Pricing v2: a new SEO content brief uses one of the month's; rebuilding one already counted does not.
      // CVL-537: the gate, the rerun claim (touch-ups #9: force cannot skip its cooldown) and the brief's place, as one.
      const claim = await takeBriefPlace({ pool, q }, ws, loc, keyword, page, { force: body.force === true, env, claimRerun });
      if (claim?.over) return claim.over;
      if (claim?.cooldown) return COOLDOWN;
      if (claim?.running) return { briefId: claim.id, status: claim.status };
      let status;
      try {
        // S1d: a rebuild reuses evidence under 30 days old; fresh (with force) buys and reads everything again.
        status = await chain.briefs.advance(ws, loc, keyword, { force: body.force === true, fresh: body.force === true && body.fresh === true, ...(page ? { page } : {}) });
      } catch (error) {
        if (error?.cap) return undoRefused(ws, loc, keyword, before, error);
        throw error;
      }
      const b = await one(`select id, page_url, locked_page from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
      return status === 'locked' ? lockedElsewhere(b, page, keyword) : done(ws, { briefId: b?.id ?? null, status, keyword }); // 'locked': CVL-482 1.1 race → 409
    },

    async 'track-keywords'(ws, body) {
      const keywords = cleanKeywords(body.keywords);
      const loc = await market(ws, body);
      const key = parseMarketKey(body.market);
      const t = await rankTarget(ws, loc, key);
      const fresh = keywords.filter((k) => !(t?.keywords ?? []).includes(k));
      const out = new Set(cleanKeywords(body.swapOut ?? []).map((k) => k.toLowerCase())); // CVL-482 2.1 (owner Q12): the one the owner tapped to swap out
      const next = [...new Set([...(t?.keywords ?? []).filter((k) => !out.has(String(k).toLowerCase())), ...keywords])];
      if (out.size && (await setTracked(ws, loc, [...new Set([...(t?.keywords ?? []), ...keywords])], key, body.source, true))?.refused === null) return SWAP_NOT_NEEDED; // review 11: a swap only at the limit
      const refused = await setTracked(ws, loc, next, key, body.source, body[DRY_RUN] === true);
      if (refused) return refused;
      await q(`update seo_opportunities set acted = 'track', acted_at = now(), dropped_at = null where workspace_id = $1 and location_code = $2 and keyword = any($3::text[]) and action = 'track'`, [ws, loc, keywords]);
      // Owner 2026-10-19: the newly tracked searches get their first check at once. The client presses the free
      // Check now (run-rank-now) with exactly this; a refused check leaves each row saying when its first check runs.
      const check = t && fresh.length
        ? { location_code: t.location_code, language_code: t.language_code, device: t.device, keywords: fresh }
        : null;
      return done(ws, { ok: true, tracked: keywords.length, ...(check ? { check } : {}) });
    },

    async 'untrack-keywords'(ws, body) {
      const keywords = new Set(cleanKeywords(body.keywords));
      const loc = await market(ws, body);
      const key = parseMarketKey(body.market);
      const t = await rankTarget(ws, loc, key);
      if (!t) return { ok: true, tracked: 0 };
      const refused = await setTracked(ws, loc, (t.keywords ?? []).filter((k) => !keywords.has(k)), key);
      if (refused) return refused;
      await q(`update seo_opportunities set acted = null, acted_at = null where workspace_id = $1 and location_code = $2 and keyword = any($3::text[]) and acted = 'track'`, [ws, loc, [...keywords]]);
      return done(ws, { ok: true, tracked: 0 });
    },

    async 'add-keywords'(ws, body) {
      const keywords = cleanKeywords(body.keywords);
      const pageUrl = body.pageUrl ? String(body.pageUrl) : null;
      if (pageUrl && !URL_RE.test(pageUrl)) return bad('pageUrl must be a full address');
      const loc = await market(ws, body);
      await q(
        `insert into seo_keyword_page_map (workspace_id, location_code, keyword, page_url, page_override, sources)
         select $1, $2, k, $4, $4, '{added}' from unnest($3::text[]) k
         on conflict (workspace_id, location_code, keyword) do update set
           sources = case when 'added' = any(seo_keyword_page_map.sources) then seo_keyword_page_map.sources else seo_keyword_page_map.sources || '{added}' end,
           page_override = coalesce(excluded.page_override, seo_keyword_page_map.page_override), updated_at = now()`,
        [ws, loc, keywords, pageUrl]);
      return done(ws, { ok: true, added: keywords.length });
    },

    async 'set-keyword-money'(ws, body) {
      const keyword = norm(body.keyword);
      if (!keyword || typeof body.money !== 'boolean') return bad('keyword and money (true/false) are required');
      const loc = await market(ws, body);
      const prev = await one(`select money from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
      await q(`update seo_keyword_page_map set money_override = $4, money = $4, updated_at = now() where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword, body.money]);
      return done(ws, { ok: true, previous: prev?.money ?? null });
    },

    async 'map-keyword-page'(ws, body) {
      const keyword = norm(body.keyword);
      const pageUrl = body.pageUrl == null ? null : String(body.pageUrl);
      if (!keyword || (pageUrl && !URL_RE.test(pageUrl))) return bad('keyword and a full page address are required');
      const loc = await market(ws, body);
      const prev = await one(`select coalesce(page_override, page_url) as p from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
      await q(
        `insert into seo_keyword_page_map (workspace_id, location_code, keyword, page_url, page_override, sources) values ($1, $2, $3, $4, $4, '{added}')
         on conflict (workspace_id, location_code, keyword) do update set page_override = $4, updated_at = now()`, [ws, loc, keyword, pageUrl]);
      await q(`update seo_opportunities set page_url = $4, dropped_at = null, action = case when action = 'track' then action when $4::text is null then 'create' else 'improve' end
                where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword, pageUrl]);
      return done(ws, { ok: true, previous: prev?.p ?? null });
    },

    async 'set-competitor-state'(ws, body) {
      const domain = cleanDomain(body.domain);
      const state = body.state === 'hidden' ? 'dismissed' : String(body.state ?? ''); // CVL-388 S25 (R-S25-B03): hidden is dismissed's plain name
      if (!['pinned', 'dismissed', 'none'].includes(state)) return bad('state is pinned, hidden (dismissed) or none');
      const loc = await market(ws, body);
      const score = await one(`select lane, shared_money, used from seo_competitor_scores where workspace_id = $1 and location_code = $2 and domain = $3 order by lane = 'business' desc limit 1`, [ws, loc, domain]);
      if (state === 'pinned' && score?.lane === 'authority') return bad('An authority site is not a business, so it cannot be pinned as a competitor.');
      const adding = state === 'pinned' && !score?.used ? 1 : 0;
      let over = adding ? await allowanceRefusal(one, ws, 'competitors', 1, env, { shown: body[DRY_RUN] !== true }) : null;
      if (over?.allowance && (await accountPins(one, ws)) + 1 <= over.allowance.limit) over = null; // CVL-482 1.4: pins first; an auto pick makes way
      const prev = await one(`select state from seo_competitors where workspace_id = $1 and domain = $2`, [ws, domain]);
      // CVL-446 #7b: dryRun runs the checks and writes nothing.
      if (body[DRY_RUN] === true) return { dryRun: true, kind: 'competitors', adding, refused: over ?? null, previous: prev?.state ?? 'none' };
      if (over) return over;
      await q(
        `insert into seo_competitors (workspace_id, domain, state, state_at, dismiss_until, dismiss_baseline_shared_count)
         values ($1, $2, $3, now(), case when $3 = 'dismissed' then now() + interval '${DISMISS_DAYS} days' end, case when $3 = 'dismissed' then $4::int end)
         on conflict (workspace_id, domain) do update set state = excluded.state, state_at = now(),
           dismiss_until = excluded.dismiss_until, dismiss_baseline_shared_count = excluded.dismiss_baseline_shared_count`,
        [ws, domain, state === 'none' ? null : state, score?.shared_money ?? 0]);
      // The screen moves now; the next chain run re-scores and refills the automatic picks.
      await q(`update seo_competitor_scores set state = $4, used = case when $4 = 'pinned' then true when $4 = 'dismissed' then false else used end
                where workspace_id = $1 and location_code = $2 and domain = $3 and lane = 'business'`, [ws, loc, domain, state]);
      if (state === 'pinned' && !score) await addPlaceholder(q, ws, loc, domain); // CVL-482 1.5: shown at once, not seen yet
      await reshuffleUsed(q, one, ws, loc, env);
      const until = await one(`select dismiss_until from seo_competitors where workspace_id = $1 and domain = $2`, [ws, domain]);
      return done(ws, { ok: true, previous: prev?.state ?? 'none', dismissUntil: until?.dismiss_until ?? null });
    },

    async 'opportunity-act'(ws, body) {
      const keyword = norm(body.keyword);
      const action = String(body.mark ?? body.action ?? ''); // CVL-482 3.4: the room posts `mark` (its `action` is the action's name)
      if (!keyword || !['track', 'improve', 'create', ...MARKS].includes(action)) return bad('keyword and action (track, improve, create, not-for-us, later or show-again) are required');
      const loc = await market(ws, body); if (MARKS.includes(action)) return done(ws, await markOpportunity(q, ws, loc, keyword, action, body)); // CVL-482 3.4
      if (action === 'track') {
        const out = await A['track-keywords'](ws, { keywords: [keyword], market: body.market ?? loc, source: 'suggested' });
        if (out._status) return out;
        await q(`update seo_opportunities set acted = 'track', acted_at = now(), dropped_at = null where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
        return done(ws, { ok: true, trackedId: keyword });
      }
      const brief = await one(`select id from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3 and suggestions_status = 'ready'`, [ws, loc, keyword]);
      let draftId = null;
      if (brief) draftId = (await A['apply-brief'](ws, { briefId: brief.id })).draftId ?? null;
      await q(`update seo_opportunities set acted = $4, acted_at = now(), dropped_at = null where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword, action]);
      return done(ws, { ok: true, draftId });
    },

    async 'add-opportunity'(ws, body) {
      const keyword = norm(body.keyword);
      if (!keyword) return bad('keyword is required');
      const loc = await market(ws, body);
      const k = await one(`select coalesce(page_override, page_url) as p, volume, difficulty, intent from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, loc, keyword]);
      await q(
        `insert into seo_opportunities (workspace_id, location_code, keyword, page_url, action, kind, volume, difficulty, intent, reason, added_by_user)
         values ($1, $2, $3, $4, case when $4::text is null then 'create' else 'improve' end, 'added', $5, $6, $7, 'added by you', true)
         on conflict (workspace_id, location_code, keyword) do update set added_by_user = true, dropped_at = null, updated_at = now()`,
        [ws, loc, keyword, k?.p ?? null, k?.volume ?? null, k?.difficulty ?? null, k?.intent ?? null]);
      return done(ws, { ok: true, opportunityId: keyword });
    },

    async 'remove-opportunity'(ws, body) {
      const keyword = norm(body.keyword), loc = await market(ws, body); // CVL-482 3.6 (#10): Undo takes out only what the add made; the chain's own row just loses the mark.
      await q(`delete from seo_opportunities where workspace_id = $1 and location_code = $2 and keyword = $3 and added_by_user and kind = 'added'`, [ws, loc, keyword]);
      await q(`update seo_opportunities set added_by_user = false, updated_at = now() where workspace_id = $1 and location_code = $2 and keyword = $3 and added_by_user`, [ws, loc, keyword]);
      return done(ws, { ok: true });
    },

    // S3b (2026-10-15): one keyword or several at once ("Add all"), on the brief named by its id
    // (the room) or by its own search (MCP / API: cvl_seo_brief_keywords).
    async 'brief-keyword'(ws, body) {
      const list = Array.isArray(body.keywords) ? body.keywords : [body.keyword];
      const keywords = [...new Set(list.slice(0, 200).map(norm).filter(Boolean))];
      const decision = String(body.decision ?? '');
      if (keywords.length === 0 || !['add', 'skip', 'none'].includes(decision)) return bad('keyword(s) and decision (add, skip or none) are required');
      const search = norm(body.search ?? '');
      const b = body.briefId
        ? await one(`select id, decisions from seo_briefs where workspace_id = $1 and id::text = $2`, [ws, String(body.briefId)])
        : search ? await one(`select id, decisions from seo_briefs where workspace_id = $1 and location_code = $2 and keyword = $3`, [ws, await market(ws, body), search]) : null;
      if (!b) return { _status: 404, error: 'not_found', reason: 'No brief for that search yet.' };
      const decisions = { ...(b.decisions ?? {}) };
      for (const k of keywords) if (decision === 'none') delete decisions[k]; else decisions[k] = decision;
      await q(`update seo_briefs set decisions = $3, opened_at = coalesce(opened_at, now()) where workspace_id = $1 and id = $2`, [ws, b.id, JSON.stringify(decisions)]);
      return done(ws, { ok: true, decided: keywords.length });
    },

    async 'open-brief'(ws, body) {
      await q(`update seo_briefs set opened_at = case when $3 then now() else coalesce(opened_at, now()) end where workspace_id = $1 and id::text = $2`, [ws, String(body.briefId ?? ''), body.again === true]); // CVL-482 3.4: again = out of Older
      return { ok: true };
    },

    async 'apply-brief'(ws, body) {
      const b = await one(`select id, keyword, page_url, checklist, suggestions, decisions, relevance, own_facts from seo_briefs where workspace_id = $1 and id::text = $2`, [ws, String(body.briefId ?? '')]);
      if (!b) return { _status: 404, error: 'not_found' };
      // Touch-ups #9: an off-target create page never becomes a draft.
      if (b.relevance?.offTarget) return { _status: 409, error: 'off_target', reason: b.relevance.message ?? 'A page like yours is unlikely to rank for this search.' };
      const s = b.suggestions ?? {};
      const noTitle = noTitleRefusal(s); // owner 2026-10-20: never a draft without a page title or with a "[Fill in…]" H1
      if (noTitle) return noTitle;
      const outline = [...(s.outline ?? []), ...(s.questions ?? []).map((x) => `FAQ: ${x}`)];
      const added = Object.entries(b.decisions ?? {}).filter(([, d]) => d === 'add').map(([k]) => `Use: ${k}`);
      const why = (b.checklist ?? []).map((c) => whyLine(c, Boolean(b.page_url)));
      const [d] = await q(
        `insert into seo_drafts (workspace_id, page_url, title, meta, h1, outline, source_kind, source_ref, why)
         values ($1, $2, $3, $4, $5, $6, 'brief', $7, $8)
         on conflict (workspace_id, source_kind, source_ref) do update set ${keepOwn('title')}, ${keepEdited('meta')}, ${keepOwn('h1')},
           ${keepEdited('outline')}, why = excluded.why, updated_at = now()
         returning id, owner_edited`, // CVL-482 2.2: never over the owner's own words (deploy gate: owner_edited is 0473)
        // S26: the title the owner picked, only ever one the brief wrote.
        [ws, b.page_url, [s.title, ...(s.titleOptions ?? [])].includes(body.title) ? body.title : s.title ?? '', s.meta ?? '', (s.outline ?? [])[0] ?? '', JSON.stringify([...outline, ...added]), b.keyword, JSON.stringify(why)]);
      // Touch-ups #11: the gated body and answered FAQ travel with the draft.
      // CVL-446: and what the page read when the draft was made (the crawl publishes it only once that changed).
      await q(`update seo_drafts set body = case when 'body' = any(owner_edited) then body else $3 end, faq = case when 'faq' = any(owner_edited) then faq else $4 end,
                 page_before = coalesce(page_before, $5::jsonb) where workspace_id = $1 and id = $2`, [ws, d.id, JSON.stringify(s.body ?? []), JSON.stringify(s.faq ?? []), JSON.stringify(pageBeforeOfBrief(b))]);
      return done(ws, { draftId: d.id, kept: d.owner_edited ?? [] });
    },

    // S3d (2026-10-15): "Write the fix" — a real draft, only for the issues words can fix
    // (seo-fix-draft.mjs). The old blank-row version is gone; 'draft-from-issue' stays as its name.
    async 'draft-from-issue'(ws, body) {
      const issueId = String(body.issueId ?? body.issue ?? '').slice(0, 128);
      const pageUrl = String(body.pageUrl ?? body.page_url ?? '');
      if (!issueId || !URL_RE.test(pageUrl)) return bad('issueId and a full pageUrl are required');
      const over = await allowanceRefusal(one, ws, 'fix_drafts', 1, env);
      if (over) return over;
      const { writeFix } = await import('./seo-fix-draft.mjs');
      const out = await writeFix({ q, pool, env }, { ws, issueId, pageUrl, issueTitle: String(body.title ?? issueId).slice(0, 200) });
      return out.ok ? done(ws, out) : out;
    },

    // S3d: "This is on purpose" — the issue stops counting for this site; `on: false` is Undo. CVL-398 (0459): `page`, that page only.
    async 'issue-on-purpose'(ws, body) {
      const issueId = String(body.issueId ?? body.issue ?? '').trim().slice(0, 128);
      if (!issueId) return bad('issueId is required'); if (body.page != null) return markPage(q, ws, issueId, body.page, body.on === false || body.on_purpose === false, (u) => pageListed(pool, env, ws, issueId, u, body.run)).then((out) => (out.ok ? done(ws, out) : out));
      // CVL-461 S25b (0552): `wrong` is This is wrong, the same mark plus the crawl stamps (seo-issue-marks.mjs).
      return done(ws, await markIssue(q, ws, issueId, body.on === false || body.on_purpose === false, body.wrong === true, body.run));
    },

    // CVL-482 2.2: every field sent (body and FAQ too); what changed joins owner_edited in the UPDATE. The claim check is its own call.
    async 'draft-save'(ws, body) { const out = await saveDraft(q, ws, body); return out.ok ? done(ws, out) : out; },
    async 'draft-recheck'(ws, body) { const out = await recheckDraft(q, ws, body, { env, spider: ctx.spider }); return out.ok ? done(ws, out) : out; },

    async 'draft-status'(ws, body) {
      const status = String(body.status ?? '');
      if (!['draft', 'ready', 'published'].includes(status)) return bad('status is draft, ready or published');
      const r = await q(`update seo_drafts set status = $3, updated_at = now() where workspace_id = $1 and id::text = $2 returning id`, [ws, String(body.draftId ?? ''), status]);
      return r[0] ? done(ws, { ok: true }) : { _status: 404, error: 'not_found' };
    },

    // CVL-482 2.1: "I've published" on a brief — #1461's publishDraft on its draft (seo-brief-live.mjs), one publish path.
    'brief-published': async (ws, body) => done(ws, await briefPublished(q, ws, body, { market: await market(ws, body), applyBrief: (briefId) => A['apply-brief'](ws, { briefId }) })),
    /** Touch-ups #11: "Mark published" asks where the page went live. */
    async 'draft-published'(ws, body) {
      // CVL-446: the one own-domain rule both doors use (seo-page-done.mjs ownPageOf: own host, www folded, no subdomain).
      const own = ownPageOf((await one(`select site_url from workspaces where id = $1`, [ws]))?.site_url ?? '', body.url);
      if (own.error === 'bad_url') return bad('Paste the full address of the published page, starting with https://');
      if (own.error) return bad(`Paste an address on your own site${own.site ? ` (${own.site})` : ''}.`);
      const r = await publishDraft(q, ws, { draftId: body.draftId, url: own.url, via: 'manual' }); // CVL-446 B3/B4: closes an improve to-do
      return r ? done(ws, { ok: true }) : { _status: 404, error: 'not_found' };
    },

    /** Touch-ups #9: "Try again" on a brief that read too few pages. Paid (make-brief's path), with a server-side cooldown. */
    async 'brief-retry'(ws, body) {
      const keyword = norm(body.keyword);
      if (!keyword) return bad('keyword is required');
      const loc = await market(ws, body);
      const before = await snapshot(ws, loc, keyword); if (!before) return { _status: 404, error: 'not_found' };
      // #1805: a paid re-make of an uncounted brief uses one of the month's; CVL-537: gate, claim and restart in one lock.
      const claim = await takeBriefPlace({ pool, q }, ws, loc, keyword, null, { force: true, env, claimRerun, existing: true });
      if (claim?.over) return claim.over;
      if (claim?.none) return { _status: 404, error: 'not_found' };
      if (claim?.running) return { briefId: claim.id, status: claim.status };
      if (claim?.cooldown) return COOLDOWN;
      let status;
      try {
        status = await chain.briefs.advance(ws, loc, keyword, { force: true });
      } catch (error) {
        if (error?.cap) return undoRefused(ws, loc, keyword, before, error);
        throw error;
      }
      return done(ws, { briefId: claim.id, status });
    },

    /** "Email me when it's done" (0414): free; the verified viewer only. */
    async 'brief-notify-email'(ws, body, who) {
      return done(ws, await setBriefEmail(pool, ws, body, who?.userId ?? null));
    },

    async 'draft-delete'(ws, body) {
      await q(`delete from seo_drafts where workspace_id = $1 and id::text = $2`, [ws, String(body.draftId ?? '')]);
      return done(ws, { ok: true });
    },

    async 'set-crawl-schedule'(ws, body) {
      const schedule = String(body.schedule ?? '');
      const maxPages = Number(body.maxPages ?? CRAWL_DEFAULT.maxPages);
      const sources = Array.isArray(body.sources) ? body.sources.map(String).filter((s) => ['sitemap', 'links', 'search-console'].includes(s)) : ['sitemap', 'links'];
      if (!SCHEDULES.includes(schedule)) return bad('schedule is daily, weekly, monthly or off');
      if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > CRAWL_MAX_PAGES) return bad(`maxPages is 1 to ${CRAWL_MAX_PAGES}`);
      await q(
        `insert into seo_site_context (workspace_id, crawl_schedule, crawl_max_pages, crawl_sources) values ($1, $2, $3, $4)
         on conflict (workspace_id) do update set crawl_schedule = $2, crawl_max_pages = $3, crawl_sources = $4, updated_at = now()`,
        [ws, schedule, maxPages, sources]);
      return done(ws, { ok: true });
    },

    // S4 (2026-10-15): step 1's answers, saved the moment they are picked — leaving the wizard loses nothing.
    async 'wizard-answers'(ws, body) {
      const p = body.payload ?? {};
      const brand = Array.isArray(p.brandTerms) ? [...new Set(p.brandTerms.map((b) => String(b).trim()).filter((b) => b && b.length <= 60))].slice(0, 20) : null;
      const device = ['mobile', 'desktop'].includes(p.device) ? p.device : null;
      await q(
        `insert into seo_site_context (workspace_id, brand_terms, city, device) values ($1, coalesce($2, '{}'::text[]), $3, $4)
         on conflict (workspace_id) do update set brand_terms = coalesce($2, seo_site_context.brand_terms),
           city = coalesce($3, seo_site_context.city), device = coalesce($4, seo_site_context.device), updated_at = now()`,
        [ws, brand, typeof p.city === 'string' ? p.city.slice(0, 80) : null, device]);
      return done(ws, { ok: true });
    },
    async 'wizard-step'(ws, body) {
      const step = Number(body.step);
      const p = body.payload ?? {};
      if (!Number.isInteger(step) || step < 1 || step > 6) return bad('step is 1 to 5, or 6 to finish');
      if (step === 1) {
        const brand = Array.isArray(p.brandTerms) ? [...new Set(p.brandTerms.map((b) => String(b).trim()).filter((b) => b && b.length <= 60))].slice(0, 20) : [];
        const device = ['mobile', 'desktop'].includes(p.device) ? p.device : null;
        await q(
          `insert into seo_site_context (workspace_id, brand_terms, city, device) values ($1, $2, $3, $4)
           on conflict (workspace_id) do update set brand_terms = $2, city = $3, device = coalesce($4, seo_site_context.device), updated_at = now()`,
          [ws, brand, p.city ? String(p.city).slice(0, 80) : null, device]);
      }
      await q(
        `insert into seo_site_context (workspace_id, wizard_step, wizard_done_at) values ($1, $2, case when $2 >= 6 then now() end)
         on conflict (workspace_id) do update set wizard_step = greatest(seo_site_context.wizard_step, $2),
           wizard_done_at = coalesce(seo_site_context.wizard_done_at, case when $2 >= 6 then now() end), updated_at = now()`,
        [ws, step]);
      return done(ws, { next: Math.min(step + 1, 6) });
    },
    // Touch-ups #8: add a market beside the others (Settings, cvl_seo_add_market).
    ...createMarketActions(ctx),
  };
  return A;
}
