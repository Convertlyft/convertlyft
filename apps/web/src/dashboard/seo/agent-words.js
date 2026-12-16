/**
 * AGENT READINESS IN WORDS — one wording, two readers (S38, S39).
 *
 * The room's Pages › AI agents area (SeoAgentReadiness.jsx, React) and the
 * free /agent-readiness tool on the marketing site (src/free-tools/
 * agent-readiness-result.js, plain DOM) say the same things about the same
 * crawler assessment. They used to be one file's private functions; the
 * public tool needed them too, and a second copy is how two pages end up
 * describing one check two ways — the share page's evidence words drifted from
 * the room's for a month that way (scripts/build-staging.mjs says so). So the
 * sentences live here, as plain functions of the crawler's assessment, and
 * both readers import them.
 *
 * NOTHING HERE COMPUTES A FACT. Every number is the crawler's, stored with the
 * crawl; these only lay it out in the room's words. A pillar the site never
 * adopted says so instead of a number, and a check this crawler does not run,
 * or could not run on this crawl, says that in its own row — none of them
 * reads as a pass.
 */

export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// ── a page's WebMCP findings ────────────────────────────────────────────────

/** agentRoom()'s page finding groups, under the names both readers print. */
export const FINDING_GROUP_LABELS = Object.freeze({
  forms: 'Form tools', gating: 'Gating', safety: 'Safety', registry: 'Tool list',
});

/** Findings both gates hold back, counted and not named. */
export function heldFindingsLine(n, where) {
  return `${plural(n, 'more finding', 'more findings')} on this ${where}, not shown until their checks are proven.`;
}

// ── the header: what the crawl was judged against ───────────────────────────
// From what the crawl stored and nothing else; a value it did not store says so.

export const NEVER_CALL_TOOLS = 'We never call tools. Each tool below is read from its definition, as the browser holds it: '
  + 'what a tool does when it runs is not measured.';

export function specLine(spec) {
  return spec
    ? `Checked against the WebMCP draft at revision ${spec.revision} (${spec.date}).`
    : 'The spec revision this crawl was checked against is not stored for it.';
}

export function renderersLine(renderers) {
  return renderers?.length
    ? `Pages were loaded in ${renderers.map((r) => `Chrome ${r}`).join(', ')}.`
    : 'No page was loaded in a browser on this crawl, so no renderer version is stored.';
}

/** CVL-639 (after CVL-565, SEO-71): every result, old or new, says the one sentence /webmcp says live. A window an old
 *  crawl stored was the crawler's own pin, never a date Chrome published (scan be27b4fc still printed one after our
 *  token's real end had moved), so it is not repeated; and no claim about Chrome's dates is typed here.
 *  @param {unknown} [_storedWindow] ignored, for that reason. */
export function trialLine(_storedWindow) {
  return 'Chrome runs a WebMCP origin trial. Register your site for it on Chrome’s origin trials page, which has its current dates.';
}

const pages = (c) => (c.pagesExamined == null ? '' : ` on ${c.pagesFiring ?? 0} of ${plural(c.pagesExamined, 'page', 'pages')}`);

/** One check's state, in words. A found check the copy table holds back is
 *  counted, not named: it says so, and not what it found or what it cost. */
export function checkResult(c) {
  switch (c.state) {
    case 'found':
      if (c.held) return 'Held back: not shown until its check is proven';
      return `Found${pages(c)} (${c.firedAs ?? c.severity}${c.indicative ? ', inferred' : ''})`
        + (c.deduction > 0 ? `, costs ${c.deduction} points` : '');
    // "No problem found", never "nothing found": a clean answer is often a
    // published file that is valid, and "nothing found" reads as no file.
    case 'clean': return c.pagesExamined == null ? 'No problem found' : `No problem found on ${plural(c.pagesExamined, 'page', 'pages')}`;
    case 'fact': return 'Present';
    case 'not-adopted': return 'Not adopted';
    case 'abstained': return 'Not measured';
    case 'unverified': return 'Not counted: its check is not proven';
    case 'not-built': return 'Not checked by this crawler';
    case 'never': return 'Never checked';
    default: return 'Not known';
  }
}

/** The crawler's note, without the state word the row already says. */
export function checkNote(c) {
  if (c.held || !c.note) return '';
  return String(c.note).replace(/^(Not built|Not measured|Never answered|Never seen|Never asked|Not counted): /, '');
}

/** The rules, with the numbers this assessment was computed with. */
export function formulaExplainer(f) {
  const w = f?.weights;
  if (!w) return '';
  const part = f.indicativeFactor === 0.5 ? 'half' : `${f.indicativeFactor} of its weight`;
  return `How the health is worked out: each pillar the site has adopted starts at 100 and loses ${w.error} points for `
    + `each error, ${w.warning} for each warning and ${w.notice} for each notice found. An issue the crawler infers `
    + `from wording rather than reads counts ${part}, and one check counts at most ${f.occurrenceCap} times across the `
    + 'site. Facts cost nothing; a check that could not run, or whose issue type is not proven, counts as neither a '
    + 'pass nor a fail. ';
}

/** The explainer and the formula's own name and fingerprint, as one line. */
export function formulaLine(a) {
  return `${formulaExplainer(a.formula)}Formula ${a.formula?.version ?? 'not stored'}`
    + `${a.rulesHash ? `, rules ${a.rulesHash}` : ''}.`;
}

/** Why a crawl carries no level, by the reason the room was handed. */
export const READINESS_MESSAGES = Object.freeze({
  before: 'This crawl was stored before the crawler sent an agent level, so none is shown. That is not a clean result: nothing here was assessed.',
  'no-report': 'The crawler holds no agent-readiness report for this crawl, so no level is shown. That is not a clean result: nothing here was assessed.',
  'no-assessment': 'The crawler’s report for this crawl carries no agent level this room can read, so none is shown. That is not a clean result.',
  unread: 'The crawler’s agent-readiness report could not be read when this crawl was stored, so no level is shown. That is not a clean result.',
});

/** The ladder's rule for one rung, as the assessment published it. */
export function levelRule(a, code) {
  return a.levels?.find((l) => l.code === code)?.rule ?? '';
}

/** What held the site at its rung, or null at the top or when not assessed. */
export function levelHeldLine(level) {
  return level?.heldAt ? `What kept it from ${level.heldAt.next}: ${level.heldAt.because}` : null;
}

/** L0's own inputs that could not be measured, or null when there are none. */
export function levelNotMeasuredLine(level) {
  return level?.notMeasured?.length
    ? `Not part of this level, because they could not be measured or counted on this crawl: ${level.notMeasured.join(', ')}.`
    : null;
}

export const LEVEL_DISCLAIMER = 'The level describes the site; it is not a grade, and it is not part of the site score.';

/** One rung of the published ladder. */
export const ladderLine = (l) => `${l.code} ${l.name}: ${l.rule}`;

/** What sits under a pillar's number. */
export function pillarCaption(p) {
  return `${p.checksRan} of ${p.checksTotal} checks ran.`
    + (p.named?.length ? ` Points lost to ${p.named.join(', ')}.` : '')
    + (p.heldDeductions ? ` ${plural(p.heldDeductions, 'more check', 'more checks')} held back cost points too.` : '');
}

/** One pillar's adoption rule, under its name. */
export function adoptionLine(a, code, rule) {
  return `${a.pillars?.find((p) => p.code === code)?.name ?? code}: ${rule}`;
}

/** Lighthouse's numbers where it runs the same check. */
export function lighthouseLine(lh) {
  const tree = lh.agentAccessibilityTree;
  const llms = lh.llmsTxt;
  return (tree
    ? `The agent-accessibility-tree check runs Lighthouse ${lh.version}'s audit of the same name as Lighthouse does (its 33 `
      + `axe rules, its pass or fail), on the page as the crawl loaded it: it scored 0 on ${tree.pagesScoringZero} of the `
      + `${plural(tree.pagesScored, 'page', 'pages')} loaded in a browser, and 1 on the rest. `
    : `The agent-accessibility-tree check (Lighthouse ${lh.version}'s rules) did not run: no page was loaded in a browser. `)
    + (llms
      ? `Lighthouse's llms-txt test on the same file: ${llms.notApplicable ? 'not applicable, the site answered 4xx' : `score ${llms.score}`}.`
      : 'Lighthouse\'s llms-txt test was not run: nothing was fetched.');
}

const RAN = new Set(['found', 'clean', 'fact', 'not-adopted']);

/** A section's tally, for its heading. Nothing ran: no "0 found" beside it, which reads as a clean bill (CVL-512). */
export function sectionTally(s) {
  const found = s.checks.filter((c) => c.state === 'found').length;
  const ran = s.checks.filter((c) => RAN.has(c.state)).length;
  const of = `${ran} of ${plural(s.checks.length, 'check', 'checks')} ran`;
  return ran === 0 ? of : `${found} found · ${of}`;
}

// ── what a free scan, which loads no browser, could not run (CVL-512) ──────

/** The crawler abstained on this check because no page was loaded in a browser (its own note says so). */
export const needsBrowser = (c) => c.state === 'abstained' && /not loaded in a browser/i.test(String(c.note ?? ''));

/** Checks no crawl runs (not built, never asked): they are no reason a section did not run on THIS scan. */
const NOT_RUN_ANYWHERE = new Set(['not-built', 'never']);

/**
 * How many of a section's checks need a browser, when that is why the section did not run: nothing in it ran, and
 * every check is either one of those or one no crawl runs. 0 otherwise — a section with any other reason (a page the
 * scan did not reach, a check not proven) is not the browser's to claim.
 */
export function browserOnlyChecks(s) {
  const checks = s?.checks ?? [];
  const browser = checks.filter(needsBrowser).length;
  if (!browser || checks.some((c) => RAN.has(c.state))) return 0;
  return checks.every((c) => needsBrowser(c) || NOT_RUN_ANYWHERE.has(c.state)) ? browser : 0;
}

/** The free scan's section label, in place of a tally of zeros: `n` checks need a browser, of the section's `total`.
 *  When some of the section is checks no crawl runs, the label says how many of them a free account runs and that
 *  the rest are not checked by this crawler (PR 1667 review: "runs these 10" over-claimed on 4 + 5 + 1). */
export function needsBrowserLine(n, total = n) {
  if (n >= total) return n === 1 ? 'Needs a browser: a free account runs this check in Chrome.' : `Needs a browser: a free account runs these ${n} checks in Chrome.`;
  const rest = total - n;
  return `Needs a browser: a free account runs ${n} of these ${total} checks in Chrome; the other ${rest} ${rest === 1 ? 'is' : 'are'} not checked by this crawler.`;
}

/** Every check's state, counted, as one line. */
export function countsLine(counts) {
  return `${counts.found} found · ${counts.clean} with no problem found · ${counts.fact} present · `
    + `${counts.notAdopted} not adopted · ${counts.abstained} not measured · `
    + `${counts.unverified ?? 0} not counted · `
    + `${counts.notBuilt} not checked by this crawler · ${counts.never} never checked`;
}

/** The free page's group of sections it could not run, and its note (CVL-512). */
export const NEEDS_BROWSER_HEAD = 'Needs a browser';
export const NEEDS_BROWSER_NOTE = 'A free scan reads the HTML your server sends and loads no page in Chrome, so the checks '
  + 'here that need one did not run. That is not a fail.';

/**
 * The counts line on a free scan (CVL-512): what ran and what could not be measured for this site, then the checks a
 * free scan could not measure because they need a browser, then the checks this crawler does not run at all — three
 * groups, so "not measured on a free scan" never reads as "not checked by this crawler". The browser count is the
 * crawler's own rows (needsBrowser); the rest are its counts.
 */
export function freeCountsLine(a) {
  const c = a.counts;
  const browser = (a.sections ?? []).flatMap((s) => s.checks).filter(needsBrowser).length;
  return `${c.found} found · ${c.clean} with no problem found · ${c.fact} present · ${c.notAdopted} not adopted · `
    + `${Math.max(0, c.abstained - browser)} not measured · ${c.unverified ?? 0} not counted · ${c.never} never checked. `
    + `Not measured on a free scan: ${browser}, because they need a browser. `
    + `Not checked by this crawler: ${c.notBuilt}.`;
}
