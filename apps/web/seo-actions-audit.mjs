// THE SITE AUDIT — the one handler that stopped spending at a vendor.
//
// WHY IT IS NOT IN seo-actions-paid.mjs ANY MORE. That file holds the handlers
// that can charge the customer's DataForSEO account, and every one of them is
// guarded by `seo-money-boundary.test.ts`: it must call `paidPrelude` before it
// reaches the provider, and it must meter a charged refusal. `run-audit` no
// longer reaches DataForSEO at all — the crawl runs on our own SEO Spider — so
// it has no vendor spend to gate and no vendor envelope to meter. Leaving it in
// that file would mean either weakening the guard for all eight handlers or
// keeping a dead DataForSEO call alive to satisfy it. Both are worse than
// moving one handler and saying why.
//
// WHAT IT STILL COSTS. Credits, not dollars: `packages/db/src/plans.ts` prices
// `run-audit` at 250 credits through `site-audit`, and that is unchanged. What
// disappeared is the per-page vendor charge ($0.00015/page) and the daily
// dollar ceiling that existed to bound it.
//
// WHY THE PROVIDER CHANGED AT ALL. DataForSEO's on_page is task_post plus a
// poll. There is no wire to stream on, so the audit could only ever be a
// spinner that eventually became a table. The spider streams the crawl as it
// happens — the same live view the free scan on the marketing site is built on.
//
// THE SHAPE DID NOT CHANGE. The spider's adapter emits DataForSEO's own on_page
// vocabulary, so `seo_audit_runs.summary` and `.pages` keep the field names
// `src/dashboard/seo` already renders. A field the spider cannot honestly fill
// is OMITTED there rather than sent as a plausible zero.

import {
  PUBLIC_SCAN_TENANT, hasSpiderCredentials, linkGraphOf, spiderAllNativeRows, spiderStatus,
  scoreOf, spiderAgentReadiness, startSpiderCrawl, SpiderError, templatesOf,
} from './seo-spider-client.mjs';
import { crawlExtras, crawlPages, CRAWL_MAX_PAGES, ONE_CRAWL_CONFIG_FLAG } from './seo-crawl-config.mjs'; // CVL-461 S18; CVL-872
import { readCustomRules } from './seo-actions-custom.mjs'; // the list crawl's own rules (run-list-audit)
import { readSiteAccessForCrawl } from './seo-actions-site-access.mjs';
import { crawlRulesConfig } from './seo-custom-rules.mjs';
import { checkUrlList, skippedLine } from './seo-url-list.mjs';
import { claimExclusiveHeld, claimSiteRefusal, heldElsewhereRefusal } from './seo-claim-site.mjs';
import { keepScanTicks, ticksOf } from './seo-claim-ticks.mjs';
import { flagRow, priorityRun } from './seo-recheck-first.mjs'; import { withoutCheckedAt } from './seo-audit-poll.mjs'; // S17, one line: the file's 500-line ceiling


/** The host a crawl was of, from its own start URL. Null rather than a guess:
 *  a claim copied under the wrong domain is a crawl of somebody else's site
 *  sitting in this owner's room. */
function hostOf(url) {
  if (!url) return null;
  try { return new URL(String(url)).hostname; } catch { return null; }
}

export function createAuditActions(ctx) {
  // `beforeWrite` is optional and only the OAuth callback passes it (S34): see
  // the claim's first write below. The SEO room never does.
  const { pool, bust, env, primaryRankMarket, beforeWrite } = ctx;
  /** CVL-461 S18: every door builds its crawl the same way (seo-crawl-config.mjs); no reader reads it OFF. */
  const oneConfig = async () => (ctx.isFlagOn ? ctx.isFlagOn(pool, ONE_CRAWL_CONFIG_FLAG) : false);

  /* [removed when published: a note that named a real site or a private business detail]
   *  none or something that is not a web address. */
  async function siteOrigin(ws) {
    const { rows } = await pool.query(`select site_url from workspaces where id = $1`, [ws]);
    const raw = String(rows[0]?.site_url ?? '').trim();
    if (!raw) return null;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.origin : null;
    } catch {
      return null;
    }
  }

  /**
   * THE OWNER'S RENDERING SWITCH (crawler S19), as the crawler must receive it.
   *
   * Three states, and silence is the third: `true` loads every page in a
   * browser, `false` none, and NULL — the owner never set it — leaves the
   * crawler to its own rule (two pages of each layout, and every page of a
   * layout whose pages change once their scripts run). Sending `false` for
   * NULL would look identical to the owner switching it off. The MCP door
   * (packages/db/src/spider-crawl.ts) has sent it this way since S14; this
   * door, which the room's own audit uses, sent nothing, so the owner's
   * switch-off reached the crawler from one door and not the other.
   *
   * A database that predates 0172 has no column, which is the same silence.
   */
  async function renderSwitch(ws) {
    try {
      const { rows } = await pool.query(`select seo_render from workspaces where id = $1`, [ws]);
      const value = rows[0]?.seo_render;
      return typeof value === 'boolean' ? value : null;
    } catch (err) {
      if (err?.code === '42703') return null;
      throw err;
    }
  }

  return {
    /**
     * CLAIM THE FREE SCAN — the activation moment.
     *
     * Someone typed their domain on the marketing site, watched a real crawl of
     * it, and signed up to see the rest. This is the first thing that happens
     * after they land, and it does two things:
     *
     *   1. COPIES the scan they watched into their own workspace, so the tab
     *      opens on the crawl they just saw rather than on an empty state. The
     *      scan lives under the spider's public tenant because it was started by
     *      someone with no account; this is the one cross-tenant read, made once,
     *      against an id they were shown, and the result is stored on our side so
     *      nothing afterwards reads across that line again.
     *
     *   2. STARTS THE REAL CRAWL, and does NOT charge it to their monthly
     *      allowance. `plans.ts` gives Free one site audit a month. Spending it
     *      on the activation moment walls a brand-new account in its first
     *      minute, at the exact point they are most engaged — so the row is
     *      written with `counts_against_quota = false`.
     *
     * IDEMPOTENT BY INDEX, not by check-then-write: a unique index on
     * (workspace_id, claimed_scan_id) means a double-submit or a refreshed tab
     * cannot mint a second free crawl, whatever the race.
     */
    async 'claim-scan'(ws, body, caller) {
      const scanId = String(body?.scan_id ?? body?.scanId ?? '').trim();
      if (!scanId) return { status: 'refused', reason: 'No scan was named, so nothing was claimed.' };
      const ticks = ticksOf(body); // CVL-603 (0535): the free scan's ticks travel with the claim (seo-claim-ticks.mjs)
      const keepTicks = (issues) => keepScanTicks(pool, { ws, scanId, ticks, issues, caller });
      if (!hasSpiderCredentials(env)) {
        return {
          status: 'refused',
          reason: 'The crawler is not configured on this deployment, so the scan could not be claimed.',
        };
      }

      // Already claimed here? Say so plainly and do not start a second crawl.
      const { rows: existing } = await pool.query(
        `select id from seo_audit_runs where workspace_id = $1 and claimed_scan_id = $2`,
        [ws, scanId],
      );
      if (existing[0]) return { status: 'already_claimed', scanId, ...(await keepTicks(null)) };
      if (await claimExclusiveHeld(ctx.isFlagOn ?? flagRow, pool, { scanId, ws, userId: caller?.userId ?? null })) return heldElsewhereRefusal(scanId); // CVL-567 (seo-claim-site.mjs)
      let summary = null;
      let pages = null;
      try {
        // The crawler's own words (S7), like every other read of a crawl. The
        // scan is read across the public tenant line exactly once, here, and
        // copied into the owner's workspace so nothing afterwards reads across
        // it again.
        const status = await spiderStatus(env, { ws: PUBLIC_SCAN_TENANT, runId: scanId });
        const progress = status?.run?.status;
        // 'done' is the crawler's own word for a finished run.
        if (progress !== 'done' && progress !== 'completed' && progress !== 'finished') {
          // A scan still running is not a scan to copy. Nothing is stored, and
          // the caller is told which of the two things is true rather than being
          // handed an empty audit.
          return { status: 'not_ready', scanId, reason: 'That scan has not finished yet.' };
        }
        // NOT CAUGHT. A row read that failed used to become an audit stored
        // `done` with no pages — "the crawl finished and returned no per-page
        // results", which is our transport weather printed as a fact about
        // their site. It refuses the claim instead, and the owner can press
        // again.
        const native = await spiderAllNativeRows(env, { ws: PUBLIC_SCAN_TENANT, runId: scanId });
        pages = native.rows; // S50: a claimed scan keeps its rows here (copied once; its run is under the public tenant).
        // THE WHOLE CONTRACT, not half of it. This is the second writer of
        // `native-1`, and it was keeping only the rows — so a claimed scan
        // opened the same room with the site block silently absent and no
        // row count on the summary.
        summary = {
          contract: 'native-1',
          run: status?.run ?? null,
          documents: status?.documents ?? null,
          rows: status?.pageCount ?? null,
          rowsStored: native.rows.length,
          truncated: native.truncated,
          site: native.site ?? [],
          issues: Array.isArray(status?.issues) ? status.issues : [],
          // THE LINK GRAPH TOO (S37). This is the second writer of
          // `native-1`, and the first one keeping only half the contract is
          // exactly how a claimed scan opened the same room with a block
          // silently absent. Four fields by name, never the analysis blob.
          links: linkGraphOf(status?.analysis),
          // S18 — and the templates, through the same extractor the poll uses.
          templates: templatesOf(status?.analysis),
          // Crawler S21: the score, kept whole by name, as the poll keeps it.
          score: scoreOf(status),
          // Crawler S38: the agent level, as the poll keeps it.
          agentReadiness: withoutCheckedAt(await spiderAgentReadiness(env, { ws: PUBLIC_SCAN_TENANT, runId: scanId }), await (ctx.isFlagOn ?? flagRow)(pool, 'seo_site_probe_cache')), // S17
        };
      } catch (error) {
        return {
          status: 'not_found',
          scanId,
          reason:
            error instanceof SpiderError
              ? `That scan could not be read back: ${error.message}.`
              : 'That scan could not be read back.',
        };
      }

      // The site the scan was of, from the run row the crawler keeps —
      // `startUrl`, camelCase, because that is what its serialiser writes.
      const startUrl = summary?.run?.startUrl ?? summary?.run?.url ?? null;
      const target = hostOf(startUrl);

      // [removed when published: a note that named a real site or a private business detail]
      // `caller` is the role gate's verified account; the callback passes none.
      const wrongSite = await claimSiteRefusal(pool, { ws, scanUrl: startUrl, userId: caller?.userId ?? null });
      if (wrongSite) return { ...wrongSite, scanId };

      // S34 — A CALLER ON A CLOCK. The OAuth callback claims under a time
      // budget, and staging has no after-response work, so a claim it stopped
      // waiting for could freeze between the copy and the follow-up crawl —
      // and the room's later claim would find the copy and start nothing.
      // Asked here, before the first write: a caller that has stopped waiting
      // gets nothing written at all, and the room's own claim later does the
      // whole claim. A caller still waiting is committed to wait to the end.
      if (beforeWrite && !beforeWrite()) return { status: 'timed_out', scanId };

      // [removed when published: a note that named a real site or a private business detail]
      //
      // THE INDEX IS THE GUARD, not the lookup above (S34). Two claimers can
      // now run for one signup — the OAuth callback, whose claim may outlive
      // its time budget, and this tab's own first-load claim — and both can
      // pass the lookup before either writes. A copy the unique index refused
      // means another claim got here first, so it must not start a second free
      // crawl: `returning id` says which of the two happened.
      const { rows: copied } = await pool.query(
        `insert into seo_audit_runs
           (workspace_id, task_id, status, cost_usd, provider, source,
            counts_against_quota, claimed_scan_id, summary, pages, finished_at)
         values ($1, $2, 'done', 0, 'spider', 'free-scan', false, $2, $3::jsonb, $4::jsonb, now())
         on conflict do nothing
         returning id`,
        [ws, scanId, JSON.stringify(summary ?? {}), JSON.stringify(pages ?? [])],
      );
      if (!copied?.[0]) return { status: 'already_claimed', scanId, ...(await keepTicks(null)) };
      const ticked = await keepTicks(summary?.issues);

      // 2. The real crawl. On the house — see the header of this handler. S18 (seo_one_crawl_config): the crawl the
      // [removed when published: a note that named a real site or a private business detail]
      // CVL-872: the free crawl once per workspace (`earlier`); S4c: no site on record takes the scan's (the weekly crawl); `tagless`: nothing arrived yet.
      if (target) await pool.query(`update workspaces set site_url = $2 where id = $1 and coalesce(btrim(site_url), '') = ''`, [ws, `https://${target}`]);
      const { rows: [{ earlier, tagless } = {}] } = await pool.query(`select exists (select 1 from seo_audit_runs where workspace_id = $1 and source = 'free-scan' and claimed_scan_id is distinct from $2) as earlier, not exists (select 1 from events_v2 where workspace_id = $1) as tagless`, [ws, scanId]);
      let runId = null;
      let refusedWhy = null;
      // CVL-872 (Q-872cap = 1): the free first crawl, on the house and once per workspace, reads one crawl's cap (5,000 in
      // 8 h); never held by the big-crawl cap (Q-872-big3 a1), but counted in it. Later crawls read the site's number, else the default.
      const claimPages = CRAWL_MAX_PAGES;
      if (target && !earlier) {
        try {
          const same = await oneConfig();
          const url = same ? (await siteOrigin(ws)) ?? `https://${target}` : `https://${target}`;
          const extras = same ? await crawlExtras(pool, env, ws, url, claimPages, { readRules: readCustomRules }) : null;
          if (extras?.refused) throw Object.assign(new Error('refused'), { why: extras.refused });
          ({ runId } = await startSpiderCrawl(env, {
            ws,
            url,
            maxPages: claimPages,
            seoRender: await renderSwitch(ws),
            ...(extras ? { rules: extras.rules, gscSeeds: extras.gsc.seeds, ...(extras.access.login ? { login: extras.access.login } : {}) } : {}),
          }));
          await pool.query(
            `insert into seo_audit_runs
               (workspace_id, task_id, status, cost_usd, provider, source, counts_against_quota)
             values ($1, $2, 'posted', 0, 'spider', 'app', false)`,
            [ws, runId],
          );
        } catch (error) {
          refusedWhy = error?.why ?? null;
          // The copy succeeded and the follow-up crawl did not. Say exactly
          // that: the scan they watched is in front of them either way, and
          // claiming otherwise would be the first thing we got wrong.
          bust(ws);
          return {
            status: 'claimed',
            scanId,
            ...ticked,
            crawlStarted: false,
            // S18: a saved login that could not be sent says so (a crawl without it would audit the login page).
            note: refusedWhy ? `Your scan is here. The full crawl was not started: ${refusedWhy}`
              : 'Your scan is here. The full crawl could not be started just now — run one from this tab.',
          };
        }
      }

      bust(ws);
      return {
        status: 'claimed',
        scanId,
        ...ticked,
        crawlStarted: Boolean(runId),
        tagless, // CVL-872 S4c: the SEO room's tag step (CrawlKeep.jsx)
        taskId: runId,
        maxCrawlPages: runId ? claimPages : null,
        note: runId
          ? `Your scan is here, and a crawl of up to ${claimPages.toLocaleString('en-US')} pages of your site is running. It does not count toward your 5,000 pages this month.`
          : 'Your scan is here.',
      };
    },

    async 'run-audit'(ws, body, caller = null) { // caller: the verified account (the room press); the cron sends none
      // THE SITE IS THE WORKSPACE'S OWN, from its record. This used to read the
      // rank-tracking market — a DataForSEO setting — so a site with no rank
      // targets could not be crawled at all, and the tab said "no targets"
      // about a crawl that needs none. Measured 2026-09-01: zero spider runs
      // from the app on production. The market is kept only as the fallback
      // for a workspace whose record carries no address.
      const site = await siteOrigin(ws);
      const target = site ? null : await primaryRankMarket(ws);
      if (!site && !target) {
        return {
          status: 'refused',
          reason: 'This workspace has no site address on record, so there is nothing to crawl. Set it in Settings first.',
        };
      }
      const crawlUrl = site ?? `https://${target.target_domain}`;
      // S18: unasked, the saved cap (with seo_one_crawl_config), else 50 as before.
      const maxPages = await crawlPages(pool, ws, { asked: body?.max_crawl_pages, doorDefault: 50, oneConfig: await oneConfig() });
      { const g = await import('./seo-crawl-guard.mjs'); const no = (await g.crawlRunningRefusal(pool, ws)) ?? (await g.bigCrawlRefusal(pool, env, maxPages)); if (no) return no; } // one at a time; CVL-872 big-crawl cap (file at its 500-line ceiling)
      // FAIL CLOSED, and say which half is missing in a sentence rather than a
      // code. This is the shape `paidPrelude` used for absent credentials, kept
      // because the failure it describes is the same one: nothing was measured,
      // and the stored data above still reads normally.
      if (!hasSpiderCredentials(env)) {
        return {
          status: 'refused',
          reason:
            'The crawler is not configured on this deployment, so nothing was crawled. '
            + 'The stored audit above still reads normally.',
        };
      }

      // S25/S28/S20 — the custom rules that still pass, the robots/rewrite rules and the login, and the Search
      // Console seeds (seo-crawl-config.mjs crawlExtras: the one builder every door uses since S18). A saved
      // login that cannot be sent stops the crawl here: without it the crawler would audit the login page.
      const extras = await crawlExtras(pool, env, ws, crawlUrl, maxPages, { readRules: readCustomRules });
      if (extras.refused) return { status: 'refused', reason: extras.refused };
      const { custom, access, gsc } = extras;

      try {
        const { runId } = await startSpiderCrawl(env, {
          ws,
          url: crawlUrl,
          maxPages,
          rules: extras.rules,
          seoRender: await renderSwitch(ws),
          gscSeeds: gsc.seeds, priorityRun: await priorityRun(ctx, pool, ws), verifiedOwner: gsc.verified === true, checkFresh: body?.check_fresh === true && await (ctx.isFlagOn ?? flagRow)(pool, 'seo_site_probe_cache'), // S19: last problems first; S43: faster pace; S17: Check now, only once the crawler reads checkFresh (default off)
          // In the request and nowhere else: not stored, not logged, not returned. The crawler holds it for this run only.
          ...(access.login ? { login: access.login } : {}),
        });

        // `task_id` holds a spider run id now. The column keeps its name because
        // its JOB is unchanged — it is the handle the read route polls with, and
        // it is still the crash-recovery story: a lost reply is never reposted,
        // the row waits.
        await pool.query( // CVL-482 1.13. Deploy gate: requested_by is migration 0466; named only for a person's crawl
          `insert into seo_audit_runs
             (workspace_id, task_id, status, cost_usd, provider, source${caller?.userId ? ', requested_by' : ''})
           values ($1, $2, 'posted', 0, 'spider', 'app'${caller?.userId ? ", 'user'" : ''})`,
          [ws, runId],
        );
        bust(ws);
        return {
          status: 'started',
          taskId: runId,
          maxCrawlPages: maxPages,
          costUsd: 0,
          gscSeeds: gsc.seeds.length,
          note: 'The crawl is running now. This tab follows it and fills in as pages land.'
            + (access.login
              ? ' It logs in to the site first; if the login does not work, the crawl says so and reads nothing.'
              : '')
            + (gsc.seeds.length > 0
              ? ` It also opens the ${gsc.seeds.length} page${gsc.seeds.length === 1 ? '' : 's'} Search Console`
                + ' shows most often, so a page nothing links to is still found.'
              : '')
            + (custom.count > 0
              ? ` It runs your ${custom.count} custom rule${custom.count === 1 ? '' : 's'}.`
              : '')
            + (custom.skipped.length > 0
              ? ` Left out because the crawler would refuse ${custom.skipped.length === 1 ? 'it' : 'them'}: `
                + `${custom.skipped.join(', ')}.`
              : ''),
        };
      } catch (error) {
        // NOTHING TO METER. A vendor refusal could still be billed, which is why
        // the paid handlers call `meterRefusal`; a first-party crawler that
        // refused charged nobody, so inventing a ledger line here would put a
        // cost on the owner's day that never happened.
        return {
          status: 'refused',
          reason:
            error instanceof SpiderError
              ? `The crawler did not accept the crawl: ${error.message}. Nothing was measured.`
              : 'The crawl could not be started, and nothing was measured.',
        };
      }
    },

    /**
     * S26 — CRAWL A LIST OF ADDRESSES, AND NOTHING ELSE.
     *
     * The crawler opens exactly the addresses on the list, audits each one
     * fully, and follows no link, redirect target, canonical or sitemap; its
     * test proves every listed address gets a page row and no other one does.
     * This handler owns the other half: the list is checked HERE, at the
     * boundary, by the same check the room's form ran (checkUrlList in
     * seo-url-list.mjs, given the array the form sent) —
     * [removed when published: a note that named a real site or a private business detail]
     * once — and the crawler's start route then puts every address through the
     * scan lane's SSRF guard.
     *
     * THE RUN IS RECORDED IN THE ROW THE TAB ALREADY POLLS, with
     * `source = 'list'` (0199). That is the marker S27 reads — a list crawl
     * never alerts and is never a change-alert baseline — and the one every
     * reader of "the newest crawl of the site" skips, so five listed pages
     * never stand in for the site. The crawler marks the run too (the list on
     * its config, copied by the poll into `summary.run`); ours exists from the
     * moment the row is written, before any poll.
     *
     * NO FALLBACK TO THE RANK MARKET, unlike `run-audit`: the list is checked
     * against the site on record, and a market's domain is a vendor setting,
     * not the owner's statement of which site is theirs.
     */
    async 'run-list-audit'(ws, body) {
      const site = await siteOrigin(ws);
      if (!Array.isArray(body?.urls) || body.urls.some((u) => typeof u !== 'string')) {
        return { status: 'refused', reason: 'No list of addresses was sent, so nothing was crawled.' };
      }
      const list = checkUrlList(body.urls, site);
      if (!list.ok) {
        return { status: 'refused', reason: list.reason ?? 'The list is empty, so nothing was crawled.' };
      }
      { const running = await (await import('./seo-crawl-guard.mjs')).crawlRunningRefusal(pool, ws); if (running) return running; } // S6: one crawl at a time
      if (!hasSpiderCredentials(env)) {
        return {
          status: 'refused',
          reason: 'The crawler is not configured on this deployment, so nothing was crawled.',
        };
      }
      // S25 — the owner's custom rules ride a list crawl too: "every listed
      // URL fully audited" includes the values they asked to collect.
      const custom = crawlRulesConfig((await readCustomRules(pool, ws)) ?? []);
      // S28 — A LIST CRAWL OF A LOGGED-IN SITE LOGS IN, under the same rules
      // as run-audit: the saved login (or a refusal, never a crawl without
      // it), the robots.txt and the rewrite rules. Listed pages behind the
      // login would otherwise be audited as the login page.
      const access = await readSiteAccessForCrawl(pool, ws, site);
      if (access.state === 'refused') return { status: 'refused', reason: access.reason };
      try {
        const { runId } = await startSpiderCrawl(env, {
          ws,
          url: site,
          maxPages: list.urls.length,
          rules: { ...custom.config, ...access.config },
          listUrls: list.urls,
          seoRender: await renderSwitch(ws),
          // In the request and nowhere else (see run-audit).
          ...(access.login ? { login: access.login } : {}),
        });
        // source = 'list' (0199): every reader that takes the newest crawl as
        // the state of the SITE skips it from the moment it is written, before
        // the poll has copied the crawler's own marker into the summary. The pages ride the row (CVL-388 #1465).
        await pool.query(
          `insert into seo_audit_runs
             (workspace_id, task_id, status, cost_usd, provider, source, summary)
           values ($1, $2, 'posted', 0, 'spider', 'list', $3::jsonb)`,
          [ws, runId, JSON.stringify({ run: { config: { listUrls: list.urls } } })],
        );
        bust(ws);
        const n = list.urls.length;
        const leftOut = skippedLine(list);
        return {
          status: 'started',
          taskId: runId,
          maxCrawlPages: n,
          costUsd: 0,
          note: `The crawl is running now: the ${n.toLocaleString()} ${n === 1 ? 'address' : 'addresses'} on your `
            + 'list, and no link on them. This tab follows it.'
            + (access.login ? ' It logs in to the site first; if the login does not work, the crawl says so and reads nothing.' : '')
            + (leftOut ? ` ${leftOut}.` : ''),
        };
      } catch (error) {
        // Nothing recorded: nothing was measured (see run-audit's catch).
        return {
          status: 'refused',
          reason:
            error instanceof SpiderError
              ? `The crawler did not accept the crawl: ${error.message}. Nothing was measured.`
              : 'The crawl could not be started, and nothing was measured.',
        };
      }
    },
  };
}
