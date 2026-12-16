/**
 * page-types — the page type store's job (Page types epic PT5 + PT7; migrations 0311, 0314).
 *
 *   npm run page-types
 *
 * A Railway cron (scripts/railway-fleet.mjs), every five minutes. Each pass takes, per workspace,
 * the newest finished site crawl nobody has typed yet (packages/db/src/page-types/job.ts
 * pendingCrawls), reads its rows from our own crawler, types every page with rules v2 and writes
 * page_types. It records the pass in `job_runs` every time, one with nothing to do included, so
 * cron-health can tell "never ran" from "runs and fails".
 *
 * PT7, THE SECOND READING: with TYPESAFE_API_KEY set, each page the rules did not settle is asked
 * one closed question (the metered client's boundAskClosed, 2 s timeout, 6 at a time). Every call — failed ones included — is
 * one vendor_calls row under feature `page-types`, BILLED TO CONVERTLYFT (0314): recorded against
 * the workspace, never charged to its credits, not in its daily valve. Without the key the job is
 * rules only, as in PT5, and says so once per pass.
 *
 * PT11: after it types a site crawl, it sends the most visited addresses no crawl has read to the
 * crawler as one list crawl (packages/db/src/page-types/visited-crawl.ts), at most once per address a
 * week, and types that list crawl on a later pass when it lands. That crawl is free to the customer
 * (no per-page credits for a list crawl, no model calls asked of the crawler).
 *
 * YOUR SITE'S TYPE (PT27, packages/db/src/page-types/site-type.ts): after each typed crawl, and for every
 * site whose page-type mix moved since (an owner's corrections move it between crawls), the site's
 * type — shop, service, lead_gen, saas or content — is read from the mix at no cost. Only an unclear
 * mix asks one site-level question through the same metered client, billed to Convertlyft under
 * feature `site-type`, and only once per material change of the mix (`site_type_asked`).
 * PT25, FORMS: after a SITE crawl is typed, each distinct form it found gets a purpose (newsletter, lead,
 * contact, signup, login, checkout, search, other) — one closed question per form not seen before, through
 * the same metered client, every call a vendor_calls row under feature `form-purpose` billed to
 * Convertlyft (packages/db/src/page-types/form-store.ts). An unchanged re-crawl asks 0 forms.
 * [removed when published: a note that named a real site or a private business detail]
 * (packages/db/src/event-meaning-store.ts meaningsPass) and gives each key a meaning — conversion, intent
 * step, engagement, noise — asking one closed question per key not asked before (its name and property
 * NAMES only, never a value) through the same metered client, every call a vendor_calls row under feature
 * `event-meaning` billed to Convertlyft. An unchanged key is never asked again.
 *
 * YOUR RULES (PT9): a page a crawl finds that one of the owner's rules matches is taken by it
 * (`by_rule`). Each pass also records the correction rate over the last 30 days, every site together
 * (`reviewed_30d` estimates a person or their rule acted on, `corrected_30d` of them changed type,
 * `overruled_platform_30d`): read in Admin → Jobs; per type with `npm run page-types:corrections`.
 */
import { boundAskClosed } from '../apps/connect-server/lib/jev';
import { recordVendorCall } from '../apps/web/vendor-calls.mjs';
import { openDriver } from '../packages/db/src/driver';
import { deployedSha, recordJobRun } from '../packages/db/src/job-runs';
import { hasSpider } from '../packages/db/src/spider-crawl';
import type { AskPageType } from '../packages/db/src/page-types/classify';
import { refreshSiteTypes, type AskSiteType } from '../packages/db/src/page-types/site-type';
import type { AskFormPurpose } from '../packages/db/src/page-types/forms';
import type { AskEventMeaning } from '../packages/db/src/event-meaning';
import { meaningsPass } from '../packages/db/src/event-meaning-job';
import { pendingCrawls, typeCrawl } from '../packages/db/src/page-types/job';
import { isFlagOn } from '../packages/db/src/runtime-flags';
import { sweepTagForms } from '../packages/db/src/page-types/tag-form-sweep';
import { queueVisitedCrawl } from '../packages/db/src/page-types/visited-crawl';
import { VISITED_UNSORTED_SQL } from '../apps/web/page-types-sql.mjs';
import { zoned } from '../apps/web/report-tz-sql.mjs';
import { getReportTimezone } from '../packages/db/src/workspace-timezone';
// @ts-expect-error — plain ESM JavaScript, no types: the SEO room's own list-crawl door (as seo-google-facts.ts does).
import { startSpiderCrawl } from '../apps/web/seo-spider-client.mjs';
// @ts-expect-error — same: the saved robots.txt and rewrite rules, checked, in the crawler's shape.
import { stagingConfig } from '../apps/web/seo-site-access.mjs';
import { correctionRate } from '../packages/db/src/page-types/owner-rules';
import { insightsAfterCrawl } from './insight/after-crawl';

const JOB = 'page-types';

if (!process.env.DATABASE_URL) {
  console.error('page-types: DATABASE_URL is required');
  process.exit(1);
}

const env = process.env as Record<string, string | undefined>;
const sha = env.RAILWAY_GIT_COMMIT_SHA?.trim() || deployedSha();
const driver = await openDriver();
const counts = { waiting: 0, typed: 0, busy: 0, failed: 0, pages: 0, estimated: 0, not_sorted: 0, needs_you: 0, asked: 0, agreed: 0, cost_usd: 0, visited_asked: 0, visited_failed: 0,
  by_rule: 0, reviewed_30d: 0, corrected_30d: 0, overruled_platform_30d: 0, site_types_read: 0, site_type_asked: 0, site_type_failed: 0,
  forms: 0, forms_asked: 0, forms_cost_usd: 0, forms_failed: 0, tag_forms_asked: 0, tag_forms_needs_you: 0,
  event_workspaces: 0, event_keys: 0, events_asked: 0, events_cost_usd: 0, events_failed: 0,
  insights_after_crawl: 0, insights_after_crawl_failed: 0 };

/** The second reading, through the metered client: each page's own onCall (never the global lastSkip). */
const SECOND_READING_TIMEOUT_MS = 2_000;
const bound = env.TYPESAFE_API_KEY?.trim() ? boundAskClosed({ env, timeoutMs: SECOND_READING_TIMEOUT_MS }) : undefined;
const ask: AskPageType | undefined = bound;
/** PT27: the site's type's one question, through the same metered client. */
const askSite: AskSiteType | undefined = bound;
const askForm: AskFormPurpose | undefined = bound;
/** PT26: what the site's own events mean, through the same metered client. */
const askEvent: AskEventMeaning | undefined = bound;
if (!ask) console.log('page-types: TYPESAFE_API_KEY is not set — rules only, no second reading this pass');
let crashed: string | null = null;

try {
  if (!hasSpider(env)) throw new Error('SEO_SPIDER_BASE_URL and SEO_SPIDER_CRAWLER_TOKEN are required');
  const waiting = await pendingCrawls(driver);
  counts.waiting = waiting.length;
  // CVL-444 S34: the crawler's page-type tree first, behind the runtime flag (S51), read once per pass. Default OFF.
  const treeFirst = await isFlagOn(driver, 'page_types_tree_first');
  for (const { workspaceId, runId, kind } of waiting) {
    try {
      const out = await typeCrawl(driver, env, workspaceId, runId, {
        ask,
        askSite,
        recordCall: (call) => recordVendorCall(driver, call),
        forms: kind === 'site',
        askForm,
        treeFirst,
      });
      if (!out.claimed) { counts.busy += 1; continue; }
      counts.typed += 1;
      counts.pages += out.pages;
      counts.estimated += out.estimated;
      counts.not_sorted += out.notSorted;
      counts.needs_you += out.needsYou;
      counts.asked += out.asked;
      counts.agreed += out.agreed;
      counts.cost_usd += out.costUsd;
      counts.by_rule += out.byRule;
      if (out.siteTypeAsked < 0) counts.site_type_failed += 1;
      else counts.site_type_asked += out.siteTypeAsked;
      if (out.forms) {
        counts.forms += out.forms.forms;
        counts.forms_asked += out.forms.asked;
        counts.forms_cost_usd += out.forms.costUsd;
      } else if (kind === 'site') counts.forms_failed += 1;
      // After a crawl of the whole site, the visited addresses it did not read (PT11). A failure here
      // is counted and logged; the crawl it follows stays typed.
      if (kind === 'site') {
        try {
          // K2: the site's report days, the zone a literal so the day bounds stay index conditions.
          const unsortedSql = zoned(VISITED_UNSORTED_SQL, await getReportTimezone(driver, workspaceId));
          const asked = await queueVisitedCrawl(driver, env, workspaceId, { unsortedSql, startList: startSpiderCrawl, siteRules: stagingConfig });
          counts.visited_asked += asked.queued;
        } catch (error) {
          counts.visited_failed += 1;
          console.error(`page-types: visited addresses for ${workspaceId}: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
        }
      }
    } catch (error) {
      // One crawl the crawler would not hand back fails that crawl, not the pass: the next is typed.
      counts.failed += 1;
      console.error(`page-types: ${workspaceId} ${runId}: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
    }
  }
  // PT27: every other site whose mix moved since its type was read (owner corrections between crawls).
  try {
    const sites = await refreshSiteTypes(driver, { ask: askSite, recordCall: (call) => recordVendorCall(driver, call) });
    counts.site_types_read += sites.read;
    counts.site_type_asked += sites.asked;
  } catch (error) {
    counts.site_type_failed += 1;
    console.error(`page-types: site types: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
  }
  // PT26: what the site's own events mean. Its own failure is counted, never the pass's.
  try {
    const ev = await meaningsPass(driver, { ask: askEvent, recordCall: (call) => recordVendorCall(driver, call) });
    counts.event_workspaces += ev.workspaces;
    counts.event_keys += ev.keys;
    counts.events_asked += ev.asked;
    counts.events_cost_usd += ev.costUsd;
    counts.events_failed += ev.failed;
  } catch (error) {
    counts.events_failed += 1;
    console.error(`page-types: event meanings: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
  }
  // Forms S2: the forms the tag found that the rules could not name, asked once (form-purpose, billed to Convertlyft).
  try {
    const tf = await sweepTagForms(driver, { ask: askForm, recordCall: (call) => recordVendorCall(driver, call) });
    counts.tag_forms_asked += tf.asked;
    counts.tag_forms_needs_you += tf.needsYou;
    counts.forms_cost_usd += tf.costUsd;
  } catch (error) {
    counts.forms_failed += 1;
    console.error(`page-types: tag forms: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
  }
  for (const r of await correctionRate(driver, { days: 30 })) {
    counts.reviewed_30d += r.reviewed;
    counts.corrected_30d += r.corrected;
    counts.overruled_platform_30d += r.overruledPlatform;
  }
  // CVL-530 (runtime flag insights_on_crawl_done, default OFF), LAST, so page types go first: each site whose crawl just
  // finished gets its new findings and to-dos now (scripts/insight/after-crawl.ts: each site claimed, ≤3 sites, none
  // started after 2 min, one given up on at 90 s). Never fails the pass.
  try {
    const ins = await insightsAfterCrawl(driver);
    counts.insights_after_crawl += ins.ran.length;
    counts.insights_after_crawl_failed += ins.failed.length;
  } catch (error) {
    counts.insights_after_crawl_failed += 1;
    console.error(`page-types: insights after crawl: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
  }
} catch (error) {
  crashed = error instanceof Error ? error.message : String(error);
} finally {
  await recordJobRun(driver, {
    job: JOB,
    outcome: crashed || counts.failed > 0 ? 'failed' : 'ok',
    counts,
    deployedSha: sha,
    detail: crashed,
  }).catch((error: unknown) => {
    console.error(`page-types: could not record the run marker: ${String(error).slice(0, 200)}`);
  });
  // CVL-530: a site the insights step gave up on may still hold a connection; the marker is written, so the pass ends
  // within its tick rather than waiting for it (the exit below closes it).
  await Promise.race([driver.close(), new Promise<void>((resolve) => setTimeout(resolve, 5_000).unref())]);
}

console.log(
  crashed
    ? `page-types: FAILED — ${crashed.slice(0, 300)}`
    : `page-types: ${counts.waiting} crawl(s) waiting; ${counts.typed} typed (${counts.pages} pages: ${counts.estimated} estimated, `
      + `${counts.needs_you} needs you, ${counts.not_sorted} not sorted yet; ${counts.asked} asked, ${counts.agreed} agreed, `
      + `$${counts.cost_usd.toFixed(6)}), ${counts.busy} held by another pass, ${counts.failed} failed; `
      + `${counts.visited_asked} visited address(es) sent to the crawler, ${counts.visited_failed} refused; `
      + `${counts.site_types_read} site type(s) read, ${counts.site_type_asked} asked, ${counts.site_type_failed} failed; `
      + `${counts.forms} form(s), ${counts.forms_asked} asked ($${counts.forms_cost_usd.toFixed(6)}), ${counts.forms_failed} forms step(s) failed; `
      + `${counts.event_keys} event key(s) in ${counts.event_workspaces} site(s), ${counts.events_asked} asked ($${counts.events_cost_usd.toFixed(6)}), ${counts.events_failed} failed; `
      + `insights after a crawl: ${counts.insights_after_crawl} site(s) checked, ${counts.insights_after_crawl_failed} failed`,
);
process.exit(crashed ? 1 : 0);
