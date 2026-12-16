// Indexing tab (owner decisions Q48/Q49, 2026-10-14) — the words and the
// re-check schedule, pure so they are tested without a browser.
//
// THE RULE OF THIS TAB: say what Google reported, in Google's own stages, and
// never "indexed". Submitting a sitemap tells Google where the list of pages
// is; Google reads it on its own schedule and decides the rest.

/** Google's stages for a sitemap, in order. */
export const STAGES = [
  { key: 'submitted', label: 'Submitted' },
  { key: 'read', label: 'Read by Google' },
  { key: 'processed', label: 'Processed' },
];

const ORDER = { submitted: 0, read: 1, processed: 2 };

/** After a submit: re-check at these gaps, then stop and say so. About eight minutes in all. */
export const RECHECK_DELAYS_MS = [15_000, 30_000, 60_000, 120_000, 300_000];

const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

/**
 * The three steps for one sitemap, each done or not, with the time that
 * proves it. Processed carries Google's counts; a resubmission waiting for a
 * new read shows the earlier read as history, not as done.
 */
export function stepsFor(s) {
  const at = ORDER[s.stage] ?? 0;
  const steps = [
    { key: 'submitted', label: 'Submitted', done: Boolean(s.submittedAt), at: s.submittedAt ?? null },
    { key: 'read', label: 'Read by Google', done: at >= 1, at: at >= 1 ? s.readAt : null },
    { key: 'processed', label: 'Processed', done: at >= 2, at: null },
  ];
  // The step being waited on is the first one not done yet.
  const waiting = steps.findIndex((st) => !st.done);
  return steps.map((st, i) => ({ ...st, current: i === waiting }));
}

/** "1 warning · no errors · lists 21 pages" — only what Google counted. */
export function processedLine(s) {
  if (s.stage !== 'processed') return null;
  const parts = [];
  if (s.warnings != null) parts.push(s.warnings === 0 ? 'no warnings' : plural(s.warnings, 'warning', 'warnings'));
  if (s.errors != null) parts.push(s.errors === 0 ? 'no errors' : plural(s.errors, 'error', 'errors'));
  const listed = (s.contents ?? []).filter((c) => c.submitted != null).map((c) => {
    const what = c.type === 'web' ? ['page', 'pages'] : c.type === 'image' ? ['image', 'images'] : c.type === 'video' ? ['video', 'videos'] : c.type === 'news' ? ['news page', 'news pages'] : [`${c.type} item`, `${c.type} items`];
    return plural(c.submitted, what[0], what[1]);
  });
  if (listed.length) parts.push(`lists ${listed.join(' and ')}`);
  return parts.length ? parts.join(' · ') : null;
}

/** The tone a sitemap's state reads in: errors red, warnings amber, else plain. */
export function stateTone(s) {
  if (s.stage === 'processed' && s.errors > 0) return 'error';
  if (s.stage === 'processed' && s.warnings > 0) return 'warning';
  if (s.stage === 'processed') return 'success';
  return 'neutral';
}

/** What the room says when the read cannot show sitemaps. */
export function connectionState(status) {
  switch (status) {
    case 'disconnected':
      return { title: 'Search Console is not connected', text: 'Connect it to see your sitemaps as Google reports them and to submit one.', action: 'connect' };
    case 'needs_selection':
      return { title: 'Pick your Search Console property', text: 'Search Console is connected but no property is chosen for this site yet.', action: 'connect' };
    case 'needs_reauth':
      return { title: 'Reconnect Search Console', text: 'Google stopped accepting this connection. Reconnect it to read your sitemaps again.', action: 'connect' };
    default:
      return { title: 'Your sitemaps could not be read', text: 'Search Console did not answer just now. Try again in a few minutes.', action: 'retry' };
  }
}

/**
 * One line for the result of a press, by the route's answer. `tone: 'error'`
 * is shown in red with role="alert".
 */
export function submitOutcome(status, body) {
  if (status === 200 && body?.status === 'submitted') return { tone: 'success', text: 'Submitted. Google will read it soon.' };
  if (body?.status === 'needs_write_access') return { tone: 'error', text: 'Needs write access to Search Console.', upgrade: true };
  // Our own sentences by code, never the server's free text.
  if (body?.status === 'refused' && body.reason === 'not_permitted') {
    return { tone: 'error', text: 'Google refused: the Google account connected here needs Owner or Full access to this Search Console property to submit sitemaps.' };
  }
  if (body?.status === 'refused') return { tone: 'error', text: 'Google refused this sitemap address. Check that it opens in a browser and sits on this Search Console property.' };
  if (body?.status === 'needs_reauth') return { tone: 'error', text: 'The Search Console connection needs to be reconnected before Google will answer.' };
  if (status === 400) return { tone: 'error', text: 'That sitemap address is not on your Search Console property.' };
  if (status === 401 || status === 403) return { tone: 'error', text: 'Only someone who can manage this site’s connections can submit a sitemap.' };
  if (status === 0) return { tone: 'error', text: 'We could not reach the server. Check your connection and try again.' };
  return { tone: 'error', text: 'Google could not be reached just now, so nothing was submitted. Try again in a few minutes.' };
}

/** True once Google has read the sitemap since it was last submitted. */
export function readSinceSubmit(s) {
  return Boolean(s && s.stage !== 'submitted');
}

/** Google's URL Inspection verdict, in plain words (never "indexed"). */
export function verdictLabel(verdict) {
  if (verdict === 'PASS') return { text: 'Pass', tone: 'success' };
  if (verdict === 'FAIL') return { text: 'Problem', tone: 'error' };
  if (verdict === 'NEUTRAL') return { text: 'Excluded', tone: 'neutral' };
  return { text: 'Not checked', tone: 'neutral' };
}

/** Why a page has no verdict, from the facts job's reason codes. */
export function reasonText(reason) {
  if (!reason) return null;
  if (reason === 'quota') return 'Google’s daily limit for this property was used up.';
  if (reason === 'outside-property') return 'This address is outside the Search Console property.';
  if (reason.startsWith('stopped-after')) return 'Google stopped answering during this run.';
  if (reason.startsWith('verdict-')) return 'Google gave no clear answer for this page.';
  return 'Skipped this time.';
}
