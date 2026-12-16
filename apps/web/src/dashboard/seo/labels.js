import { reportZone, zoneIso } from '../internals/reportZone.js';
// Cost and freshness labels for the SEO section. The operator manual's two
// rendering laws live here so every section speaks the same way:
//   - a MODELLED number is never shown without "estimated" and its owner
//   - a Labs/backlinks date is "the day we asked", said as that — the vendor
//     states no crawl date on these surfaces

/** "$0.0240" — small vendor charges, four decimals so $0.0006 isn't "$0.00". */
export function usd(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return `$${n.toFixed(n >= 1 ? 2 : 4)}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "2026-08-20T15:31:47Z" → "20 Aug 2026, 15:31 UTC" — the SEO room's one date
 *  format (rebuild 2026-10-07). Anything not ISO-shaped comes back as-is rather than garbled. */
export function siteCaption(iso) {
  const t = Date.parse(String(iso ?? ''));
  if (!/^\d{4}-\d{2}-\d{2}T/.test(String(iso ?? '')) || Number.isNaN(t)) return String(iso ?? '');
  const w = zoneIso(t, reportZone());
  return `${Number(w.slice(8, 10))} ${MONTHS[Number(w.slice(5, 7)) - 1]} ${w.slice(0, 4)}, ${w.slice(11, 16)}`;
}

/** CVL-388 S2-1: the room reads siteCaption (the site's clock); a shared report, opened with no site
 *  context, keeps this UTC caption with its zone written out. */
export function utcCaption(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}:\d{2})/.exec(String(iso ?? ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}, ${m[4]} UTC` : String(iso ?? '');
}

/** The caption for a Labs/backlinks figure: the only honest date on it is
 *  the day WE asked. */
export function askedOnCaption(isoDate) {
  return isoDate ? `read by us on ${isoDate} — the provider states no date of its own` : null;
}

/** HOW THE VENDOR IS NAMED WHERE AN OWNER READS — once, here. The owner
 *  (2026-09-14) wants the vendor unnamed on every screen; the voice law wants
 *  a modelled figure to name its model owner. "The search-data provider" is
 *  both. Every sentence composes from this so a rename is one line, and
 *  `seo-grid-tabs.test.ts` sweeps the room for the brand name. */
export const PROVIDER = 'the search-data provider';

/** The modelled-number label: "estimated" plus the model owner, always. */
export const ESTIMATED_LABEL = `estimated (${PROVIDER}’s model)`;

/** The AI-visibility provenance line — the vendor's tracked prompt panel,
 *  never "in ChatGPT". */
export const AI_PANEL_LABEL =
  `Answers from ${PROVIDER}’s tracked prompt panel — one draw from a nondeterministic model each, not a census of any assistant.`;

/** The kinds of run that spend provider credit, in plain words. The keys
 *  are `operator_runs.run_type`; anything not listed falls back to the key
 *  with its underscores swapped out, so a new run type is never a blank.
 *  No label may promise a schedule ("every night") — nothing is scheduled
 *  (`seo-rank-section.test.ts`, OBS-25(a)); a label names what a run WAS. */
const RUN_TYPE_LABELS = {
  seo_manual_pull: 'checks you asked for',
  seo_rank_batch: 'rank checks',
  seo_weekly_report: 'weekly SEO report',
};
export function runTypeLabel(runType) {
  return (
    RUN_TYPE_LABELS[runType] ??
    String(runType ?? '')
      .replace(/^seo_/, '')
      .replace(/_/g, ' ')
  );
}

/** How old a Labs claim is, from the Labs database's own update date. Null
 *  date = we cannot tell, and the label says exactly that. */
export function labsAgeLabel(labsUpdatedAt) {
  if (!labsUpdatedAt) return 'we cannot tell how old these figures are';
  const ms = Date.parse(labsUpdatedAt);
  if (Number.isNaN(ms)) return 'we cannot tell how old these figures are';
  const days = Math.max(0, Math.floor((Date.now() - ms) / 86_400_000));
  return `search database last updated ${days} day${days === 1 ? '' : 's'} ago`;
}

/**
 * The part of a URL worth reading in a list: path AND QUERY (S8).
 *
 * Twenty rows of the same origin repeat the domain twenty times and wrap the
 * only part that differs, so the host is dropped — but the query is NOT the
 * host. `/products?colour=blue` and `/products?colour=red` are two pages with
 * two titles and two sets of findings, and printing both as `/products` is a
 * list in which an owner cannot tell which row he is looking at, or that there
 * are two of them at all. It cost nothing to keep and it was dropped by
 * reading `pathname` alone.
 *
 * The HOST travels separately (`hostOf`), for the surfaces that show pages
 * from more than one site.
 */
export function pathOf(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.pathname || '/'}${parsed.search}`;
  } catch {
    return url;
  }
}

/** The site a URL is on, for a list that holds more than one. Empty string
 *  for something that is not a URL: a host we cannot read is not a host we
 *  will print. */
export function hostOf(url) {
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

/**
 * A page, said in full where the host matters and in short where it does not.
 *
 * `sameSiteAs` is the site the surrounding list is about. A row from that site
 * shows its path and query; a row from anywhere else shows the whole address,
 * because "which site is this?" is then the first question the row has to
 * answer.
 */
export function pageLabel(url, sameSiteAs) {
  const host = hostOf(url);
  if (!host) return String(url ?? '');
  const home = hostOf(sameSiteAs ?? '') || (typeof sameSiteAs === 'string' ? sameSiteAs : '');
  return home && host === home ? pathOf(url) : `${host}${pathOf(url)}`;
}

/**
 * A provider-supplied URL, or null if it is not one we will link to.
 *
 * Ported from open-seo's getSafeExternalUrl (MIT). EVERY url on this page comes
 * from outside: SERP result links from the provider, and og:/twitter: values
 * read out of whatever site was crawled — which may be a competitor's, chosen
 * by the owner precisely because they do not control it. React renders an
 * href verbatim, so `javascript:` in a crawled og:url would be a click away
 * from executing. Scheme allowlist, no exceptions.
 */
export function safeUrl(value) {
  try {
    const parsed = new URL(String(value));
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/**
 * Rows as CSV, with the columns the owner is looking at.
 *
 * Lives here rather than in the table component because it is pure text
 * handling — and because the injection guard below is the kind of rule that
 * needs a test, which a .jsx component file makes awkward to import.
 */
export function toCsv(rows, columns) {
  const cell = (v) => {
    let s = v == null ? '' : String(v);
    // Formula injection: every value here is provider-supplied (keywords, page
    // titles, competitor domains). A cell beginning = + - @ or a control
    // character is EXECUTED by Excel and Sheets when the owner opens the file,
    // which turns "export my keywords" into running someone else's formula.
    // Prefixing an apostrophe is the documented neutralisation.
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = columns.map((c) => cell(c.label)).join(',');
  const body = rows.map((row) =>
    columns.map((c) => cell(c.value ? c.value(row) : row[c.key])).join(','),
  );
  return [head, ...body].join('\n');
}
