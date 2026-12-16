// "Is the tracking snippet actually sending?" — read off /install-verify, which
// counts events we RECEIVED rather than reading the connection row that says we
// pushed a file.
//
// The three sentences are IMPORTED from `packages/db/src/install-copy.ts`, not
// copied (2026-08-29). They used to be typed here, again in the MCP tool, and
// again in the digest, with drift tests standing in for a shared import — and
// the digest's copy had drifted in production, because the test watching it was
// pointed at `apps/web-w7`, an app that was never deployed. There is now one
// definition and nothing to keep in step. The QUERY is still copied
// (INSTALL_VERIFY_SQL in apps/web/live-sql.mjs) and
// apps/web/tests/install-verify-surface.test.ts still pins that.
//
// Severity carries the meaning, never decoration (voice.md): sending is a win,
// silent-for-a-day is a leak worth watching, and never-arrived is broken —
// every report for that workspace will read zero until it is fixed.

import {
  INSTALL_BOTS_ONLY,
  INSTALL_BOTS_ONLY_DETAIL,
  INSTALL_NEVER,
  INSTALL_NEVER_DETAIL,
  INSTALL_SENDING,
  INSTALL_SENDING_DETAIL,
  INSTALL_SILENT,
  INSTALL_SILENT_DETAIL,
  installLine,
  tagStateOf,
} from '../../../../../packages/db/src/install-copy';

/**
 * The verdict for one /install-verify payload, or null when there is nothing to
 * say yet — the route has not answered, or answered with something that is not
 * the day's count and the last event.
 *
 * "Sent before" is a last event that exists, not an all-time count: the route
 * stopped counting the whole history on every Home load (2026-10-04), and the
 * verdict only ever needed to know whether that count was above zero.
 */
export function installVerdict(row) {
  if (!row || typeof row !== 'object') return null;
  const day = row.events_24h;
  if (typeof day !== 'number' || !('last_event_at' in row)) return null;
  const ever = row.last_event_at != null;

  // bot_filtered_only (fix batch 2026-10-10): /install-verify counts every key,
  // so a site whose every visit was a bot read "sending" while Live and the
  // wizard showed nobody. `bots` comes from /latest-page-views (withBots below);
  // the tag ran, so it is installed, and nobody has been counted yet.
  if (row.bots === true) {
    return {
      state: 'bot_filtered_only',
      severity: 'info',
      installed: true,
      lastEventAt: row.last_event_at ?? null,
      line: installLine(INSTALL_BOTS_ONLY, INSTALL_BOTS_ONLY_DETAIL),
    };
  }

  if (day > 0) {
    return {
      state: 'sending',
      severity: 'win',
      installed: true,
      lastEventAt: row.last_event_at ?? null,
      line: installLine(INSTALL_SENDING, INSTALL_SENDING_DETAIL),
    };
  }
  if (ever) {
    return {
      state: 'silent',
      severity: 'warn',
      installed: false,
      lastEventAt: row.last_event_at ?? null,
      line: installLine(INSTALL_SILENT, INSTALL_SILENT_DETAIL),
    };
  }
  return {
    state: 'never',
    severity: 'broken',
    installed: false,
    lastEventAt: row.last_event_at ?? null,
    line: installLine(INSTALL_NEVER, INSTALL_NEVER_DETAIL),
  };
}

/**
 * /install-verify with /latest-page-views' `bots` folded in — true only when no
 * page view and no other real event arrived in its window and a bot report did.
 * Only a true flag is carried; a failed or absent page-view read changes nothing.
 */
export function withBots(verify, pageViews) {
  if (!verify || typeof verify !== 'object') return verify ?? null;
  return pageViews?.bots === true ? { ...verify, bots: true } : verify;
}

/**
 * CVL-500: is the tag working, in the cases every reader shows — one /install-verify payload in, one of
 * these out (tagStateOf, packages/db/src/install-copy.ts), or null while there is nothing to say yet:
 *   sending          a visitor's event arrived in the last day
 *   silent           one arrived before (or the owner's own visit did), none in the last day
 *   own_visits_only  no visitor ever, but the owner's own visit on the site in the last day: the tag works
 *   never            nothing at all has arrived
 * An answer without the own-visit columns (a server still on the old query) reads as it always did.
 */
export function tagState(row) {
  if (!row || typeof row !== 'object') return null;
  if (typeof row.events_24h !== 'number' || !('last_event_at' in row)) return null;
  return tagStateOf({
    visitorsLastDay: row.events_24h > 0,
    visitorsEver: row.last_event_at != null,
    ownLastDay: Number(row.own_events_24h) > 0,
    ownEver: row.own_last_event_at != null,
  });
}
