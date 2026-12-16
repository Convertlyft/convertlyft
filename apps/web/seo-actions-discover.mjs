// THE KEYWORD-DISCOVERY PULL — what rivals rank for and this site does not.
//
// Its own module because `seo-actions-paid.mjs` is near the 500-line ceiling
// `seo-money-boundary.test.ts` holds every seo-*.mjs to, and because a handler
// that spends money must stay inside that guard's reach: this file is on its
// PAID_FILES list for exactly that reason, like `seo-actions-rank.mjs` before
// it.
//
// THE RULES IT KEEPS, same as the other paid handlers:
//   - `paidPrelude` runs BEFORE any request: no credentials, or the day's
//     ceiling reached, and nothing is bought.
//   - cost comes from the provider's own envelope and nowhere else.
//   - a charged refusal is still metered (`meterRefusal`).
//   - a FAILURE IS WRITTEN DOWN. A pull that failed leaves no rows, and so
//     does a pull that found nothing; the screen must not show those the same
//     way, so the attempt lands in `seo_keyword_discovery_pulls` with its
//     outcome and the block renders "could not read" + Retry off that row
//     rather than an empty list that reads as "your rivals are ahead of you
//     nowhere".
import {
  KEYWORD_GAP_PATH,
  KEYWORD_GAP_ROW_LIMIT,
  keywordGapRequest,
  normaliseDomain,
  postWithRetry,
  readKeywordGap,
} from './seo-client.mjs';
import { actionFailureResult, noTargets } from './seo-refusals.mjs';
import { recordPull, replaceRows } from './seo-discovery-store.mjs';

/** How many rivals one press may buy for. Each rival is its own call and its
 *  own charge, so this is a spend ceiling as much as a list length. */
const MAX_RIVALS = 3;

/** Labs live pricing, as a PREDICTION for the gate only — the ledger is
 *  written from the envelope, never from here (manual §3.1). MEASURED
 *  2026-08-13 for the sibling Labs endpoints: $0.012 a task plus $0.00012 an
 *  item. */
const PREDICTED_USD_PER_RIVAL = 0.012 + 0.00012 * KEYWORD_GAP_ROW_LIMIT;

/** The discovery half of the action map, bound to one server's gates. See
 *  createSeoActions in seo-actions.mjs for what `ctx` carries. */
export function createDiscoverActions(ctx) {
  const { pool, dfsCtx, bust, meter, meterRefusal, paidPrelude, primaryRankMarket } = ctx;

  return {
    /**
     * WHAT THE RIVALS RANK FOR AND THIS SITE DOES NOT (S34, design Q8 → B).
     *
     * [removed when published: a note that named a real site or a private business detail]
     * this and you do not" names a rival, and one blended call could not.
     *
     * A rival that fails does not discard the rivals that answered: their rows
     * are stored, and the pull says which one could not be read. Throwing the
     * lot away would charge the owner for answers we then deleted.
     */
    async 'refresh-keyword-gap'(ws) {
      const target = await primaryRankMarket(ws);
      if (!target) return noTargets();
      const { rows: comps } = await pool.query(
        `select domain from seo_competitors
          where workspace_id = $1 and tier in ('primary', 'secondary') order by domain`,
        [ws],
      );
      if (comps.length === 0) {
        return {
          status: 'no_competitors',
          reason:
            'No promoted rivals yet — promote at least one in My site › Rivals first, so the ' +
            'gap is checked against rivals you chose.',
        };
      }
      const rivals = comps.slice(0, MAX_RIVALS).map((c) => normaliseDomain(c.domain));
      const prelude = await paidPrelude(ws, PREDICTED_USD_PER_RIVAL * rivals.length);
      if (prelude) return prelude;

      const rows = [];
      let costUsd = 0;
      let failure = null;
      for (const rival of rivals) {
        try {
          const request = keywordGapRequest(rival, target.target_domain, {
            locationCode: target.location_code,
            languageCode: target.language_code,
            limit: KEYWORD_GAP_ROW_LIMIT,
          });
          const posted = await postWithRetry(KEYWORD_GAP_PATH, request.payload, dfsCtx);
          await meter(ws, posted.costUsd);
          costUsd += posted.costUsd;
          rows.push(...readKeywordGap(posted.results, rival));
        } catch (error) {
          await meterRefusal(ws, error);
          // The first failure names itself and the rest of the rivals are not
          // bought: whatever stopped one call is most likely to stop the next,
          // and spending three times to learn it once is the owner's money.
          failure = actionFailureResult(ws, error, `the keyword gap against ${rival}`);
          break;
        }
      }

      // THE ATTEMPT FIRST, because the rows carry a foreign key to it; the
      // count is written back onto it inside the same transaction as the rows.
      await recordPull(pool, ws, 'gap', {
        targetDomain: normaliseDomain(target.target_domain),
        locationCode: target.location_code,
        languageCode: target.language_code,
        rivals,
        status: failure ? 'failed' : 'ok',
        failedReason: failure ? failure.reason : null,
        costUsd,
      });
      const stored = await replaceRows(pool, ws, 'gap', rows);
      bust(ws);
      if (failure) return failure;
      return { status: 'refreshed', keywords: stored, rivals, costUsd };
    },
  };
}
