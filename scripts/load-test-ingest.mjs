#!/usr/bin/env node
/**
 * LOAD-TEST THE INGEST PATH AT A CAPACITY STEP (pricing spec §8.4d).
 *
 *   node scripts/load-test-ingest.mjs --url https://<host>/api/ingest --key <workspace public key> \
 *        --visits-per-month 25000 [--peak 10] [--seconds 60] [--concurrency 8] [--dry-run]
 *
 * Drives the ingest route at the PEAK event rate a plan step implies (visits a
 * month × 7.98 events a visit × peak factor, spread over the month) with
 * synthetic visits — the shape the tag sends, `properties.load_test = true` —
 * and prints what was measured: requests, events sent and accepted, achieved
 * events/s, latency p50/p95/p99, and the answers by status. It never touches
 * the database directly; what the route accepted is what the database took.
 *
 * POINT IT AT STAGING, OR AT A WORKSPACE MADE FOR THE TEST. Every event lands
 * in that workspace's numbers (the tag's own path has no test mode), so a
 * production workspace used here reads the load as visits.
 *
 * --dry-run prints the plan (rates, batches, requests) and sends nothing.
 */
import { BATCH_MAX, batches, rateFor, summarize, visitEvents } from './lib/load-test.mjs';

const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const url = flag('url', '');
const key = flag('key', '');
const step = Number(flag('visits-per-month', '25000'));
const peak = Number(flag('peak', '10'));
const seconds = Number(flag('seconds', '60'));
const concurrency = Math.max(1, Number(flag('concurrency', '8')));
const dryRun = args.includes('--dry-run');

if (!url || !key) {
  console.error('load-test-ingest: --url and --key are required');
  process.exit(2);
}
const rate = rateFor(step, peak);
const eventsPerVisit = 8;
const visitsPerSecond = rate.peakEventsPerSecond / eventsPerVisit;
const plan = {
  step_visits_per_month: step,
  peak_factor: peak,
  average_events_per_second: Number(rate.averageEventsPerSecond.toFixed(3)),
  target_events_per_second: Number(rate.peakEventsPerSecond.toFixed(3)),
  visits_per_second: Number(visitsPerSecond.toFixed(3)),
  seconds,
  concurrency,
  batch_max: BATCH_MAX,
};
console.log(JSON.stringify({ plan }));
if (dryRun) process.exit(0);

const samples = [];
const started = Date.now();
const deadline = started + seconds * 1000;
let visitsDue = 0;
let lastTick = started;

async function send(batch) {
  const t0 = performance.now();
  let status = 0;
  let accepted = 0;
  try {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(batch) });
    status = res.status;
    try {
      const body = await res.json();
      accepted = typeof body?.accepted === 'number' ? body.accepted : status < 300 ? batch.length : 0;
    } catch { accepted = status < 300 ? batch.length : 0; }
  } catch {
    status = 0;
  }
  samples.push({ ms: Math.round(performance.now() - t0), status, events: batch.length, accepted });
}

async function worker() {
  while (Date.now() < deadline) {
    const now = Date.now();
    visitsDue += ((now - lastTick) / 1000) * visitsPerSecond;
    lastTick = now;
    if (visitsDue < 1) {
      await new Promise((r) => setTimeout(r, 50));
      continue;
    }
    visitsDue -= 1;
    for (const batch of batches(visitEvents(key, eventsPerVisit, now))) await send(batch);
  }
}

await Promise.all(Array.from({ length: concurrency }, () => worker()));
const report = summarize(samples, started, Date.now());
console.log(JSON.stringify({ report }));
const refused = Object.entries(report.by_status).filter(([s]) => Number(s) >= 400 || Number(s) === 0).reduce((n, [, c]) => n + c, 0);
if (refused > 0) {
  console.error(`load-test-ingest: ${refused} request(s) were refused or failed — see by_status`);
  process.exit(1);
}
