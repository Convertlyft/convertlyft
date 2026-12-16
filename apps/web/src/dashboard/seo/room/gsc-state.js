// What the SEO room says about Search Console comes from the connection row
// (the room's `connections` read), not from whether any clicks have arrived:
// a site connected today has no numbers yet and is not "Not connected".

export const GSC_WAITING = "Connected · waiting for Google's first numbers";

/**
 * 'failed' when the connections read failed, 'unknown' while it loads (claim
 * nothing), 'not-connected' without a Search Console row, 'reconnect' when Google
 * needs signing in again, 'no-property' when connected with no property picked
 * (nothing is pulled until one is: seo-google-facts.mjs gscConnection), 'waiting'
 * when connected but no data has arrived, else 'connected'.
 */
export function gscState(connections, hasData, failed = false) {
  if (failed) return 'failed';
  if (!connections) return 'unknown';
  const gsc = connections.find((c) => c.provider === 'google_search_console');
  if (gsc?.status === 'needs_reauth') return 'reconnect';
  if (gsc?.status !== 'connected') return 'not-connected';
  if (!gsc.assetRef) return 'no-property';
  return hasData ? 'connected' : 'waiting';
}

/**
 * Review e (CVL-482, 2026-10-25): the Keywords read's Search Console health (seo-room-reads.mjs gscHealth: status,
 * property, capturedThrough, captureFailed) through gscState, plus 'capture-failed' — connected, a property chosen, and
 * the daily read failed before any number arrived. A health with no `property` field reads as one chosen.
 */
export function gscHealthState(h) {
  if (!h) return 'not-connected';
  const s = gscState([{ provider: 'google_search_console', status: h.status, assetRef: h.property === false ? null : 'property' }], h.capturedThrough != null);
  return s === 'waiting' && h.captureFailed ? 'capture-failed' : s;
}

/** The tile's caption and its button's words (none for a state with nothing to do). */
export const GSC_WORDS = {
  connected: { caption: 'last 28 days' },
  waiting: { caption: GSC_WAITING },
  'no-property': { caption: 'Connected · choose a property', button: 'Choose a property' },
  reconnect: { caption: 'Needs reconnecting', button: 'Reconnect' },
  'not-connected': { caption: 'Not connected', button: 'Connect Search Console' },
  failed: { caption: 'Connection status did not load' },
};
