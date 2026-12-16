/**
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Once a day it photographs each workspace's busiest pages at the two fixed
 * viewports and writes the PNGs into the PRIVATE `screenshots` bucket, then
 * records what happened in the `screenshots` table. The dashboard never talks
 * to storage: it asks the auth-gated /api/reports/heatmap for a short-lived
 * signed URL.
 *
 * [removed when published: a note that named a real site or a private business detail]
 *     npm run --silent capture >> /var/log/cvl-capture.log 2>&1
 *
 * [removed when published: a note that named a real site or a private business detail]
 * rather than written into the crontab, so `crontab -l` carries no credential.
 * [removed when published: a note that named a real site or a private business detail]
 *
 * vite-node rather than bare `node`: packages/db is TypeScript with
 * extensionless relative imports, which Node's ESM resolver cannot follow.
 *
 * THE CRON CALLS THE PACKAGE SCRIPT, and both runtimes it needs — `vite-node`
 * and `playwright` — are pinned entries in `dependencies`, not devDependencies
 * and not transitive ones. As a devDependency Playwright would be deleted by
 * `npm ci --omit=dev` on the server and the failure would be invisible to the
 * customer: no capture is ever written, so the panel goes on promising a
 * capture within 24h forever. Declared this way, a missing runtime is a
 * non-zero exit with the import error in /var/log/cvl-capture.log.
 *
 * The service-role key is a SERVER-side credential in both places that hold
 * [removed when published: a note that named a real site or a private business detail]
 * environment to sign reads. It has no NEXT_PUBLIC_ form and never reaches a
 * browser. The public workspace key writes events and nothing else, and never
 * touches storage.
 *
 * Honesty guard, both halves: if the BROWSER cannot start, the run aborts
 * before touching a single metadata row; if STORAGE refuses the upload, that
 * job is counted as ours and the page's failure streak is left alone.
 * Recording per-page failures for a fault on our side would, after three
 * nights, tell every customer their site is unreachable or blocking robots — a
 * confident accusation about someone else's server for a missing Chromium or
 * an expired service-role key on ours. Either kind of our-side failure exits
 * non-zero, including a partial one: it changes nothing on any dashboard, so
 * the exit code is the only place it can surface.
 *
 * Arguments:
 *   --dry-run   print the plan (and the workspaces skipped) and exit without
 *               starting a browser or writing anything. This is how you verify
 *               a fresh install.
 *
 * DATABASE_URL is REQUIRED and deliberately unguessed: `openDriver` silently
 * falls back to a local pglite directory without it, which on a server means a
 * job that reports success every night into a database nobody reads.
 */
import { JOB_HEATMAP_SWEEP, recordJobRun } from '../packages/db/src/job-runs';
import { guardNavigations, guardedGoto, landedRefusal } from './lib/capture-guard';
import { launchGuarded } from './lib/guard-proxy';
import { openDriver } from '../packages/db/src/driver';
import {
  CAPTURE_BUCKET,
  CAPTURE_LOOKBACK_DAYS,
  CAPTURE_TIMEOUT_MS,
  recordCaptureFailure,
  recordCaptureSuccess,
  type CaptureJob,
} from '../packages/db/src/heatmap';
// Planning split out of heatmap.ts in CVL-317 — see that file's header.
import {
  HEATMAP_TOP_PATHS,
  deleteCaptureRows,
  dropUnresolvedHosts,
  nightMarker,
  planCaptures,
  planningCrashedMarker,
  planOrphanedCaptures,
  type OrphanedCapture,
} from '../packages/db/src/heatmap-plan';
import type { Page } from 'playwright';
import { lookup } from 'node:dns/promises';

const dryRun = process.argv.slice(2).includes('--dry-run');

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    console.error(`heatmap-capture: ${name} is required`);
    process.exit(1);
  }
  return value;
}

requireEnv('DATABASE_URL'); // read by openDriver; asserted here so it is loud
const supabaseUrl = dryRun ? '' : requireEnv('SUPABASE_URL').replace(/\/$/, '');
const serviceRoleKey = dryRun ? '' : requireEnv('SUPABASE_SERVICE_ROLE_KEY');

/** Upsert one PNG into the private bucket over the Storage REST API. */
/**
 * CVL-102. Remove one object from the private bucket.
 *
 * A 404 counts as done: the row and the object can disagree — an upload that
 * failed after the row was written leaves a row with a `storage_path` pointing
 * at nothing — and refusing to delete the row because its object is already
 * gone would keep the orphan forever, which is the bug.
 */
async function removeObject(storagePath: string): Promise<void> {
  const res = await fetch(`${supabaseUrl}/storage/v1/object/${CAPTURE_BUCKET}/${storagePath}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${serviceRoleKey}` },
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`storage delete ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
}

async function upload(storagePath: string, png: Buffer): Promise<void> {
  const res = await fetch(`${supabaseUrl}/storage/v1/object/${CAPTURE_BUCKET}/${storagePath}`, {
    method: 'POST',
    headers: {
      'content-type': 'image/png',
      // Same key, replaced in place: one capture per (workspace, path, device).
      'x-upsert': 'true',
      apikey: serviceRoleKey,
      authorization: `Bearer ${serviceRoleKey}`,
    },
    body: new Uint8Array(png),
  });
  if (!res.ok) {
    // OURS, not the customer's. An expired or rotated service-role key and a
    // Supabase 5xx both land here, and both would otherwise be charged to the
    // page's failure streak — three runs later every path of every workspace
    // would be telling its owner their site is unreachable or blocking robots.
    // Tagged at the throw, because only here is the cause known.
    throw Object.assign(
      new Error(`storage upload ${res.status}: ${(await res.text()).slice(0, 200)}`),
      { ourFault: true },
    );
  }
}

const since = new Date(Date.now() - CAPTURE_LOOKBACK_DAYS * 86_400_000).toISOString();
const driver = await openDriver();

try {
  // 2026-10-17 03:35Z: planning threw (a statement timeout) and the run died with NO marker, so the
  // night read as "never ran". Now it writes a failed one first (recordJobRun also posts the failure
  // to platform_errors, which the ops alerter reports on its next tick), then ends the run.
  let plan: Awaited<ReturnType<typeof planCaptures>>;
  try {
    plan = await planCaptures(driver, { since, topPaths: HEATMAP_TOP_PATHS });
  } catch (error) {
    if (!dryRun) {
      await recordJobRun(driver, { job: JOB_HEATMAP_SWEEP, ...planningCrashedMarker(error) }).catch((e: unknown) => {
        console.error(`heatmap-capture: could not record the run marker: ${String(e).slice(0, 200)}`);
      });
    }
    throw error;
  }
  for (const f of plan.failed) console.error(`heatmap-capture: ${f.workspace_id} not planned tonight (${f.read}): ${f.error}`);
  for (const ws of plan.skipped_rollup_not_ready) console.log(`skip ${ws}: rollups not ready, so no ranked pages tonight (requested pages still go)`);
  for (const workspaceId of plan.skipped_no_site_url) {
    // Not an error: onboarding never captured a site URL, so there is nothing
    // to photograph (PRD S8).
    console.log(`skip ${workspaceId}: no site_url`);
  }
  for (const { workspace_id, path } of plan.skipped_unsafe_path) {
    console.warn(`skip ${workspace_id} ${path}: path does not resolve on the workspace's own site`);
  }
  // F9: pages a kept recording shows are drawn by the click map; no photo needed.
  if (plan.skipped_recorded.length > 0) console.log(`skip ${plan.skipped_recorded.length} page(s): a kept recording shows them`);
  // CVL-492 (alert CVA-71): a host that does not exist (a lapsed domain; the demo workspace's reserved .example) is
  // named and left out, not N failed captures and a "captured nothing" page. Only a certain NXDOMAIN says so.
  // A hung resolver must not hold the night (review of #1642): 3 s per host, and a timeout keeps the site planned.
  const resolves = (host: string) => Promise.race([
    lookup(host).then(() => true, (e: { code?: string }) => {
      if (e?.code === 'ENOTFOUND') return false;
      throw e;
    }),
    new Promise<boolean>((_, fail) => setTimeout(() => fail(new Error(`dns lookup of ${host} timed out`)), 3_000).unref()),
  ]);
  for (const { workspace_id, host } of await dropUnresolvedHosts(plan, resolves)) {
    console.log(`skip ${workspace_id}: ${host} does not resolve, so there is nothing to capture tonight`);
  }

  // Spine PR4: on the marker, so a night that planned pages and captured none pages (ops-alerts-checks.ts).
  const nightly = { planned: plan.jobs.length, captured: 0 };
  if (dryRun) {
    console.log(JSON.stringify({ dry_run: true, jobs: plan.jobs.length, plan: plan.jobs }, null, 2));
  } else if (plan.jobs.length > 0) {
    // Imported here, after the plan: a `--dry-run` on a machine with no
    // browser installed still tells the operator what the run would do.
    const { chromium } = await import('playwright');
    // The honesty guard: a browser that will not start aborts the run here,
    // with nothing written. Every page "failing" because Chromium is missing
    // would, three nights later, accuse every customer's site of blocking us.
    const { browser, proxy, close } = await launchGuarded(chromium).catch((error: unknown) => {
      console.error(
        'heatmap-capture: chromium would not start — run `npx playwright install --with-deps chromium`. ' +
          'No capture rows were touched.',
      );
      throw error;
    });
    /** The page's fault: recorded against the path, and eventually shown. */
    let failed = 0;
    /** Ours: counted, logged, never written to anyone's failure streak. */
    let infraFailed = 0;
    try {
      for (const job of plan.jobs) {
        proxy.forSite(job.workspace_id);
        try {
          const shot = await capture(browser, job);
          await recordCaptureSuccess(driver, {
            workspaceId: job.workspace_id,
            path: job.path,
            device: job.device,
            storagePath: job.storage_path,
            viewport: job.viewport,
            at: new Date().toISOString(),
            fullPage: true,
            pageH: shot.pageH,
          });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if ((error as { ourFault?: boolean }).ourFault) {
            // The storage half of the same honesty guard the browser launch
            // already has: recordCaptureFailure is an ACCUSATION about someone
            // else's server, and this failure was not theirs. The page keeps
            // its streak and its state; the operator gets the line in the log
            // and the run exits non-zero.
            infraFailed += 1;
            console.error(`infra ${job.workspace_id} ${job.device} ${job.url}: ${message}`);
            continue;
          }
          // One unreachable page never costs the other pages their capture.
          failed += 1;
          console.error(`fail ${job.workspace_id} ${job.device} ${job.url}: ${message}`);
          await recordCaptureFailure(driver, {
            workspaceId: job.workspace_id,
            path: job.path,
            device: job.device,
            error: message.slice(0, 500),
            at: new Date().toISOString(),
          });
        }
      }
    } finally {
      await close();
    }
    // CVL-990: a page that asked for something on a non-public address was photographed without it. The count per
    // site is what explains such a picture later; what the page asked for is the customer's and stays out of the log.
    for (const [workspaceId, count] of proxy.refused) {
      console.log(`guard ${workspaceId}: ${count} subresource request(s) to a non-public address refused`);
    }
    nightly.captured = plan.jobs.length - failed - infraFailed;
    console.log(
      JSON.stringify({
        at: since,
        captured: plan.jobs.length - failed - infraFailed,
        failed,
        infra_failed: infraFailed,
      }),
    );
    // A page that will not load is a fact about someone else's site and must
    // not page anyone at 03:30. EVERY page failing is a fact about ours.
    if (failed === plan.jobs.length) {
      console.error(`heatmap-capture: every capture failed (${failed}) — this is not the sites`);
      process.exitCode = 1;
    }
    // A PARTIAL storage outage is still ours, and silent: the pages it hit
    // keep their old state, so nothing on any dashboard changes and nobody
    // finds out unless the exit code says so.
    if (infraFailed > 0) {
      console.error(
        `heatmap-capture: ${infraFailed} capture(s) failed on our side (storage) — no site was blamed`,
      );
      process.exitCode = 1;
    }
  } else {
    console.log(JSON.stringify({ at: since, captured: 0, failed: 0 }));
  }
  // CVL-102 — the sweep. Runs from THIS cron rather than a third scheduled
  // job, per the ticket: the capture run is the only thing that knows what
  // tonight's top-N is, so a separate job would have to recompute it and the
  // two could disagree about which paths matter.
  //
  // AFTER the captures, never before: `planOrphanedCaptures` reads the same
  // top-N the run just photographed, so sweeping first would judge paths
  // against a plan that had not happened yet.
  //
  // Nothing here can fail the run. A capture that landed is worth keeping even
  // if the bucket refuses a delete, and an orphan left behind costs storage,
  // not correctness — the opposite trade would let a storage outage throw away
  // a night of captures.
  let swept: { orphans: number; deleted: number; object_failures: number } | null = null;
  try {
    const orphans = await planOrphanedCaptures(driver, {
      since,
      topPaths: HEATMAP_TOP_PATHS,
    });
    if (dryRun) {
      console.log(JSON.stringify({ dry_run: true, orphans: orphans.length, sweep: orphans }, null, 2));
    } else if (orphans.length > 0) {
      const removed: OrphanedCapture[] = [];
      let objectFailures = 0;
      for (const orphan of orphans) {
        if (orphan.storage_path) {
          try {
            await removeObject(orphan.storage_path);
          } catch (error) {
            // The row STAYS when its object could not be removed, so the next
            // run tries again. Deleting the row here would strand the PNG with
            // nothing left pointing at it — an orphan nothing can ever find.
            objectFailures++;
            console.error(
              `heatmap-sweep: could not remove ${orphan.storage_path}: ${String(error).slice(0, 200)}`,
            );
            continue;
          }
        }
        removed.push(orphan);
      }
      const deleted = await deleteCaptureRows(driver, removed);
      console.log(
        JSON.stringify({
          sweep: { orphans: orphans.length, deleted, object_failures: objectFailures },
        }),
      );
      swept = { orphans: orphans.length, deleted, object_failures: objectFailures };
    } else {
      swept = { orphans: 0, deleted: 0, object_failures: 0 };
    }
  } catch (error) {
    console.error(`heatmap-sweep: skipped this run: ${String(error).slice(0, 300)}`);
  }
  // CVL-211. Every run, including the quiet one that found no orphans — which
  // was the common case and printed nothing at all, so the alarm could not tell
  // it from a sweep that had never been installed.
  if (!dryRun) {
    await recordJobRun(driver, {
      job: JOB_HEATMAP_SWEEP,
      ...nightMarker({ swept, nightly, plan }),
    }).catch((error: unknown) => {
      console.error(`heatmap-sweep: could not record the run marker: ${String(error).slice(0, 200)}`);
    });
  }
} finally {
  await driver.close();
}

/**
 * Get the page into the state we actually want to photograph.
 *
 * Every step here was measured, and one of them is the real cause of a bug the
 * owner reported.
 *
 * SCROLL RESET is the load-bearing one. `page.screenshot({fullPage: true})`
 * does not reset scroll position, and the lazy-load pass below necessarily
 * ends at the BOTTOM of the page. A `position: fixed` header is then painted
 * wherever the viewport happens to be — stamped across the middle of the
 * image, occluding exactly the content the dots are plotted over. Scrolling
 * back and WAITING for it to take effect is the fix; the wait matters because
 * smooth-scroll behaviour makes the assignment asynchronous.
 *
 * LAZY IMAGES: scroll through the document once so `loading="lazy"` images
 * enter the viewport and decode, then wait for them. `img.complete` is true
 * for a BROKEN image as well as a loaded one, so the check is
 * `naturalWidth > 0`.
 *
 * ANIMATION: `animations: 'disabled'` on the screenshot call freezes CSS
 * animations and transitions, and `reducedMotion: 'reduce'` stops neither a
 * JS-driven carousel — measured. An injected `!important` stylesheet is what
 * actually holds a requestAnimationFrame carousel still, and a hero mid-slide
 * is a photograph of a moment nobody saw.
 *
 * All of it is inside the page's remaining time budget: a slow page gets a
 * worse settle, never a longer run.
 */
async function settlePage(page: Page, started: number): Promise<void> {
  const left = (): number => Math.max(0, CAPTURE_TIMEOUT_MS - (Date.now() - started));
  try {
    await page.addStyleTag({
      content:
        '*,*::before,*::after{animation:none !important;transition:none !important;' +
        'animation-play-state:paused !important;scroll-behavior:auto !important;caret-color:transparent !important}',
    });

    // One pass down the document, a viewport at a time, so lazy images load.
    await page.evaluate(async () => {
      const step = window.innerHeight;
      const height = document.documentElement?.scrollHeight || step;
      for (let y = 0; y < height; y += step) {
        window.scrollTo(0, y);
        await new Promise((r) => setTimeout(r, 60));
      }
    });

    // Images that entered the viewport, given a bounded moment to decode.
    await page
      .waitForFunction(
        () => Array.from(document.images).every((i) => !i.loading || i.naturalWidth > 0 || i.currentSrc === ''),
        undefined,
        { timeout: Math.min(4_000, left()) },
      )
      .catch(() => {
        /* a page with a permanently broken image is still worth photographing */
      });

    // Back to the top, and CONFIRM it: this is what keeps a sticky header out
    // of the middle of the image.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page
      .waitForFunction(() => window.scrollY === 0, undefined, { timeout: Math.min(2_000, left()) })
      .catch(() => {
        /* a page that refuses to scroll back is reported by the image itself */
      });
  } catch {
    /* settling is best-effort; a page that resists it still gets captured */
  }
}


async function capture(
  browser: import('playwright').Browser,
  job: CaptureJob,
): Promise<{ pageH: number }> {
  const context = await browser.newContext({
    viewport: job.viewport,
    // The capture is what an anonymous visitor sees. No cookies, no storage,
    // and no reason for the customer's site to treat it as a person.
    userAgent:
      'Mozilla/5.0 (compatible; ConvertlyftCapture/1.0; +https://convertlyft.example/heatmap)',
  });
  try {
    // SSRF guard, fetch-time half (CVL-25 H1). The stored site_url already
    // passed the literal check at the boundary that wrote it, but a perfectly
    // public address can 302 to 127.0.0.1 or to 169.254.169.254, or a public
    // name can re-resolve to one, and the render would be handed back to the
    // workspace that chose the address — photographed from a host holding the
    // estate's DATABASE_URL and service-role key. Every document hop is judged
    // and fetched by the guard, never by Chromium: see scripts/lib/capture-guard.ts
    // for what was measured and why. The first refusal is the one reported.
    const guard = await guardNavigations(context, { timeoutMs: CAPTURE_TIMEOUT_MS });
    const page = await context.newPage();
    const started = Date.now();
    let response: Awaited<ReturnType<typeof guardedGoto>>;
    try {
      response = await guardedGoto(page, job.url, guard, CAPTURE_TIMEOUT_MS);
    } catch (error) {
      if (guard.blocked()) throw new Error(`refused to load a non-public address: ${guard.blocked()}`);
      throw error;
    }
    if (guard.blocked()) throw new Error(`refused to load a non-public address: ${guard.blocked()}`);

    await settlePage(page, started);
    // FULL page since 0042: the tracker records a page position (page_y_pct
    // against the document's own height) as well as a viewport one, so the
    // whole document is the honest backdrop. The measured height rides along
    // in `screenshots.page_h` — the overlay scales page_y_pct onto the image
    // with it, and points from older trackers (no page position) render under
    // the legacy viewport model instead.
    //
    // `fullPage: true` is CORRECT and stays. It was suspected of causing the
    // stretched hero carousel and it does not: MEASURED against this repo's
    // Playwright 1.62.1, a clean page screenshots its 100vh hero at viewport
    // height. What DOES manufacture that bug is the widely-recommended
    // alternative — read `scrollHeight`, `setViewportSize(w, scrollHeight)`,
    // screenshot without `fullPage` — because growing the viewport re-resolves
    // every `100vh` against the taller window, and a 2,800px hero becomes a
    // full-document hero. Do not "fix" this that way.
    const pageH = await page.evaluate(
      () => document.documentElement?.scrollHeight || window.innerHeight,
    );
    const png = await page.screenshot({
      type: 'png',
      fullPage: true,
      // Freezes CSS transitions and animations. It does NOT stop a carousel
      // driven by requestAnimationFrame — `settlePage` handles those with a
      // stylesheet, because there is nothing here that can.
      animations: 'disabled',
      timeout: Math.max(1000, CAPTURE_TIMEOUT_MS - (Date.now() - started)),
    });
    // The backstop, last thing before the bucket: wherever the browser says it
    // ended up, and every hop it says it took, judged again. Nothing private
    // is uploaded even if a hop ever gets past the route handler. A frame's
    // redirect is a navigation of its own and may be refused after the load,
    // so the guard is read again here too.
    if (guard.blocked()) throw new Error(`refused to load a non-public address: ${guard.blocked()}`);
    const landed = await landedRefusal(page.url(), response);
    if (landed) throw new Error(`refused to keep a non-public address: ${landed}`);
    await upload(job.storage_path, png);
    return { pageH };
  } finally {
    await context.close();
  }
}
