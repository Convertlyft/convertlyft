// CVL-444 S6 — what a scan took and why it stopped, in the crawler's own measurements (stored on the run's summary
// by the poller while seo_scan_stats is on: summary.scan, summary.failure). Nothing here estimates: a fact the
// crawler did not record is left out of the line.
import { SEO_ROOM as W } from '../../../../../../../../packages/db/src/owner-words';

/** 48 s · 4 min 12 s · 2 h 5 min 3 s — seconds kept, so the line matches the run report within a second. */
export function fmtDuration(seconds) {
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  if (h) return `${h} h ${m} min ${rest} s`;
  if (m) return `${m} min ${rest} s`;
  return `${rest} s`;
}

/** "Scan took 4 min 12 s for 312 pages", or null when the crawler did not measure it. */
export function scanTookLine(summary) {
  const scan = summary?.scan;
  if (!scan || typeof scan.tookSeconds !== 'number') return null;
  const pages = typeof scan.pages === 'number' ? ` for ${scan.pages.toLocaleString('en')} ${scan.pages === 1 ? 'page' : 'pages'}` : '';
  return `Scan took ${fmtDuration(scan.tookSeconds)}${pages}`;
}

// The crawler's reasons (spider src/data/run-failure.ts), in the owner's words.
const WHY = {
  restarted: 'our crawler restarted while it was running',
  'worker-lost': 'our crawler stopped answering while it was running',
  superseded: 'a newer scan of the same site took its place',
  'timed-out': 'it ran out of time',
  'session-expired': 'your site signed our crawler out',
  'site-unreachable': 'your site did not answer our crawler',
  storage: 'our crawler could not save what it read',
  'no-progress': 'it read no new page for 15 minutes',
  'queue-full': 'our crawler was too busy to start it',
  'robots-blocked': 'your robots.txt keeps our crawler out of every page',
  'bot-wall': 'a bot check answered instead of your site',
  // CVL-509: the start page was a wall, so nothing was scored. Only a page that says where it blocks names our location;
  // a 403, a 451 or a block page that names no place is a refusal; a bot check is 'bot-wall' above.
  'location-blocked': "we couldn't reach your site from our crawler's location",
  'crawler-refused': 'your site refused our crawler',
  // CVL-541 (SEO-55): a 429 at the start page or its robots.txt.
  'rate-limited': 'your site asked our crawler to slow down',
  error: 'our crawler hit an error',
};

/** Why the scan stopped, in plain words, or null when the crawler gave no reason this app knows. */
export function failureWords(summary) {
  return WHY[summary?.failure?.reason] ?? null;
}

/** The "Scan stopped" line for the newest run, once it has ended: a failed run, or a done one that read nothing
 *  (robots, a bot wall, an unreachable site, a lost login end 'done' with no page). Null while it runs or with no
 *  reason this app knows. */
export function stoppedWords(run) {
  return run && (run.status === 'failed' || run.status === 'done') ? failureWords(run.summary) : null;
}

/** The card for a stopped newest run: its reason, and what the page shows under it — an earlier crawl only when one
 *  is on screen (`shown` is another run), never claimed when this was the site's first. Null when not stopped. */
export function stoppedCard(latest, shown) {
  // CVL-872 (owner Q-872copy2): a crawl retired after its last automatic restart, and only one that FAILED so (a run
  // resumed to done with the reason still on file says nothing). Not in WHY, so no other line says these words.
  const capped = latest?.status === 'failed' && latest.summary?.failure?.reason === 'restart-limit';
  const why = stoppedWords(latest);
  if (!capped && !why) return null;
  const earlier = Boolean(shown && latest && shown.id !== latest.id);
  const below = earlier ? 'The crawl before it is still shown below.' : 'No crawl has read this site yet.';
  return capped ? { title: W.restartLimitTitle, text: `${W.restartLimitText} ${below}` } : { title: `Scan stopped: ${why}`, text: below };
}
