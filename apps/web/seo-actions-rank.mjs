// THE RANK CHECK AN OWNER CAN RUN THEMSELVES — the eighth paid handler.
//
// The owner asked for this twice, in these words: "if i want to Force it". The
// SEO pages used to answer that by promising a nightly run. There is no rank
// [removed when published: a note that named a real site or a private business detail]
// digest (06:00), the weekly digest (Mon 06:30) and mautic-sync (06:20).
// `npm run rank` exists and nothing calls it, and `scripts/rank-cron.ts` says
// there is no scheduler on purpose. The promise is gone from the screens; this
// is what replaces it.
//
// IT DOES NOT INSTALL A SCHEDULE. A nightly rank run is recurring spend on the
// owner's account and that is the owner's decision, not ours.
//
// It lives in its own module rather than in seo-actions-paid.mjs because that
// file sits 17 lines under the 500-line ceiling `seo-money-boundary.test.ts`
// holds every seo-*.mjs to. That guard reads this file too — a handler that
// spends money outside its reach is the thing it exists to prevent.
//
// Every rule the other seven follow, this follows:
//   - `paidPrelude` runs BEFORE any request: no credentials, or the day's
//     ceiling reached, and nothing is bought.
//   - cost comes from the provider's own envelope and nowhere else.
//   - a charged refusal is still metered (`meterRefusal`).
//   - it answers a refusal in a sentence an owner can act on.
import { createHash } from 'node:crypto';
import {
  MAX_TASKS_PER_POST,
  VendorThrottleSaturated,
  SERP_SE_DOMAIN,
  SERP_TASK_POST_PATH,
  normaliseDepth,
  pagesForDepth,
  postWithRetry,
  quoteSerpBatch,
} from './seo-client.mjs';
import { MAX_KEYWORDS_PER_MARKET } from './rank-market-quote.mjs';
import { cleanDevice, cleanLocale } from './seo-guards.mjs';
import { actionFailureResult } from './seo-refusals.mjs';

/**
 * THE SAME TAG THE BATCH USES, and it has to be exactly the same.
 *
 * This mirrors `rankIntentTag` in packages/db/src/seo-rank-intents.ts —
 * sha256 of workspace, keyword, location, language, device, depth and run
 * date, joined on U+001F, first 32 hex characters. The service is plain
 * JavaScript and cannot import that TypeScript module, so the rule is mirrored
 * here the way `rank-merge.js` mirrors the server's keyword normalisation, and
 * a test pins the two implementations equal.
 *
 * Getting it wrong would not throw. It would open a SECOND intent row for a
 * keyword the batch already holds one for, and the owner would be charged
 * twice for the same reading on the same day.
 */
export function rankIntentTag({
  workspaceId,
  keyword,
  locationCode,
  languageCode,
  device,
  depth,
  runDate,
}) {
  return createHash('sha256')
    .update(
      [
        workspaceId,
        keyword,
        String(locationCode),
        languageCode,
        device,
        String(depth),
        runDate,
      ].join('\x1f'),
    )
    .digest('hex')
    .slice(0, 32);
}

/** CVL-388 S2: Check now reads the top 10 only, and is ours to pay (owner, "Check now is free"). */
export const CHECK_NOW_DEPTH = 10;
export const CHECK_NOW_BILLING = Object.freeze({ billedTo: 'convertlyft', actionKind: 'rank-check' });

/** What each gate says on Check now, which is free: the gate's reason, never credits or a purchase. */
export const FREE_CHECK_REFUSALS = Object.freeze({
  not_configured: 'Checks are paused right now: the search-data service is not set up here. The positions below still read normally.',
  account_suspended: 'Checks are paused for this account right now: Convertlyft has suspended it. Write to support@convertlyft.example to find out why.',
  platform_cap: 'Checks are paused across Convertlyft right now while we look at usage. They start again when the day\'s limit resets.',
  budget_exceeded: 'This site has reached today’s limit for checks, so this one did not start.',
});

/** The tenant's calendar day, UTC, like every other date this codebase stores. */
function todayUtc() {
  return new Date().toISOString().slice(0, 10);
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** The rank half of the action map. See createSeoActions for what `ctx` carries. */
export function createRankActions(ctx) {
  const { pool, dfsCtx, bust, meter, meterRefusal, paidPrelude } = ctx;

  return {
    /**
     * Check ONE market's keywords now, and pay for it now.
     *
     * IT NAMES A MARKET. The button sits on a card showing one market and one
     * per-market price, so the charge has to be that price and no other.
     * Checking every market a site tracks from a screen showing one of them is
     * a bill the owner did not read.
     *
     * IT DOES NOT WAIT. The vendor's SERP tasks are queued: the batch runner
     * polls them for up to ninety minutes. An HTTP handler that waited would
     * time out and the owner would be told the check failed while it was
     * running. So this posts, records the task ids, and answers. The readings
     * land on the next free read of the Rank tab — `pollRankChecks` in
     * seo-rank-poll.mjs, the same free-readback shape `pollAudit` uses for a
     * crawl.
     */
    async 'run-rank-now'(ws, body) {
      const { locationCode, languageCode } = cleanLocale(body);
      const device = cleanDevice(body.device);
      const { rows } = await pool.query(
        `select target_domain, depth, keywords from seo_rank_targets
          where workspace_id = $1 and location_code = $2 and language_code = $3 and device = $4`,
        [ws, locationCode, languageCode, device],
      );
      const target = rows[0];
      if (!target) {
        return {
          status: 'not_found',
          reason:
            'That market is not being tracked for this site, so there is nothing to check.',
        };
      }
      const depth = Math.min(normaliseDepth(target.depth), CHECK_NOW_DEPTH);
      const runDate = todayUtc();
      // SEO wave 2, P7 — ONE SEARCH, when the press names one: the live result
      // page of a single tracked keyword, priced as one keyword. Only a keyword
      // this market tracks, so the reading lands in its own series.
      const only = body.keyword == null ? null : String(body.keyword).trim().toLowerCase();
      if (only != null && !(target.keywords ?? []).includes(only)) {
        return {
          status: 'not_found',
          reason: 'That search is not tracked in this market, so there is nothing to check.',
        };
      }
      // Owner 2026-10-19 (Rankings): tracking searches checks THOSE at once (the client presses this with the
      // list `track-keywords` answered). Only searches this market tracks; anything else is ignored.
      const some = Array.isArray(body.keywords)
        ? [...new Set(body.keywords.slice(0, 500).map((k) => String(k).trim().toLowerCase()))].filter((k) => (target.keywords ?? []).includes(k)).slice(0, MAX_KEYWORDS_PER_MARKET)
        : null;
      if (some != null && some.length === 0) {
        return { status: 'not_found', reason: 'Those searches are not tracked in this market, so there is nothing to check.' };
      }
      const keywords = only != null ? [only] : some ?? (target.keywords ?? []).slice(0, MAX_KEYWORDS_PER_MARKET);
      if (keywords.length === 0) {
        return {
          status: 'refused',
          reason:
            'This market has no keywords yet, so a check would read nothing. Add some on Edit ' +
            'keywords first.',
        };
      }
      // OPEN THE INTENTS BEFORE THE MONEY, not after. A row that exists before
      // the POST can be recovered by its tag if the acknowledgement is lost;
      // a POST with no row behind it is a charge with nothing to show for it.
      // `on conflict do nothing` is what makes a second press today free.
      // Deduplicated by tag first, like `openRankIntents`, so a repeated
      // keyword cannot collide with itself inside one statement.
      const byTag = new Map();
      for (const keyword of keywords) {
        byTag.set(
          rankIntentTag({ workspaceId: ws, keyword, locationCode, languageCode, device, depth, runDate }),
          keyword,
        );
      }
      const tags = [...byTag.keys()];
      await pool.query(
        `insert into seo_rank_intents
           (workspace_id, tag, run_date, keyword, location_code, language_code, device, depth,
            target_domain)
         select $1, t.tag, $3::date, t.keyword, $5, $6, $7, $8, $9
           from unnest($2::text[], $4::text[]) as t(tag, keyword)
         on conflict (workspace_id, tag) do nothing`,
        [ws, tags, runDate, [...byTag.values()], locationCode, languageCode, device, depth,
         target.target_domain],
      );
      // ONLY WHAT HAS NOT BEEN BOUGHT TODAY, AND CLAIMED WHILE IT IS READ.
      //
      // The tag carries the run date, so a keyword already posted or already
      // read today is not bought again — a second press is free rather than a
      // second charge. That was already true of the INSERT above (`on conflict
      // do nothing`) and was never true of the POST: a plain select of the
      // pending rows hands the same list to two concurrent presses, and both
      // buy it. A double-click was two charges for one reading.
      //
      // So the read IS the claim: `post_attempted_at` — a column that already
      // exists, that `dataforseo-rank-batch.ts` already reads, and that needs
      // no migration. The loser of the race gets an empty set and buys nothing.
      // RETURNING has no order of its own, so the order is applied here.
      const { rows: claimed } = await pool.query(
        `update seo_rank_intents set post_attempted_at = now()
          where workspace_id = $1 and run_date = $2::date and depth = $3
            and location_code = $4 and language_code = $5 and device = $6
            and status = 'pending' and post_attempted_at is null and task_id is null
            and ($7::text[] is null or keyword = any($7::text[]))
        returning tag, keyword`,
        [ws, runDate, depth, locationCode, languageCode, device, only != null ? [only] : some],
      );
      const todo = claimed.sort((a, b) => String(a.keyword).localeCompare(String(b.keyword)));
      /**
       * GIVE THE CLAIM BACK on every path that does not spend.
       *
       * A claim stamped before the money and never released is worse than the
       * double-charge it prevents: `dataforseo-rank-batch.ts` filters
       * `!row.postAttempted`, so the NIGHTLY batch skips a stamped row too.
       * The keyword would go unmeasured for the whole day over a charge that
       * never happened.
       *
       * Only rows that still have no task are released, so a row the vendor
       * did accept can never be un-claimed and bought a second time.
       */
      const release = (tags) =>
        pool.query(
          `update seo_rank_intents set post_attempted_at = null
            where workspace_id = $1 and tag = any($2::text[])
              and status = 'pending' and task_id is null`,
          [ws, tags],
        );
      if (todo.length === 0) {
        return {
          status: 'refused',
          reason: only != null
            ? 'This keyword was already checked today, or is being checked now, so it was not ' +
              'checked again. Today\'s position shows below.'
            : 'Every keyword here was already checked today, or is being checked now, so nothing ' +
              'new was started. Positions show below as they come in.',
        };
      }
      // CVL-388 S2: free to the account, so the account is asked for nothing (0); the platform's
      // own gates (configured, suspended, platform ceiling, this site's day) still stand. CVL-712:
      // it is not free to us, so its quote is held against the platform day (pinned rate, as research).
      const gated = await paidPrelude(ws, 0, quoteSerpBatch({ keywords: todo.length, depth, runsPerMonth: 1, usdPerPage: null }).usdPerRun);
      // pp968 O4 + Orchestrator 10-18: a free check never reads as a charge. Every gate still stands, said
      // without credits, dollars or "nothing was bought".
      const prelude = gated && FREE_CHECK_REFUSALS[gated.body?.error]
        ? { ...gated, body: { ...gated.body, reason: FREE_CHECK_REFUSALS[gated.body.error] } }
        : gated;
      // Refused before a single request went out. Nothing was bought, so
      // nothing stays claimed — tonight's batch may still read these. Written
      // as two statements rather than a block so the literal
      // `if (prelude) return prelude;` that seo-money-boundary.test.ts pins on
      // all eight paid handlers is still here to be read.
      if (prelude) await release(todo.map((row) => row.tag));
      if (prelude) return prelude;
      try {
        let costUsd = 0;
        let posted = 0;
        for (const batch of chunk(todo, MAX_TASKS_PER_POST)) {
          const res = await postWithRetry(
            SERP_TASK_POST_PATH,
            batch.map((row) => ({
              keyword: row.keyword,
              location_code: locationCode,
              language_code: languageCode,
              device,
              se_domain: SERP_SE_DOMAIN,
              depth,
              tag: row.tag,
            })),
            dfsCtx,
          );
          // Metered per chunk, before the next one goes out: a run that dies
          // half way still leaves what it spent on the day's ledger.
          await meter(ws, res.costUsd, CHECK_NOW_BILLING);
          costUsd += res.costUsd;
          for (const task of res.createdTasks) {
            if (!task.tag) continue;
            await pool.query(
              `update seo_rank_intents set status = 'posted', task_id = $3, post_attempted_at = now()
                where workspace_id = $1 and tag = $2 and status = 'pending'`,
              [ws, task.tag, task.id],
            );
            posted += 1;
          }
        }
        bust(ws);
        return {
          status: 'started',
          keywords: posted,
          pages: pagesForDepth(depth),
          costUsd,
          note:
            // CVL-388 S2 (rule 18): an owner's words. No "provider", no "accepted".
            // No minutes promised: prod (60 days, 2026-10-18) has too few presses to quote a time from.
            `Checking ${posted === 1 ? '1 keyword' : `${posted} keywords`} now. The new positions show here as ` +
            'they come in, usually within minutes; it can take longer when the checking service is busy. ' +
            'You can leave this page. This check is free.',
        };
      } catch (error) {
        // THE THROTTLE REFUSED BEFORE ANYTHING LEFT THIS PROCESS. Nothing was
        // sent, so nothing is metered and nothing stays claimed — and it is
        // answered as `refused`, the status the other refusals already use,
        // rather than a new word. `seoActionLine` returns null for a status it
        // does not know and the Rank card renders `seoActionLine(body) ??
        // 'Started.'`, so a new word would have printed "Started." over a
        // press that started nothing.
        if (error instanceof VendorThrottleSaturated) {
          await release(todo.map((row) => row.tag));
          return {
            status: 'refused',
            reason:
              // pp968 O3: one plain sentence (the throttle's own message names its lane and seconds).
              'Too many checks are running right now, so this one did not start and nothing was charged. ' +
              'Press Check now again in a few minutes.',
          };
        }
        await meterRefusal(ws, error, CHECK_NOW_BILLING);
        // AN ENVELOPE REFUSAL PRICED AT ZERO CREATED NOTHING, so the rows it
        // claimed go back. A TRANSPORT failure is ambiguous — a timeout can
        // land after the vendor accepted and began billing — and an envelope
        // that carried a cost was charged for, so both of those STAY claimed.
        // That is the same fence `postWithRetry` uses to decide what may be
        // reposted, read here to decide what may be un-claimed.
        const createdNothing =
          error?.fromEnvelope === true && Number(error?.envelope?.costUsd ?? 0) === 0;
        if (createdNothing) await release(todo.map((row) => row.tag));
        return actionFailureResult(ws, error, 'the rank check');
      }
    },
  };
}
