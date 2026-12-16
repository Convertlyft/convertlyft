// The SEO section's API seam: GET blobs through the Vite proxy to the
// seo-server (:8789), and POSTs for setup/paid actions.
//
// NO CREDENTIAL IS SENT. `/seo/action` used to require a shared `X-Owner-Token`
// the page fetched over loopback and retried once on 401. That secret is deleted
// (`docs/DESIGN.md` §7.2): the service now reads the `__Host-cvl_account` cookie, which
// rides these same-origin requests by itself, and checks this account's role in
// the workspace being asked about. A 401 means signed out and a 403 means this
// account is not the owner of this site — neither is retryable, so the retry
// went with the secret.

import * as React from 'react';
import { PROVIDER } from './labels';

/** One cancelled-safe fetch of a /seo/* blob. `tick` bumps to refetch after
 *  an action — the server busts its own cache on every write, so the new
 *  read is fresh. `query` is extra query string ("&limit=100") for the routes
 *  that take one (paged Saved keywords, one market's rank history). */
export function useSeoJson(section, ws, tick = 0, query = '') {
  const [state, setState] = React.useState({ data: null, error: false });
  React.useEffect(() => {
    if (!ws || !section) return undefined;
    let cancelled = false;
    setState({ data: null, error: false });
    (async () => {
      try {
        const res = await fetch(`/seo/${section}?ws=${ws}${query}`); // L5: no cache-buster; `tick` in the deps still re-reads
        if (!res.ok) throw new Error(String(res.status));
        const body = await res.json();
        if (body && body.error) throw new Error(String(body.error));
        if (!cancelled) setState({ data: body, error: false });
      } catch {
        if (!cancelled) setState({ data: null, error: true });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [section, ws, tick, query]);
  return state;
}

/**
 * Force ONE fresh read of a /seo/* blob, past the service's TTL cache.
 *
 * The cache exists because these blobs are re-read on every tab switch. It has
 * no way of hearing about a change made somewhere else — connecting Search
 * Console happens on the connect service, so for up to two minutes the SEO page
 * kept answering "not connected" with no control anywhere that could clear it.
 * This is one SQL statement against our own database; nothing is bought.
 * Resolves either way — the caller bumps its tick afterwards regardless.
 */
export async function refreshSeoJson(section, ws) {
  try {
    await fetch(`/seo/${section}?ws=${ws}&fresh=1`);
  } catch {
    // The re-read failing is not worth a message of its own: the tick that
    // follows renders whatever the service can answer with.
  }
}

/** One setup/paid action against the seo service. A network failure resolves to
 *  status 0 (the "service isn't running" state) rather than throwing. `keepalive` (L8): the write
 *  outlives a page that closes right after it. */
export async function seoAction(action, ws, extra = {}, { keepalive = false, signal = undefined } = {}) {
  try {
    const res = await fetch('/seo/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ws, ...extra }),
      ...(keepalive ? { keepalive: true } : {}),
      ...(signal ? { signal } : {}), // CVL-388 (Site audit drawer): a press that hangs is given up (an abort resolves to status 0)
    });
    const out = { status: res.status, body: await res.json().catch(() => null) };
    // Owner 2026-10-19 (Rankings): tracking a search starts its free first check at once, from every place that
    // tracks. The answer of the check rides along; a refusal changes nothing (the row says when it is checked).
    if (action === 'track-keywords' && out.status === 200 && out.body?.check) {
      const checked = await seoAction('run-rank-now', ws, out.body.check, { keepalive });
      out.body = { ...out.body, checked: checked.body };
    }
    return out;
  } catch {
    return { status: 0, body: null };
  }
}

/**
 * Maps a /seo/action answer to the honest UI state for it, or null when the
 * call succeeded. Same shape as channels-logic's serviceFailure: the section
 * renders the state, never a stack trace.
 */
export function seoFailure(status, body) {
  if (status >= 200 && status < 300 && !body?.error) return null;
  if (status === 0) return 'service_down';
  if (status === 401 || status === 403) return 'not_permitted';
  if (status === 503 && body?.error === 'not_configured') return 'not_configured';
  if (status === 402 && body?.error === 'budget_exceeded') return 'budget';
  if (status === 402 && body?.error === 'provider_payment_required') return 'provider_payment';
  if (status === 502 && body?.error === 'provider_contract_drift') return 'contract_drift';
  return 'unavailable';
}

/** One sentence per failure state — said as a state, never as the owner's
 *  fault. `body.reason` (the server's own sentence) wins when present. */
export function seoFailureLine(state, body) {
  if (body?.reason) return body.reason;
  switch (state) {
    case 'service_down':
      // NO COMMAND. This sentence reached customers telling them to run
      // `npm run seo`, which is a developer's instruction for a developer's
      // machine. The person reading it cannot start our service and should not
      // be asked to.
      return 'The part of Convertlyft that reads your site is not answering right now, so nothing was measured.';
    case 'not_permitted':
      // 401 (no valid session) and 403 (signed in, but not the owner of this
      // site) are one sentence on purpose: the page cannot tell them apart from
      // the status alone, and saying the wrong one is worse than saying both.
      return 'This account cannot buy data for this site. Sign in as its owner and try again.';
    case 'not_configured':
      return `${PROVIDER[0].toUpperCase()}${PROVIDER.slice(1)} is not configured on this machine, so nothing was bought.`;
    case 'budget':
      return 'Today’s data-provider budget for this site is spent — nothing more was bought today.';
    case 'provider_payment':
      return 'The search-data provider refused payment. Anything not measured today is missing, not unchanged.';
    case 'contract_drift':
      return 'The search-data provider changed its API. This needs a person.';
    default:
      return 'That did not complete. Nothing was recorded as measured.';
  }
}

/** One sentence for a successful action answer. */
export function seoActionLine(body) {
  if (!body || typeof body !== 'object') return null;
  switch (body.status) {
    case 'saved':
      return 'Saved.';
    case 'researched':
      return `Research stored — ${body.count ?? 0} keywords. Re-viewing it is free.`;
    case 'suggested':
      return `${body.count ?? 0} keywords this site already appears for. Nothing is tracked until you save.`;
    case 'refreshed':
      return 'Refreshed. The stored rows below are what was just read.';
    case 'started':
      return body.note ?? 'Started.';
    case 'no_targets':
    case 'no_competitors':
    case 'not_found':
    case 'unreadable':
    case 'refused':
      return body.reason ?? 'Not done.';
    default:
      return null;
  }
}
