// The /seo/action map: the three FREE setup writes, plus the paid pulls from
// seo-actions-paid.mjs.
//
// Split out of seo-server.mjs; the handler bodies are unchanged. The free/paid
// line is the one that matters here — everything in this file writes our own
// database and makes no vendor request at all, so none of it passes through the
// budget gate. Anything that can charge the account lives in the other file and
// cannot be reached without `paidPrelude` — except our own crawler's crawls
// (seo-actions-audit.mjs, seo-competitor-audit.mjs): no vendor, pages charged when
// the run ends, and on seo-server.mjs's PAID_ACTIONS (the "Use AI & paid scans" right).
import { startCompetitorAudit } from './seo-competitor-audit.mjs';
import { startSeoReport } from './seo-reports.mjs';
import { startFirstRuns } from './seo-first-run.mjs';
import { createAuditActions } from './seo-actions-audit.mjs';
import { recheckIssue } from './seo-recheck.mjs';
import { createCustomRuleActions } from './seo-actions-custom.mjs';
import { createSiteAccessActions } from './seo-actions-site-access.mjs';
import { createDiscoverActions } from './seo-actions-discover.mjs';
import { createDomainActions } from './seo-domain.mjs';
import { createPaidActions } from './seo-actions-paid.mjs';
import { createRankActions } from './seo-actions-rank.mjs';
import { createAuthorityActions } from './seo-actions-authority.mjs';
import { createKeywordActions } from './seo-actions-keywords.mjs';
import { createSerpActions } from './seo-actions-serp.mjs';
import { createResearchActions } from './seo-actions-research.mjs';
import { dataForSeoPriceMap, serpTaskPostUsdPerPage } from './seo-client.mjs';
import { CHECKS_PER_MONTH_BY_SCHEDULE, RANK_CHECKS_PER_MONTH, quoteRankMarkets } from './rank-market-quote.mjs';
import { capRefusal, seoCaps } from './seo-caps.mjs';
import { pricingV2On, KEYWORD_SERP_DEPTH, allowanceRefusal, notStartedThisMonth, swapRefusal } from './seo-allowances.mjs';
import { syncKeywordMeta } from './seo-room-markets.mjs';
import {
  cleanDepth,
  cleanDevice,
  cleanDomain,
  cleanKeywords,
  cleanLocale,
} from './seo-guards.mjs';

/**
 * The action map, bound to one server's pool, provider context and gates.
 *
 * `ctx` is everything the handlers used to close over inside createSeoServer:
 *   pool          our database
 *   dfsCtx        the DataForSEO transport context ({ env, baseUrl })
 *   configured    whether provider credentials exist at all
 *   bust          drop this workspace's cached read blobs after a write
 *   meter         write a metered spend row from the provider's own envelope
 *   meterRefusal  meter a charged refusal
 *   paidPrelude   the not-configured + budget gate, run BEFORE any paid call
 *   primaryRankMarket  ONE of this workspace's market rows, chosen by a stable
 *                      order (location, language, device), or null. Handlers
 *                      that need a domain or a locale take this one; nothing
 *                      in the paid map fans out across markets.
 */
export { AUTHORITY_PAID_ACTIONS } from './seo-actions-authority.mjs';
export { RESEARCH_PAID_ACTIONS } from './seo-actions-research.mjs';

export function createSeoActions(ctx) {
  const { pool, configured, dfsCtx, bust } = ctx;
  const audit = createAuditActions(ctx);

  /**
   * WHAT THE WHOLE SITE COSTS TO TRACK, PER MARKET AND IN TOTAL — read back off
   * the database after the write rather than composed from the request.
   *
   * The owner asked to see what other countries cost. A quote built from the
   * request body would price only the market they just touched, which is the
   * one number that cannot answer "what does adding this cost me on top".
   * Reading every market back means the total is the sum of lines the owner can
   * see, and the marginal cost of any market is that market's own line —
   * `quoteRankMarkets` does no arithmetic of its own beyond adding
   * `quoteSerpBatch` up, market by market.
   *
   * The rate is the vendor's LIVE per-page price when the free price-map call
   * answers, and the pinned figure otherwise. `basis` says which, every time.
   */
  // Each market at ITS OWN schedule (scale review: weekly → daily is ~7x and
  // was quoted at weekly). `change` prices one market at a schedule not yet
  // saved, for the preview the Configure form shows before Save.
  async function marketsQuote(ws, change = null) {
    const { rows } = await pool.query(
      `select location_code, language_code, device, depth,
              cardinality(keywords) as keywords,
              coalesce(to_jsonb(t) ->> 'schedule', 'weekly') as schedule
         from seo_rank_targets t where workspace_id = $1
        order by location_code, language_code, device`,
      [ws],
    );
    const scheduleOf = (r) =>
      change && r.location_code === change.locationCode && r.language_code === change.languageCode && r.device === change.device
        ? change.schedule
        : r.schedule;
    let usdPerPage = null;
    if (configured) {
      const price = await dataForSeoPriceMap(dfsCtx).catch(() => null);
      usdPerPage = serpTaskPostUsdPerPage(price);
    }
    return quoteRankMarkets({
      markets: rows.map((r) => ({
        locationCode: r.location_code,
        languageCode: r.language_code,
        device: r.device,
        keywords: Number(r.keywords ?? 0),
        depth: r.depth,
        schedule: scheduleOf(r),
        runsPerMonth: CHECKS_PER_MONTH_BY_SCHEDULE[scheduleOf(r)] ?? RANK_CHECKS_PER_MONTH,
      })),
      // The fallback only: every market above names its own cadence.
      runsPerMonth: RANK_CHECKS_PER_MONTH,
      usdPerPage,
    });
  }

  /**
   * WHEN THE CODE IS AHEAD OF THE DATABASE, SAY SO RATHER THAN CRASH.
   *
   * Migrations land as one batch when the owner says so, and this code can ship
   * before 0114 does. Against the old single-market key an `on conflict
   * (workspace_id, location_code, language_code, device)` has no unique index
   * to arbitrate on, and Postgres answers 42P10 — the same error the old
   * `on conflict (workspace_id)` would raise AFTER the migration, one direction
   * over. Either way an owner pressing Save would get a raw Postgres string or
   * a 500.
   *
   * 42P10 on THIS table means exactly one thing: the multi-market key is not in
   * place yet. So it is answered as the state it is — nothing was saved,
   * nothing was lost, and the sentence says which. `cvl_funnels_list` refuses
   * the same way rather than 500-ing on a table it cannot see.
   */
  /** The tenant's calendar day. UTC, like every date this codebase stores. */
  const todayUtc = () => new Date().toISOString().slice(0, 10);

  const NOT_MIGRATED = {
    status: 'not_migrated',
    reason:
      'Tracking more than one country needs a database change that has not been applied to this ' +
      'site yet. Nothing was saved and nothing already tracked was touched.',
  };

  function isMissingMarketKey(error) {
    return error?.code === '42P10';
  }

  return {
    // FREE setup: the keyword list for ONE MARKET. No vendor call, no gate.
    //
    // THE CONFLICT TARGET IS THE PRIMARY KEY, EXACTLY. Migration 0114 re-keyed
    // this table on (workspace_id, location_code, language_code, device) so a
    // site can be tracked in several countries at once. An `on conflict
    // (workspace_id)` under that key is not a wrong answer — Postgres raises
    // 42P10, "no unique or exclusion constraint matching the ON CONFLICT
    // specification", and EVERY keyword save 400s. The three market columns are
    // the arbiter and are no longer in the SET list: they identify the row
    // rather than being fields of it.
    //
    // STILL A FULL OVERWRITE OF THE MARKET IT NAMES. There is no server-side
    // merge and there was not one before; `rank-merge.js` builds the union
    // client-side from the target the server last returned, and that guarantee
    // is unchanged. What the new arbiter adds is that the overwrite CANNOT
    // [removed when published: a note that named a real site or a private business detail]
    async 'set-rank-targets'(ws, body) {
      /** The tier on file, or null when nobody has said. Same reading as
       *  `getWorkspacePlan`: a value the CHECK could not have produced is read
       *  as unassigned rather than passed through as a tier. */
      const planOf = async (workspaceId) => {
        // 0255: the EFFECTIVE tier (a comp or a plan trial lifts the caps too).
        const { rows } = await pool.query('select public.cvl_effective_plan(w.billing_account_id) as plan from workspaces w where w.id = $1', [workspaceId]);
        const raw = rows[0]?.plan ?? null;
        return ['free', 'starter', 'growth', 'business', 'agency'].includes(raw) ? raw : null;
      };
      const domain = cleanDomain(body.domain);
      const keywords = cleanKeywords(body.keywords);
      const { locationCode, languageCode } = cleanLocale(body);
      const device = cleanDevice(body.device);
      // Pricing v2: keyword checks read Google's top 10 (V0 cost check), whatever depth was asked.
      const depth = cleanDepth(pricingV2On() ? KEYWORD_SERP_DEPTH : body.depth ?? 100);

      // S20 / S33 — THE PLAN CAPS, CHECKED BEFORE THE WRITE.
      //
      // Here rather than on the form, because a check that lives only in the
      // screen collecting the keywords is not a cap — it is a suggestion every
      // other caller of this action ignores. A review caught the first version
      // enforcing in `packages/db`'s `setRankTargets`, which this action does
      // not call and nothing else in production does either.
      //
      // MARKETS ARE COUNTED, NOT INCREMENTED. The write is an upsert on
      // (workspace, location, language, device), so saving a market that
      // already exists adds none — and a cap that read every save as a new
      // market would lock an owner out of editing the keywords of the one
      // market his plan allows.
      //
      // NOBODY IS REFUSED TODAY: every cap in `PLANS` is null.
      const caps = seoCaps(await planOf(ws));
      let refusal = capRefusal('keywords', keywords.length, caps.keywords);
      if (!refusal && caps.markets != null) {
        const { rows } = await pool.query(
          `select count(*)::int as n from seo_rank_targets
            where workspace_id = $1
              and not (location_code = $2 and language_code = $3 and device = $4)`,
          [ws, locationCode, languageCode, device],
        );
        refusal = capRefusal('markets', Number(rows[0]?.n ?? 0) + 1, caps.markets);
      }
      if (refusal) return { status: 'limit_reached', limit: refusal };

      // Touch-ups #10 (0274): what this save adds, for the keyword-origin record below.
      const before = await pool.query(
        `select keywords from seo_rank_targets
          where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4`,
        [ws, locationCode, languageCode, device],
      );
      // CVL-388 slice 3: setup, the wizard and Confirm country save keywords here, so pricing v2's keyword
      // allowance and the S1 swap cap are checked here too, as track-keywords checks them (seo-room-actions setTracked).
      const one = async (sql, params) => (await pool.query(sql, params)).rows[0] ?? null;
      const priorList = Array.isArray(before.rows?.[0]?.keywords) ? before.rows[0].keywords : [];
      const priorLower = new Set(priorList.map((k) => String(k).toLowerCase()));
      const fresh = keywords.filter((k) => !priorLower.has(String(k).toLowerCase()));
      // CVL-446 #17b: a search already started this month in this market is not counted again.
      const notStarted = await notStartedThisMonth(async (sql, params) => (await pool.query(sql, params)).rows, ws,
        { location_code: locationCode, language_code: languageCode, device }, fresh);
      const over = (await allowanceRefusal(one, ws, 'keywords', keywords.length - priorList.length)) ?? (await swapRefusal(one, ws, notStarted.length));
      if (over) return over;
      try {
        await pool.query(
          `insert into seo_rank_targets
             (workspace_id, target_domain, depth, location_code, language_code, device, keywords, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7, now())
           on conflict (workspace_id, location_code, language_code, device) do update set
             target_domain = excluded.target_domain, depth = excluded.depth,
             keywords = excluded.keywords, updated_at = now()`,
          [ws, domain, depth, locationCode, languageCode, device, keywords],
        );
      } catch (error) {
        if (isMissingMarketKey(error)) return NOT_MIGRATED;
        throw error;
      }
      const prior = before.rows?.[0]?.keywords;
      const had = new Set(Array.isArray(prior) ? prior : []);
      await syncKeywordMeta(async (sql, params) => (await pool.query(sql, params)).rows,
        ws, { location_code: locationCode, language_code: languageCode, device },
        { keep: keywords, added: keywords.filter((k) => !had.has(k)), source: 'you' });
      bust(ws);
      // S20 — THE FIRST RUN FIRES AT SETUP, and this is the caller it never
      // had. `laneDue(lane, null, now)` already said a new workspace's lanes
      // were due; nothing asked, so a site set up on a Tuesday first heard
      // about its rankings the following Monday.
      //
      // HERE, BECAUSE THIS IS THE MOMENT THE LANES BECOME POSSIBLE: rank,
      // backlinks and AI visibility all need a domain and a market, and this
      // action is where both arrive. It is idempotent on "has this workspace
      // ever run", so the several saves an owner makes while editing his
      // keyword list are one run and not several.
      //
      // IT SCHEDULES, IT DOES NOT SPEND. A row is what "start a run" means in
      // this product — the same thing `/connect/operator/schedule` writes for
      // the assistant's approval card — so the first run obeys every rule a
      // scheduled one does: one claim, one attempt fence, one daily ceiling.
      // Calling a vendor from inside a form submission would have none of them
      // and would make a free action spend money.
      const firstRun = await startFirstRuns((sql, params) => pool.query(sql, params), ws, todayUtc());
      return { status: 'saved', quote: await marketsQuote(ws), firstRun };
    },

    // FREE: stop tracking one market. Clearing its keyword list is what stops
    // the spend — the nightly batch only picks up markets that have keywords —
    // but a row with an empty list still shows in the picker as a country the
    // owner set up, so this removes it outright. It cannot touch another
    // market: the WHERE is the full key.
    async 'remove-rank-market'(ws, body) {
      const { locationCode, languageCode } = cleanLocale(body);
      const device = cleanDevice(body.device);
      const { rows } = await pool.query(
        `delete from seo_rank_targets
          where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4
          returning location_code`,
        [ws, locationCode, languageCode, device],
      );
      if (!rows[0]) {
        return {
          status: 'not_found',
          reason: 'That market is not being tracked for this site, so nothing was changed.',
        };
      }
      // Touch-ups #10 (0274): that market's keyword-origin record goes with it (no table yet: nothing to do).
      await pool.query(
        `delete from seo_rank_keyword_meta
          where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4`,
        [ws, locationCode, languageCode, device],
      ).catch((error) => { if (error?.code !== '42P01') throw error; });
      bust(ws);
      // The positions already read in that market are NOT deleted. They were
      // measured and paid for, and removing the market is a decision about what
      // to buy next rather than a claim that the readings never happened.
      return { status: 'removed', quote: await marketsQuote(ws) };
    },

    // S30 — THE OWNER SAYS WHICH MARKET IS HOME.
    //
    // [removed when published: a note that named a real site or a private business detail]
    // what the picker defaults to and nobody had been asked. The reader infers
    // a primary from the tracker's own rows and SAYS it inferred one; this is
    // how that guess becomes an answer.
    //
    // TWO STATEMENTS, IN ORDER, ON ONE CLIENT — and the first version's single
    // statement is the reason. 0171's partial unique index allows one
    // `is_primary` row per workspace, and a data-modifying CTE does not run
    // before the statement it is attached to: Postgres documents the order as
    // unpredictable, so the main UPDATE set a second primary while the first was
    // still true and the index raised `duplicate key`. The owner could confirm a
    // Market once and never re-point it — exactly the expansion path the ticket
    // asks for. (Reproduced on pglite; the deferrable constraint that would fix
    // it in one statement cannot be partial.)
    //
    // FREE. Naming where you sell is setup, not a purchase.
    async 'set-primary-market'(ws, body) {
      const { locationCode, languageCode } = cleanLocale(body);
      const device = cleanDevice(body.device);
      const client = await pool.connect();
      let broken;
      try {
        await client.query('begin');
        await client.query(
          `update seo_rank_targets set is_primary = false, updated_at = now()
            where workspace_id = $1 and is_primary
              and not (location_code = $2 and language_code = $3 and device = $4)`,
          [ws, locationCode, languageCode, device],
        );
        const { rows } = await client.query(
          `update seo_rank_targets
              set is_primary = true, primary_confirmed_at = now(), updated_at = now()
            where workspace_id = $1 and location_code = $2 and language_code = $3
              and device = $4
            returning location_code`,
          [ws, locationCode, languageCode, device],
        );
        if (!rows[0]) {
          // NOTHING IS CLEARED EITHER. A rollback keeps the Market the owner
          // confirmed last time rather than leaving the site with none because
          // he clicked on a row that had just been removed.
          await client.query('rollback');
          return {
            status: 'not_found',
            reason: 'That market is not being tracked for this site, so nothing was changed.',
          };
        }
        await client.query('commit');
      } catch (error) {
        // A failed transaction may leave the connection mid-transaction (a client-side
        // query_timeout does not end it): destroy it, never hand it back to the pool.
        // Incident 2026-10-16: a leftover READ ONLY transaction refused ingest INSERTs.
        broken = error;
        await client.query('rollback').catch(() => {});
        throw error;
      } finally {
        client.release(broken);
      }
      bust(ws);
      return { status: 'set' };
    },

    // FREE setup, but depth is the priced lever: the answer carries the quote
    // for what the owner just confirmed, built from the live price when held.
    //
    // IT NAMES A MARKET. Depth is priced per market since 0114, so an update
    // scoped to the workspace would reprice every country the owner tracks from
    // a screen showing one of them — and silently change what the other markets
    // cost every night. The WHERE is the full key.
    async 'set-rank-depth'(ws, body) {
      const depth = cleanDepth(pricingV2On() ? KEYWORD_SERP_DEPTH : body.depth);
      const { locationCode, languageCode } = cleanLocale(body);
      const device = cleanDevice(body.device);
      const { rows } = await pool.query(
        `update seo_rank_targets set depth = $5, updated_at = now()
          where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4
          returning keywords`,
        [ws, locationCode, languageCode, device, depth],
      );
      if (!rows[0]) {
        return {
          status: 'no_targets',
          reason:
            'That market is not being tracked for this site yet, so there is nothing to reprice.',
        };
      }
      bust(ws);
      return { status: 'saved', quote: await marketsQuote(ws) };
    },

    // FREE curation: the owner promotes/demotes a suggested domain. The code
    // never promotes anything on its own — the tier is the owner's decision.
    async 'set-competitor-tier'(ws, body) {
      const domain = cleanDomain(body.domain);
      const tier = String(body.tier ?? '');
      if (!['suggested', 'primary', 'secondary'].includes(tier)) {
        throw new Error('tier must be suggested, primary or secondary');
      }
      const { rows } = await pool.query(
        `update seo_competitors
            set tier = $3, promoted_at = case when $3 = 'suggested' then null else now() end
          where workspace_id = $1 and domain = $2
          returning domain`,
        [ws, domain, tier],
      );
      if (!rows[0]) {
        return {
          status: 'not_found',
          reason: `${domain} is not on the competitor list — run a competitor refresh first.`,
        };
      }
      bust(ws);
      return { status: 'saved', domain, tier };
    },

    ...createPaidActions(ctx),
    // The eighth paid handler, in its own module for the 500-line ceiling.
    // `seo-money-boundary.test.ts` reads that file with the others.
    ...createRankActions(ctx),
    // The ninth, same reason: the keyword-gap pull (S34) buys one Labs call per
    // rival, and it is on the money guard's list of paid files.
    ...createDiscoverActions(ctx),
    // The tenth (wave 2, P5): a Domain overview lookup, one ranked-keywords
    // request on the owner's press. Also on the money guard's list.
    ...createDomainActions(ctx),
    // SEO wave 2 (R4): P6 buys one list behind the backlink counts, P8 asks the
    // assistants one question. Paid, so on the money guard's list of paid files.
    ...createAuthorityActions(ctx),
    // NOT a paid handler any more. The site audit runs on our own crawler, so
    // it has no vendor spend to gate and no vendor envelope to meter — see the
    // header of seo-actions-audit.mjs. It still costs 250 credits.
    ...audit,
    // CVL-461 S9 — "Check again" re-reads every affected page through the crawler's issue re-check
    // (seo_recheck_v2), and falls back to the list crawl above when it cannot (seo-recheck.mjs).
    'recheck-issue': (ws, body) => recheckIssue(ctx, ws, body, audit['run-list-audit']),
    // S25 — the owner's custom extraction and search rules. FREE setup: one
    // table of our own, no provider request; `run-audit` sends them.
    ...createCustomRuleActions(ctx),
    // S28 — how the crawler gets into a staging or logged-in site: the login
    // (into Supabase Vault, never back out to the room), a robots.txt and URL
    // rewriting. FREE setup, like the rules; `run-audit` sends them.
    ...createSiteAccessActions(ctx),
    // SEO wave 2 — a schedule and a city per market (P3) and the saved
    // keywords list (P2). FREE: our own tables, no provider request.
    ...createKeywordActions({ ...ctx, marketsQuote }),
    // SEO wave 2 — a bought result page read back by its task id (P7) and a
    // country's cities (P1/P3). FREE provider reads, on a press only.
    ...createSerpActions(ctx),
    // SEO wave 3 (B): several seeds in one press, and a research row's result
    // page bought on its press. Paid, so on the money guard's list of paid files.
    ...createResearchActions(ctx),
    // CVL-461 S52: a full audit of a competitor's site, on the owner's press (seo_competitor_audit). Spends pages.
    'competitor-audit': (ws, body) => startCompetitorAudit(ctx, ws, body),
    // CVL-540: an SEO report of any site (seo_reports). One credit a page, refused when the balance cannot cover it.
    'seo-report': (ws, body) => startSeoReport(ctx, ws, body),
  };
}
