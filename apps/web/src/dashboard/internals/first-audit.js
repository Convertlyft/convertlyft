// CVL-500 B — the site audit's line on Home, What to do, setup and the SEO Overview, from GET /seo/room: `lastCrawl`
// (the newest crawl's state, CVL-500 A's rules) and `audit`, Site audit's own counts, counted on the server
// (seo-room-audit-line.mjs), said as "some may be expected" while page types could still move them. Pure; no time
// is guessed.
import { SEO_FIRST_AUDIT as A } from '../../../../../packages/db/src/owner-words';

const fill = (t, vars) => Object.entries(vars).reduce((x, [k, v]) => x.replace(`{${k}}`, String(v)), t);
const count = (n, one, many) => `${Number(n).toLocaleString('en-US')} ${n === 1 ? one : many}`;
/** HH:MM UTC of a stored time, or null. */
export function utcTime(at) {
  const t = Date.parse(at ?? '');
  return Number.isFinite(t) ? `${new Date(t).toISOString().slice(11, 16)} UTC` : null;
}

/**
 * The line for the room read `room`, or null to say nothing. `place`: 'home' | 'todo' | 'setup' | 'overview'.
 *  - running (`lastCrawl`): the crawl's own start time. Everywhere.
 *  - done: "First site audit: 9 issues, 4 for you to fix." Home and What to do only while it is the site's first full
 *    crawl (later ones reach What to do as to-dos); the Overview and setup always ("Latest" after the first).
 *    While page types could still move a count (`maybeExpected`), it says "(some may be expected)".
 *  - the crawl Site audit shows failed, with no full crawl before it: say so, everywhere.
 */
export function auditLineOf(room, place = 'home') {
  if (!room) return null;
  if (room.lastCrawl?.status === 'running') {
    const time = utcTime(room.lastCrawl.startedAt);
    return time ? { kind: 'running', text: fill(A.running, { time }) } : null;
  }
  const done = room.audit ?? null;
  if (done?.kind === 'done') {
    if (!done.first && (place === 'home' || place === 'todo')) return null;
    const pages = count(done.pages ?? 0, 'page', 'pages');
    const clean = done.issues === 0;
    const words = clean ? (done.first ? A.firstClean : A.latestClean)
      : done.maybeExpected ? (done.first ? A.firstMaybe : A.latestMaybe) : done.first ? A.first : A.latest;
    const text = fill(words, {
      issues: count(done.issues, 'issue', 'issues'),
      youFix: Number(done.youFix ?? 0).toLocaleString('en-US'),
      pages,
    });
    return { kind: 'done', text, issues: done.issues };
  }
  return done?.kind === 'failed' ? { kind: 'failed', text: A.failed } : null;
}

/** SEO › Site audit for a workspace. */
export const siteAuditHref = (ws) => `#/seo?ws=${encodeURIComponent(ws ?? '')}&view=audit`;
