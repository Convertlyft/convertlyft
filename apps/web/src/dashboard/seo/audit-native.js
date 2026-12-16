import { IMPACT_CLASSES, copyFor, rendersInRoom } from './copy-table';
import { trustLine } from '../../../seo-trust-line.mjs';
import { fixFirstSort, roomClass, samplePages } from '../../../../../packages/db/src/fix-first-order';
import { listCrawlSize } from '../../../seo-url-list.mjs';
import { trueIssues } from '../../../seo-audit-noise.mjs';
import { RENDER_REASONS, renderNote } from '../../../seo-render-reasons.mjs';

/** Worst first — the classes' own order, not a weighting. */
const IMPACT_ORDER = Object.fromEntries(IMPACT_CLASSES.map((c, i) => [c, i]));

/**
 * READING A CRAWL IN THE CRAWLER'S OWN WORDS (S7).
 *
 * The room used to read a crawl through DataForSEO's vocabulary, because that
 * is the provider the crawler replaced: the crawler's adapter translated its
 * findings into the provider's check names, and anything the provider had no
 * word for was dropped on the way. That cost the two things this module gets
 * back.
 *
 *   1. A CHECK THAT DID NOT RUN. The old shape had no way to say it — `false`
 *      there means "we looked and your page is fine" — so an abstention had to
 *      be dropped, and a reader could not tell it from a pass. Native rows
 *      carry `null`, and null renders as "not measured".
 *   2. THE CRAWLER'S OWN FINDINGS. 333 check keys became the 53 the provider
 *      had names for. The findings now arrive with the crawler's issue ids,
 *      and the copy table (S1) is keyed by exactly those ids.
 *
 * HISTORY IS NOT REWRITTEN. The four DataForSEO runs on disk, and every spider
 * run stored before this change, keep opening through the old path: a blob
 * re-read in a vocabulary its numbers were never measured in is a claim
 * nobody made. `isNative` is the fork, and it reads a marker the writer put
 * there rather than guessing from the shape.
 */

/** Was this crawl stored under the native contract? */
export function isNative(summary) {
  return summary?.contract === 'native-1';
}

/** A figure, or the words. NEVER a zero for "we did not look": a page with no
 *  measured word count is not a page with no words. */
export function measured(value) {
  return value == null ? 'not measured' : value;
}

const SEVERITY_ORDER = { critical: 0, warning: 1, notice: 2, info: 3 };

/** A finding's stored values (crawler S22): address or subject -> value. Only
 *  non-empty strings under string keys survive; a crawl from before the
 *  crawler kept values carries none, and the card falls back to its readers. */
function evidenceOf(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === 'string' && value.trim() !== '') out[key] = value.trim();
  }
  return out;
}

/**
 * [removed when published: a note that named a real site or a private business detail]
 * src/audit/issues.ts), in this room's sentence case. Every issue the crawler
 * sends carries one, and the held-back count is broken down by it (crawler
 * S13): a reader who knows the crawl can see WHERE the proof is still missing
 * — "Links 3" says something "3 findings" does not. A category this map does
 * not know, or a crawl from before issues carried one, reads "Other" rather
 * than the crawler's internal name.
 */
const CATEGORY_LABELS = {
  'response-codes': 'Response codes', security: 'Security', url: 'Addresses', 'page-titles': 'Page titles',
  'meta-description': 'Meta descriptions', headings: 'Headings', content: 'Content', images: 'Images',
  links: 'Links', canonicals: 'Canonicals', pagination: 'Pagination', hreflang: 'Language versions',
  directives: 'Robots rules', 'structured-data': 'Structured data', 'open-graph': 'Social previews',
  javascript: 'JavaScript', performance: 'Speed', accessibility: 'Accessibility', validation: 'Markup',
  // SHELL.phones, spelled here: the white-label report loads this file, and owner-words names us (CVL-695).
  mobile: 'Phones', 'deprecated-html': 'Old markup', 'crawl-health': 'The crawl itself', sitemap: 'Sitemaps',
  'ai-access': 'AI agents',
};

/** CVL-602: a crawler category in this room's words, or "Other" (one rule for the held-back counts and the filters). */
export const categoryLabel = (category) => (Object.hasOwn(CATEGORY_LABELS, String(category ?? '')) ? CATEGORY_LABELS[category] : 'Other');

/**
 * The crawl's findings, worst first, then by how many pages carry each one.
 *
 * ONLY WHAT IS VERIFIED REACHES AN OWNER (S1, G1-Q11 → A). The copy table
 * carries every id the crawler can send; `verified` is false for the ones
 * whose wording has not been checked against what the check actually measures,
 * and those are counted here rather than rendered — "11 more findings we are
 * not confident enough to show you" is an honest line, and showing them is
 * how a crawler's internal name reaches a customer as advice.
 *
 * Untyped, like the rest of this folder: a crawl blob is whatever the crawler
 * stored, and a `@param` here both narrows it wrongly for the legacy shapes
 * and trips the JSX-scope guard, which reads a generic in a comment as a
 * component nobody imported.
 */
export function nativeFindings(summary, { withNoise = false, sharedOrder = false } = {}) {
  const shown = [];
  let withheld = 0;
  /** label -> how many held-back findings carry it (crawler S13). */
  const heldBy = new Map();
  // CVL-388 S3: noise checks off, and outside links a bot wall answered are not broken (seo-audit-noise.mjs).
  // `withNoise` is for the card-copy tests, which still check every check's words.
  for (const issue of withNoise ? summary?.issues ?? [] : trueIssues(summary?.issues, summary?.run?.startUrl)) {
    const id = String(issue?.issueId ?? issue?.id ?? '');
    if (!id) continue;
    const copy = copyFor(id, issue?.proof);
    // S10 — BOTH GATES. `summary.crawler` is the verdict of the build that
    // produced THIS crawl, so a regressing build withholds its own types on
    // its own crawls with no commit here. A crawl from before S10 carries
    // none and the copy table alone decides, which is where this stood the
    // day before.
    if (!copy || !rendersInRoom(id, summary?.crawler)) {
      withheld += 1;
      const category = String(issue?.category ?? '');
      const label = Object.hasOwn(CATEGORY_LABELS, category) ? CATEGORY_LABELS[category] : 'Other';
      heldBy.set(label, (heldBy.get(label) ?? 0) + 1);
      continue;
    }
    shown.push({
      id,
      // The CRAWLER's severity, not a second opinion of ours: it is the one
      // computed from what the check actually found.
      severity: String(issue?.severity ?? 'notice'),
      // CVL-444 S22: the crawler's "not yet proven" mark on a warning that used to be critical.
      ...(issue?.proof === 'not-yet-proven' ? { proof: 'not-yet-proven' } : {}),
      trust: trustLine(id, summary?.crawler), // CVL-461 S25: how sure, as every surface says it
      title: copy.title,
      explanation: copy.why,
      howToFix: copy.howToFix,
      // CVL-461 S13 (D3): under seo_shared_order, the crawler's class when it sent one; else the copy table's.
      impactClass: sharedOrder && typeof issue?.impactClass === 'string' ? roomClass(issue.impactClass) : copy.impactClass,
      kind: copy.kind,
      // CVL-461 S14 (seo_stake_rank): what its pages earned in 28 days, when the read carries it (seo-stake.mjs).
      ...(issue?.stake ? { stake: issue.stake } : {}),
      pageCount: Number(issue?.pageCount ?? 0),
      affectedPercent: issue?.affectedPercent ?? null,
      samples: Array.isArray(issue?.samples) ? issue.samples : [],
      scope: issue?.scope === 'run' ? 'run' : 'page',
      // S22 — what a finding about the crawl was raised FOR (the crawl root,
      // a host that would not resolve): the issue card's "where" when there
      // are no pages to list. Never a page carrying it.
      subject: issue?.scope === 'run' && typeof issue?.subject === 'string' ? issue.subject : null,
      // S22 (part 2) — the value behind the finding, as the crawler kept it
      // where it decided the finding: by sample URL, or by subject for a
      // finding about the crawl. Strings only; anything else is not a value.
      evidence: evidenceOf(issue?.evidence),
    });
  }
  // IMPACT CLASS FIRST (S28), then the crawler's own severity, then reach.
  // Severity alone put a critical-but-cosmetic finding above one that keeps
  // the page out of search: the class is what the defect BLOCKS, and it is
  // the question an owner is actually triaging by.
  // CVL-461 S13 (seo_shared_order): the one fix-first order every screen shares — technical checks last.
  if (sharedOrder) shown.splice(0, shown.length, ...fixFirstSort(shown, (f) => ({ ...f, pages: samplePages(f.samples) })));
  else shown.sort(
    (a, b) =>
      (IMPACT_ORDER[a.impactClass] ?? IMPACT_CLASSES.length) - (IMPACT_ORDER[b.impactClass] ?? IMPACT_CLASSES.length) ||
      (SEVERITY_ORDER[a.severity] ?? 9) - (SEVERITY_ORDER[b.severity] ?? 9) ||
      b.pageCount - a.pageCount ||
      a.id.localeCompare(b.id),
  );
  // Most first, then by name, so the line reads the same way on every visit.
  const withheldByCategory = [...heldBy]
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  return { findings: shown, withheld, withheldByCategory };
}

/**
 * One page row, as the room reads it.
 *
 * Every field that can be absent IS absent rather than zero. The crawl stores
 * `null` for a check it could not run and for a measurement it did not take,
 * and this keeps that difference all the way to the screen.
 */
export function nativePageRow(row) {
  return {
    url: String(row?.url ?? ''),
    statusCode: row?.statusCode ?? null,
    depth: row?.depth ?? null,
    title: row?.title ?? null,
    description: row?.description ?? null,
    h1: row?.h1 ?? null,
    canonical: row?.canonical ?? null,
    // WHERE THE CRAWLER ACTUALLY PUTS THESE. The word count is a CHECK value
    // and the vitals live under `timing`; reading them off the row's top level
    // printed "not measured" on every page of every crawl — the honest words
    // in front of a number we were holding, which is its own kind of wrong.
    wordCount: row?.checks?.word_count ?? null,
    lcpMs: row?.timing?.lcpMs ?? null,
    cls: row?.timing?.cls ?? null,
    // WHAT THIS ROW IS (S8): a document, a redirect, a PDF, an agents.md.
    // Null on a crawl that predates the field — "we do not know what this row
    // is" and "this row is something else" are different facts.
    resourceType: row?.resourceType ?? null,
    // LINK COUNTS (S8). Outlinks are the row's own hrefs. A row the crawler
    // never opened a document for — a redirect, a PDF, a robots refusal —
    // answers NULL rather than 0: "this page links to nothing" is a finding,
    // and "we did not read this row's links" is not one.
    outlinks: row?.bodyAudited === false
      ? null
      : (Array.isArray(row?.links) ? row.links.length : null),
    // WHETHER A BROWSER LOADED THIS PAGE, AND WHY (crawler S19). Null on a
    // crawl from before the crawler recorded it, which is "not recorded" and
    // never "not loaded".
    render: renderNote(row?.renderDecision, row?.renderReason),
    /** What the crawl could not answer for this page. Not a defect list — a
     *  list of the questions it did not get to ask. */
    unmeasured: Object.entries(row?.checks ?? {})
      .filter(([, value]) => value === null)
      .map(([key]) => key)
      .sort(),
  };
}

// The crawler's render reason codes in words (S19; CVL-461 S27 adds the links-only two): shared with the XLSX and
// cvl_site_pages, so every door says the same sentence.
export { RENDER_REASONS, renderNote };

/**
 * THE SITE AS A WHOLE (S8), as the crawler answered it.
 *
 * Three outcomes, and null is a real one: the findings are only the things
 * that are WRONG, so a room built on them alone cannot say "your sitemap is
 * found" and cannot tell "fine" from "nobody looked". The crawler sends the
 * verdicts; this keeps them in one order and hands the room a state name it
 * already has colours for.
 *
 * `null` maps to `info`, never to a pass: "we did not look" has to read
 * differently from "we looked and it is fine", or the whole block is decoration.
 */
export function siteVerdicts(summary) {
  return (summary?.site ?? []).map((check) => ({
    key: String(check?.key ?? ''),
    question: String(check?.question ?? ''),
    detail: String(check?.detail ?? ''),
    verdict: check?.verdict === true ? true : check?.verdict === false ? false : null,
    state: check?.verdict === true ? 'pass' : check?.verdict === false ? 'fail' : 'unmeasured',
  }));
}

/**
 * MAY THESE TWO CRAWLS BE COMPARED? (S8)
 *
 * "N new, N gone" is a claim about the SITE changing. Between two crawls made
 * by different crawlers it is a claim about two vocabularies: the DataForSEO
 * runs and the spider's see different pages (one counts a redirect as a row,
 * the other does not), name the same defect differently, and disagree about
 * which of them is a finding at all. Diffing across that reports the swap as
 * the owner's own week of work.
 *
 * Same answer for two crawls stored under different CONTRACTS, which is the
 * same swap seen from this side.
 *
 * @returns {{ ok: boolean, reason: string | null }}
 */
export function comparable(latest, previous) {
  if (!previous) return { ok: false, reason: null };
  // S26 — A LIST CRAWL IS NEVER COMPARED. It opened only the addresses on its
  // list, so diffing it against a crawl of the site prints every finding on a
  // page it did not open as gone: fixes nobody made.
  if (listCrawlSize(latest?.summary) != null || listCrawlSize(previous?.summary) != null) {
    return {
      ok: false,
      reason:
        'This was a list crawl: it opened only the addresses on its list, so it is not compared with a '
        + 'crawl of the whole site. What would look like issues disappearing is the pages it did not open.',
    };
  }
  const sameProvider = (latest?.provider ?? null) === (previous?.provider ?? null);
  const sameContract = isNative(latest?.summary) === isNative(previous?.summary);
  if (sameProvider && sameContract) return { ok: true, reason: null };
  return {
    ok: false,
    reason:
      'The crawl before this one was made by a different crawler, so the two are not '
      + 'compared: what would look like pages appearing and disappearing is the change of '
      + 'crawler, not a change to the site.',
  };
}

/**
 * How many pages the crawl stored, and how many of those carried a document.
 *
 * TWO NUMBERS, NEVER ONE. A redirect-heavy site has far more rows than
 * documents, and a share computed over the wrong one is a percentage of
 * something nobody asked about.
 */
export function nativeCounts(summary) {
  return {
    rows: summary?.rowsStored ?? summary?.rows ?? null,
    documents: summary?.documents ?? null,
    truncated: summary?.truncated === true,
  };
}

/**
 * S28 — WHAT A LOGGED-IN CRAWL'S LOGIN MEANS FOR WHAT IS SHOWN, or null on a
 * crawl that had none (or logged in and kept its session to the end).
 *
 *   'not-assessed'  the login did not work. The crawler read no page and wrote
 *                   no finding, so nothing below the line is about the site —
 *                   and "nothing was found" would be the one false sentence
 *                   this screen could say about it.
 *   'partial'       the site ended the session part-way. The pages read
 *                   before that are real; every page after it was skipped,
 *                   so what is shown is part of the site, not all of it.
 *
 * The crawler's own reason rides along: it names a status and a URL, never a
 * [removed when published: a note that named a real site or a private business detail]
 */
/** CRAWLER A3 — consecutive failed reads of a running crawl before the room
 *  says the crawler is unreachable (one read can fail on a network blip). */
export const POLL_FAILURES_SHOWN = 3;

/**
 * CRAWLER A3 — THE CRAWLER COULD NOT BE REACHED, said instead of a silent
 * spinner. Null unless the latest run is still running and its last
 * POLL_FAILURES_SHOWN reads all failed (the server counts them on the run:
 * seo-audit-poll.mjs notePollFailure; a successful read resets the count).
 */
export function crawlerUnreachableNote(run) {
  if (!run || run.status !== 'posted') return null;
  const n = run.summary?.pollFailures;
  if (!Number.isInteger(n) || n < POLL_FAILURES_SHOWN) return null;
  return {
    title: 'We can’t reach the crawler right now',
    text: 'Your crawl may still be running there; we keep trying and this page updates as soon as the crawler answers. '
      + 'Nothing is lost, and no issue is shown until the crawl is read in full.',
  };
}

/**
 * A2 — PAGES A WALL ANSWERED INSTEAD OF THE SITE, or null when there were
 * none (or the crawl predates the count). A bot challenge (Cloudflare,
 * DataDome, Imperva, PerimeterX, Vercel) or a rate limit that outlived the
 * crawler's retry: the crawler marks those pages NOT ASSESSED and raises no
 * [removed when published: a note that named a real site or a private business detail]
 * is a "broken page" — and the screen says why they are missing.
 */
export function notAssessedNote(summary) {
  const na = summary?.notAssessed;
  if (!na || typeof na !== 'object') return null;
  const bot = Number.isFinite(na.botProtection) ? na.botProtection : 0;
  const rate = Number.isFinite(na.rateLimit) ? na.rateLimit : 0;
  if (bot <= 0 && rate <= 0) return null;
  const pages = (n) => `${n} page${n === 1 ? '' : 's'}`;
  const parts = [];
  if (bot > 0) parts.push(`${pages(bot)} ${bot === 1 ? 'was' : 'were'} blocked by your site’s bot protection`);
  if (rate > 0) parts.push(`${pages(rate)} asked the crawler to slow down (rate limit)`);
  return {
    title: `Not assessed: ${pages(bot + rate)}`,
    text: `${parts.join(', and ')}. The crawler could not read ${bot + rate === 1 ? 'it' : 'them'}, so `
      + `${bot + rate === 1 ? 'it is' : 'they are'} not counted as broken and no issue is about ${bot + rate === 1 ? 'it' : 'them'}. `
      + 'To include them, allow our crawler in your bot protection settings and crawl again.',
  };
}

export function loginOutcome(summary) {
  const login = summary?.login;
  if (!login || typeof login !== 'object') return null;
  const reason = typeof login.reason === 'string' && login.reason ? ` The crawler says: ${login.reason}.` : '';
  if (login.state === 'failed') {
    return {
      state: 'not-assessed',
      title: 'Not assessed: login failed',
      text: 'The crawler could not log in to the site, so it read no page and nothing here is about your site.'
        + `${reason} Check the saved login under “Staging or logged-in site” and crawl again.`,
    };
  }
  if (login.state === 'expired') {
    const read = summary?.documents;
    return {
      state: 'partial',
      title: 'Partial: the site ended the login part-way',
      text: `The crawler read ${read == null ? 'some' : read} page${read === 1 ? '' : 's'} logged in, then the site `
        + 'stopped accepting the login. Every page after that was skipped, so this is part of the site, not all of it.'
        + reason,
    };
  }
  return null;
}
