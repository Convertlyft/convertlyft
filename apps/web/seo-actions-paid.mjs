// The seven handlers that spend money, split out of seo-server.mjs.
//
// MOVED, NOT REWRITTEN. Every body below is the byte-for-byte block that used
// to sit inside createSeoServer; a guard test re-reads both files and fails if
// they diverge, because this is the only code in the product that can charge a
// customer's account and a tidy-up that changes which branch buys something is
// the expensive kind of mistake.
//
// Rules that hold for all seven, from
// .claude/skills/cvl-conversion-operator/reference/dataforseo.md:
//   - `paidPrelude` runs BEFORE any request: no credentials, or the day's
//     ceiling reached, and nothing is bought.
//   - cost comes from the provider's own envelope and nowhere else.
//   - HTTP 200 can still be a failed task; not-ready is not empty is not failed.
//   - a charged refusal is still metered (`meterRefusal`).
import { mentionRows, rawReplyForStorage } from './ai-mention-rule.mjs';
import { linkGapRivals } from './seo-link-gap-rivals.mjs';
import { pressCooldown } from './seo-press-cooldown.mjs';
import {
  BACKLINKS_DOMAIN_INTERSECTION_PATH,
  BACKLINKS_SUMMARY_PATH,
  COMPETITORS_DOMAIN_PATH,
  LABS_STATUS_PATH,
  LINK_GAP_ASKED_AS,
  LINK_GAP_ROW_LIMIT,
  LLM_MENTIONS_SEARCH_PATH,
  RANKED_KEYWORDS_PATH,
  dataForSeoGet,
  readRankedKeywords,
  linkGapRequest,
  normaliseDomain,
  postWithRetry,
  readLinkGap,
} from './seo-client.mjs';
import { resolveKeywordDataLanguage } from './src/dashboard/seo/locations.js';
import {
  DOMAIN_RE,
  LANG_RE,
  cleanDomain,
  cleanLocale,
  numOrNull,
  parseDate,
} from './seo-guards.mjs';
import { actionFailureResult, noTargets } from './seo-refusals.mjs';
import { recordPull, replaceRows } from './seo-discovery-store.mjs';
import { cleanResearchMode, researchRequest, researchRows, storeResearchPull } from './seo-research-modes.mjs';

/** The paid half of the action map, bound to one server's gates. See
 *  createSeoActions in seo-actions.mjs for what `ctx` carries. */
export function createPaidActions(ctx) {
  const { pool, dfsCtx, bust, meter, meterRefusal, paidPrelude, primaryRankMarket } = ctx;

  return {
    async 'refresh-competitors'(ws) {
      const target = await primaryRankMarket(ws);
      if (!target) return noTargets();
      const limit = 20;
      const prelude = await paidPrelude(ws, 0.012 + 0.00012 * limit);
      if (prelude) return prelude;
      try {
        const statusRes = await dataForSeoGet(LABS_STATUS_PATH, dfsCtx).catch(() => null);
        const labsUpdatedAt = statusRes?.results?.[0]?.google?.date_update ?? null;
        const posted = await postWithRetry(
          COMPETITORS_DOMAIN_PATH,
          [
            {
              target: target.target_domain,
              location_code: target.location_code,
              language_code: target.language_code,
              limit,
            },
          ],
          dfsCtx,
        );
        await meter(ws, posted.costUsd);
        // Labs live endpoints nest the rows: result[0].items[] (probed
        // against the sandbox 2026-08-22). An items-less result row is a
        // genuine "we looked and found nothing", not a failure.
        const items = posted.results.flatMap((r) => r?.items ?? []);
        let written = 0;
        for (const item of items) {
          const domain = normaliseDomain(item?.domain ?? '');
          if (!DOMAIN_RE.test(domain)) continue;
          const metrics = item?.full_domain_metrics?.organic ?? item?.metrics?.organic ?? {};
          await pool.query(
            `insert into seo_competitors
               (workspace_id, domain, tier, labs_intersections, labs_avg_position, labs_etv,
                labs_updated_at, labs_read_at)
             values ($1, $2, 'suggested', $3, $4, $5, $6, now())
             on conflict (workspace_id, domain) do update set
               labs_intersections = excluded.labs_intersections,
               labs_avg_position = excluded.labs_avg_position,
               labs_etv = excluded.labs_etv,
               labs_updated_at = excluded.labs_updated_at,
               labs_read_at = excluded.labs_read_at`,
            [
              ws,
              domain,
              numOrNull(item?.intersections),
              numOrNull(item?.avg_position ?? metrics.avg_position),
              numOrNull(metrics.etv),
              labsUpdatedAt,
            ],
          );
          written += 1;
        }
        bust(ws);
        return {
          status: 'refreshed',
          suggested: written,
          labsUpdatedAt,
          costUsd: posted.costUsd,
          emptyTasks: posted.emptyTasks.length + (items.length === 0 ? 1 : 0),
          failedTasks: posted.failedTasks.length,
        };
      } catch (error) {
        await meterRefusal(ws, error);
        return actionFailureResult(ws, error, 'the competitor lookup');
      }
    },

    async 'refresh-backlinks'(ws) {
      const target = await primaryRankMarket(ws);
      if (!target) return noTargets();
      const cooled = await pressCooldown(pool, 'refresh-backlinks', [ws]);
      if (cooled) return cooled;
      const prelude = await paidPrelude(ws, 0.024 + 0.000036 * 10);
      if (prelude) return prelude;
      try {
        const posted = await postWithRetry(
          BACKLINKS_SUMMARY_PATH,
          [
            {
              target: target.target_domain,
              internal_list_limit: 1,
              backlinks_status_type: 'live',
            },
          ],
          dfsCtx,
        );
        await meter(ws, posted.costUsd);
        const r = posted.results[0] ?? {};
        // FAIL CLOSED on the two headline counts: a reply missing either
        // writes no row at all — "we do not know" beats an invented zero.
        if (typeof r.referring_domains !== 'number' || typeof r.backlinks !== 'number') {
          return {
            status: 'unreadable',
            reason:
              'The provider answered without the headline counts, so nothing was stored. ' +
              'The spend was metered.',
            costUsd: posted.costUsd,
          };
        }
        await pool.query(
          `insert into seo_backlink_snapshots
             (workspace_id, taken_on, target, referring_domains, referring_main_domains,
              backlinks, broken_backlinks, referring_pages, first_seen)
           values ($1, current_date, $2, $3, $4, $5, $6, $7, $8)
           on conflict (workspace_id, taken_on) do update set
             target = excluded.target, referring_domains = excluded.referring_domains,
             referring_main_domains = excluded.referring_main_domains,
             backlinks = excluded.backlinks, broken_backlinks = excluded.broken_backlinks,
             referring_pages = excluded.referring_pages, first_seen = excluded.first_seen,
             read_at = now()`,
          [
            ws,
            normaliseDomain(r.target ?? target.target_domain),
            r.referring_domains,
            numOrNull(r.referring_main_domains),
            r.backlinks,
            numOrNull(r.broken_backlinks),
            numOrNull(r.referring_pages),
            parseDate(r.first_seen),
          ],
        );
        bust(ws);
        return { status: 'refreshed', takenOn: 'today', costUsd: posted.costUsd };
      } catch (error) {
        await meterRefusal(ws, error);
        return actionFailureResult(ws, error, 'the backlink summary');
      }
    },

    async 'refresh-link-gap'(ws) {
      const target = await primaryRankMarket(ws);
      if (!target) return noTargets();
      // #16: the rivals the room shows (used, business lane), else the promoted ones.
      const rivals = await linkGapRivals(pool, ws, target.location_code);
      const comps = rivals.domains.map((domain) => ({ domain }));
      if (comps.length === 0) {
        return {
          status: 'no_competitors',
          reason:
            'No competitors yet — the room picks them after its first scoring run, or promote one on the Competitors tab, ' +
            'so the gap is checked against rivals you chose.',
        };
      }
      const request = linkGapRequest(
        target.target_domain,
        comps.map((c) => c.domain),
        { limit: LINK_GAP_ROW_LIMIT },
      );
      const cooled = await pressCooldown(pool, 'refresh-link-gap', [ws], request.kept);
      if (cooled) return cooled;
      const prelude = await paidPrelude(ws, 0.024 + 0.000036 * LINK_GAP_ROW_LIMIT);
      if (prelude) return prelude;
      try {
        const posted = await postWithRetry(BACKLINKS_DOMAIN_INTERSECTION_PATH, request.payload, dfsCtx);
        await meter(ws, posted.costUsd);
        const gaps = readLinkGap(posted.results, request.targets, target.target_domain);
        await pool.query(
          `insert into seo_link_gap_pulls (workspace_id, taken_on, tenant_domain, competitors, dropped, asked_as, scores_kept)
           values ($1, current_date, $2, $3, $4, $5, true)
           on conflict (workspace_id, taken_on) do update set
             tenant_domain = excluded.tenant_domain, competitors = excluded.competitors,
             dropped = excluded.dropped, asked_as = excluded.asked_as, scores_kept = true, read_at = now()`,
          [ws, normaliseDomain(target.target_domain), request.kept, request.dropped, LINK_GAP_ASKED_AS],
        );
        await pool.query(
          `delete from seo_link_gaps where workspace_id = $1 and taken_on = current_date`,
          [ws],
        );
        for (const gap of gaps) {
          await pool.query(
            // Wave 4 (A, 0227): the site's spam score and rank, from this same reply.
            `insert into seo_link_gaps (workspace_id, taken_on, referring_domain, links_to, missing_from, spam_score, site_rank)
             values ($1, current_date, $2, $3, $4, $5, $6)
             on conflict (workspace_id, taken_on, referring_domain) do update set
               links_to = excluded.links_to, missing_from = excluded.missing_from,
               spam_score = excluded.spam_score, site_rank = excluded.site_rank`,
            [ws, gap.referringDomain, gap.linksTo, gap.missingFrom, gap.spam, gap.rank],
          );
        }
        bust(ws);
        return {
          status: 'refreshed',
          gaps: gaps.length,
          competitors: request.kept.length,
          comparedList: rivals.list,
          dropped: request.dropped,
          costUsd: posted.costUsd,
        };
      } catch (error) {
        await meterRefusal(ws, error);
        return actionFailureResult(ws, error, 'the link-gap check');
      }
    },

    /**
     * What this domain already ranks for — the answer to "which keywords should
     * I track?", which no owner can invent from nothing and which is the reason
     * the setup form used to be a dead end.
     *
     * IT IS STORED NOW (S34, design Q8 → B). It used to hand the answer to the
     * screen and keep nothing, which was right while the answer was a picker
     * the owner read once. Discover orders candidates across sources — what you
     * already rank for, what rivals rank for and you do not — so a list that
     * vanishes with the tab cannot be ordered against anything, and an owner
     * who opened the screen twice paid twice.
     *
     * The picker's answer is unchanged: the same rows come back in the reply.
     * Storing them writes no tracking target — the owner still picks.
     */
    async 'suggest-keywords'(ws, body) {
      // THE ROOM MAY PRESS THIS WITH NOTHING IN ITS HANDS. Discover's "Check
      // now" is a button on a block, not a form: with no market set up there is
      // no domain and no locale to send, and reading them straight off the body
      // answered a 400 about a field the owner was never shown, wrote no
      // attempt, and left the block stuck in its never-run state. The tracker
      // knows both, so the press falls back to it and refuses in a sentence
      // when even that is empty.
      const target = body.domain && body.location_code ? null : await primaryRankMarket(ws);
      if (!body.domain && !target) return noTargets();
      const domain = cleanDomain(body.domain ?? target?.target_domain);
      const { locationCode, languageCode } = cleanLocale({
        location_code: body.location_code ?? target?.location_code,
        language_code: body.language_code ?? target?.language_code,
      });
      const limit = Math.min(Math.max(1, Number(body.limit) || 100), 200);
      const prelude = await paidPrelude(ws, 0.011 + 0.00011 * limit);
      if (prelude) return prelude;
      try {
        const posted = await postWithRetry(
          RANKED_KEYWORDS_PATH,
          [{
            target: domain,
            location_code: locationCode,
            language_code: languageCode,
            limit,
            // Cheapest useful slice: what it ranks for, best positions first.
            order_by: ['ranked_serp_element.serp_item.rank_absolute,asc'],
          }],
          dfsCtx,
        );
        await meter(ws, posted.costUsd);
        // ONE READER, and it is the one the tests cover. This handler kept its
        // own copy of the same reply mapping; the two had already drifted (the
        // shared one falls back to `rank_group`, this one did not), and the
        // tested copy was the unused one.
        const suggestions = readRankedKeywords(posted.results);
        // THE ATTEMPT IS RECORDED WHATEVER IT FOUND. A pull that found nothing
        // and a pull that failed both leave no rows, and the screen may not
        // show those the same way: one is a fact about the site, the other is
        // our own day.
        // The attempt first — the rows carry a foreign key to it — and the
        // count is written back onto it with them.
        await recordPull(pool, ws, 'ranked', {
          targetDomain: domain,
          locationCode,
          languageCode,
          status: 'ok',
          costUsd: posted.costUsd,
        });
        await replaceRows(pool, ws, 'ranked', suggestions);
        bust(ws);
        return {
          status: 'suggested',
          domain,
          count: suggestions.length,
          suggestions,
          costUsd: posted.costUsd,
        };
      } catch (error) {
        await meterRefusal(ws, error);
        const failure = actionFailureResult(ws, error, 'the keyword suggestions');
        await recordPull(pool, ws, 'ranked', {
          targetDomain: domain,
          locationCode,
          languageCode,
          status: 'failed',
          failedReason: failure.reason,
        }).catch(() => {});
        bust(ws);
        return failure;
      }
    },

    async 'research-keywords'(ws, body) {
      const seed = String(body.seed ?? '').trim().toLowerCase();
      if (!seed || seed.length > 120) throw new Error('a seed keyword is required');
      // SEO wave 2, P1: which question is asked (seo-research-modes.mjs). One call either way.
      const mode = cleanResearchMode(body.mode);
      const target = await primaryRankMarket(ws);
      const locationCode = Number(body.location_code ?? target?.location_code ?? 2840);
      const languageCode = String(body.language_code ?? target?.language_code ?? 'en');
      if (!Number.isInteger(locationCode) || locationCode <= 0 || !LANG_RE.test(languageCode)) {
        throw new Error('bad locale');
      }
      // The SERP API serves any language in any country — rank tracking relies
      // on that — but the keyword-data API only serves a country's own
      // languages, and rejects anything else as a task failure we are still
      // CHARGED for. Snap to the country's language rather than buy a refusal.
      const dataLanguage = resolveKeywordDataLanguage(locationCode, languageCode);
      const limit = Math.min(Math.max(1, Number(body.limit) || 100), 1000);
      // Touch-ups #13 COOLDOWN: the same seed, mode and country already bought today
      // is stored and free to read; a second press buys nothing.
      const bought = await pool.query(
        `select 1 from seo_keyword_research kr
          where workspace_id = $1 and seed = $2 and location_code = $3 and taken_on = current_date
            and coalesce(to_jsonb(kr) ->> 'mode', 'ideas') = $4 limit 1`,
        [ws, seed, locationCode, mode],
      );
      if (bought.rows.length > 0) {
        return {
          status: 'refused',
          reason: 'This search was already fetched today, so nothing was bought. Its rows are shown here and reading them costs nothing.',
        };
      }
      const prelude = await paidPrelude(ws, 0.012 + 0.00012 * limit);
      if (prelude) return prelude;
      try {
        const ask = researchRequest(mode, { seed, locationCode, languageCode: dataLanguage, limit });
        const posted = await postWithRetry(ask.path, [ask.task], dfsCtx);
        await meter(ws, posted.costUsd);
        // Volumes are "approximate average monthly"; KD and intent are
        // modelled. Stored bare, and stored WHOLE — `researchRows` keeps the
        // raw item so a later column never means buying the pull again.
        const results = researchRows(posted.results);
        const id = await storeResearchPull(pool, {
          ws, seed, locationCode, languageCode: dataLanguage, results, costUsd: posted.costUsd, mode,
        });
        bust(ws);
        return {
          status: 'researched',
          id,
          mode,
          seed,
          count: results.length,
          costUsd: posted.costUsd,
        };
      } catch (error) {
        await meterRefusal(ws, error);
        return actionFailureResult(ws, error, 'the keyword research');
      }
    },


    async 'refresh-ai-visibility'(ws, body) {
      const target = await primaryRankMarket(ws);
      const query = String(body.query ?? target?.target_domain ?? '').trim().toLowerCase();
      if (!query) return noTargets();
      const limit = 50;
      const prelude = await paidPrelude(ws, 0.1 + 0.001 * limit);
      if (prelude) return prelude;
      try {
        // The target filter is an ARRAY OF OBJECTS (sandbox-probed
        // 2026-08-22: a bare keyword string is refused 40501, and each
        // target item must be an object).
        const posted = await postWithRetry(
          LLM_MENTIONS_SEARCH_PATH,
          [{ target: [{ domain: query }], limit }],
          dfsCtx,
        );
        await meter(ws, posted.costUsd);
        // CVL-446 #16b: a task refused or unfinished inside an OK envelope is a failed read, never an empty panel.
        if ((posted.failedTasks?.length ?? 0) > 0 || (posted.pendingTasks?.length ?? 0) > 0) {
          return { status: 'unreadable', reason: 'The provider did not finish this lookup, so nothing was stored. It says nothing about this site.' };
        }
        const { rows } = await pool.query(
          `insert into seo_ai_mention_pulls (workspace_id, taken_on, query, cost_usd, raw_reply)
           values ($1, current_date, $2, $3, $4::jsonb) returning id`,
          [ws, query, posted.costUsd, JSON.stringify(rawReplyForStorage(posted))],
        );
        const pullId = rows[0]?.id;
        // Items nest under result[0].items; each item is one tracked-panel
        // answer: {platform, model_name, question, answer, sources[], ...}.
        // S20 — THE MENTION RULE IS NOT DECIDED HERE ANY MORE. It used to be
        // written out inline, and since the lane also runs itself once a month
        // (`lib/ai-visibility-run.ts`, which is TypeScript and cannot import
        // this file) that inline copy was about to become the second of two
        // answers to the only question this lane asks. `ai-mention-rule.mjs`
        // holds it once and both sides import it, so the room and the weekly
        // email cannot disagree about whether a site was mentioned.
        const mentions = mentionRows(query, posted.results);
        let written = 0;
        for (const row of mentions) {
          await pool.query(
            `insert into seo_ai_mentions
               (workspace_id, taken_on, pull_id, platform, question, mentioned, sources, answer_excerpt)
             values ($1, current_date, $2, $3, $4, $5, $6::jsonb, $7)`,
            [ws, pullId, row.platform, row.question, row.mentioned, JSON.stringify(row.sources), row.excerpt],
          );
          written += 1;
        }
        bust(ws);
        return {
          status: 'refreshed',
          query,
          mentions: written,
          costUsd: posted.costUsd,
          note: 'Answers from the search-data provider’s tracked prompt panel — one draw each, not a census of ChatGPT.',
        };
      } catch (error) {
        await meterRefusal(ws, error);
        return actionFailureResult(ws, error, 'the AI visibility pull');
      }
    },
  };
}
