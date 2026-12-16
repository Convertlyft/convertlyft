/**
 * The join no search tool can make: a crawled page against what OUR OWN
 * tracker measured on that same page.
 *
 * Every SEO tool on the market prioritises issues by "estimated traffic" — a
 * modelled number built from a volume estimate and an unpublished CTR curve.
 * This workspace does not need to model it. The tracker on the site counted
 * the sessions and counted the conversions, and those counts are sitting in
 * rollup_daily_paths keyed on the same path the crawler fetched.
 *
 * So the ordering here is not "which issue is worst in the abstract" but
 * "which issue is on a page people actually reach, and which of those pages
 * takes money". That is a different list, and it is the honest one.
 *
 * THREE RULES THIS FILE EXISTS TO KEEP:
 *
 *   1. NO MODELLED TRAFFIC. Nothing here estimates what a page "could" earn.
 *      Every number is a count the tracker took.
 *   2. UNMEASURED IS NOT ZERO. A path the tracker never saw gets null, not 0.
 *      The tracker only sees pages that load its snippet, and the crawler
 *      reaches pages the tracker may never have been on. Rendering "0
 *      sessions" for "we have no reading" is the same lie as rendering an
 *      unmeasured LCP as 0.
 *   3. THE MATCH IS ON PATH, AND IT IS SAID OUT LOUD. The crawler reports an
 *      absolute URL; the tracker reports a path. We key on the URL's pathname
 *      and nothing cleverer — no fuzzy matching, no trailing-slash guessing
 *      beyond the one normalisation below, which is stated in the caption.
 */

import { describeIssue, pageIssueIds } from './audit-map';
import { ISSUE_SEVERITY_ORDER } from './audit-issues';

/**
 * A crawled URL reduced to the tracker's path key.
 *
 * The single normalisation: a trailing slash is dropped (except on the root),
 * because `/services/` and `/services` are one page to every visitor and
 * splitting them would report half the sessions on each. Anything unparseable
 * returns null rather than a guess.
 */
export function pixelPathOf(url) {
  try {
    const { pathname } = new URL(url);
    return pathname.length > 1 ? pathname.replace(/\/+$/, '') || '/' : pathname;
  } catch {
    return null;
  }
}

/** The tracker's rows keyed by the same normalisation, sessions summed when
 *  two raw paths collapse onto one key. */
export function indexPixelPaths(paths) {
  const byPath = new Map();
  for (const row of paths ?? []) {
    const key = pixelPathOf(`https://x${row.path}`) ?? row.path;
    const prior = byPath.get(key);
    if (!prior) {
      byPath.set(key, { ...row, path: key });
      continue;
    }
    const sessions = prior.sessions + row.sessions;
    byPath.set(key, {
      path: key,
      sessions,
      organicSessions: prior.organicSessions + row.organicSessions,
      conversions: prior.conversions + row.conversions,
      organicConversions: prior.organicConversions + row.organicConversions,
      crashes: prior.crashes + row.crashes,
      // Session-weighted, so a one-session path cannot drag the average.
      engagedMsAvg:
        sessions > 0
          ? Math.round(
              (prior.engagedMsAvg * prior.sessions + row.engagedMsAvg * row.sessions) / sessions,
            )
          : 0,
    });
  }
  return byPath;
}

/**
 * One row per crawled page, carrying its issues and the tracker's counts.
 * `pixel` is null when the tracker has no reading for that path in the window.
 */
export function pagesWithImpact(items, pixelPaths) {
  const byPath = indexPixelPaths(pixelPaths);
  return (items ?? []).map((item) => {
    const path = pixelPathOf(item?.url);
    const issueIds = pageIssueIds(item);
    return {
      url: item?.url ?? null,
      path,
      item,
      issueIds,
      // Notes are real but they are not what an owner triages by.
      seriousIssues: issueIds.filter((id) => describeIssue(id)?.severity !== 'info').length,
      pixel: path ? (byPath.get(path) ?? null) : null,
    };
  });
}

/**
 * The worklist: pages that BOTH have a defect and have measured visitors,
 * ordered by what the tracker counted.
 *
 * Conversions first, then organic sessions, then all sessions, then severity.
 * A page with one conversion outranks a page with fifty sessions and none,
 * because the conversion is the thing the owner is actually protecting.
 *
 * Pages with no tracker reading are deliberately NOT ranked into this list —
 * they appear in `unmeasured` with a count, so nothing is hidden, but they
 * cannot be ordered by evidence that does not exist.
 */
export function impactWorklist(items, pixelPaths) {
  const rows = pagesWithImpact(items, pixelPaths).filter((r) => r.seriousIssues > 0);
  const measured = rows.filter((r) => r.pixel && r.pixel.sessions > 0);
  const unmeasured = rows.filter((r) => !r.pixel || r.pixel.sessions === 0);
  measured.sort(
    (a, b) =>
      b.pixel.conversions - a.pixel.conversions ||
      b.pixel.organicSessions - a.pixel.organicSessions ||
      b.pixel.sessions - a.pixel.sessions ||
      b.seriousIssues - a.seriousIssues,
  );
  return { measured, unmeasured };
}

/**
 * Issues rolled up by type, each carrying the tracker's totals across the
 * pages it affects — "this defect is on 19 pages, which together took 240
 * sessions and 6 conversions in the last 28 days".
 *
 * `unmeasuredPages` is reported per issue rather than folded into the totals,
 * so an issue sitting mostly on pages we have no reading for cannot look small
 * just because we cannot see it.
 */
export function issueImpact(items, pixelPaths) {
  const rows = pagesWithImpact(items, pixelPaths);
  const groups = new Map();
  for (const row of rows) {
    for (const id of row.issueIds) {
      const descriptor = describeIssue(id);
      if (!descriptor) continue;
      let group = groups.get(id);
      if (!group) {
        group = {
          id,
          ...descriptor,
          pages: [],
          sessions: 0,
          organicSessions: 0,
          conversions: 0,
          unmeasuredPages: 0,
        };
        groups.set(id, group);
      }
      group.pages.push(row.url);
      if (row.pixel) {
        group.sessions += row.pixel.sessions;
        group.organicSessions += row.pixel.organicSessions;
        group.conversions += row.pixel.conversions;
      } else {
        group.unmeasuredPages += 1;
      }
    }
  }
  // Conversions, then sessions, then severity, then reach. An owner works down
  // this list; the top of it should be where the money is, not where the
  // adjective is strongest.
  return [...groups.values()].sort(
    (a, b) =>
      b.conversions - a.conversions ||
      b.sessions - a.sessions ||
      ISSUE_SEVERITY_ORDER[a.severity] - ISSUE_SEVERITY_ORDER[b.severity] ||
      b.pages.length - a.pages.length,
  );
}
