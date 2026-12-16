/**
 * CVL-558 — the evidence: the header, the level, the pillars and the 103 checks for the free /agent-readiness result, split out of agent-readiness-result.js (review 2026-10-29:
 * that file was over the 500-line rule). Text only: every node is built with createElement and filled with textContent.
 */

import {
  LEVEL_DISCLAIMER, NEEDS_BROWSER_HEAD, NEEDS_BROWSER_NOTE, adoptionLine, browserOnlyChecks, checkNote, checkResult,
  formulaLine, freeCountsLine, ladderLine, levelHeldLine, levelNotMeasuredLine, levelRule, needsBrowserLine,
  pillarCaption, plural, sectionTally, specLine, trialLine,
} from '../dashboard/seo/agent-words';
import { NOT_CHECKED_FOLD, checkMark, sectionMarksLine } from '../dashboard/seo/agent-next';
import { el, opensFolds, p, table, withCodes } from './agent-readiness-dom';
import { resultCell } from './agent-readiness-owner';

/** The header's first line on a free scan, where every tool is a form read
 *  from the served HTML. */
export const FREE_SCAN_NEVER_CALLS = 'We never call tools and never submit a form. Each tool below is read from the HTML '
  + 'your server sent: what a tool does when it runs is not measured.';

/**
 * /webmcp's first answer: how many of the pages this scan read declare a tool
 * form, and which tools, from the HTML the server sent. A page whose HTML the
 * crawler no longer keeps is not counted either way.
 */
/**
 * CVL-446: how many pages the scan read against how many the site's sitemap lists — from the stream's summary frame
 * (`sitemapDeclared`, `sitemapDeclaredIsLowerBound`), handed in as `view.sitemap`. Said only when the sitemap lists
 * more than were read; nothing when the scan did not find a sitemap count.
 */
export function sitemapLine(view) {
  const read = (view?.pages ?? []).length;
  const sm = view?.sitemap;
  if (!sm || !Number.isFinite(sm.declared) || sm.declared <= read) return '';
  return `The scan read ${plural(read, 'page', 'pages')}; your sitemap lists ${sm.lowerBound ? 'at least ' : ''}${sm.declared.toLocaleString('en-US')}.`;
}

export function header(room, view, webmcpFirst) {
  const h = room.header ?? {};
  const box = el('div', { className: 'ar-header', 'data-evidence': 'agent-header' });
  // Not the room's NEVER_CALL_TOOLS: that one describes tools as a browser
  // holds them, and no browser ran here. The promise is the same.
  box.appendChild(p(FREE_SCAN_NEVER_CALLS));
  box.appendChild(p(specLine(h.spec), 'body ar-mute'));
  box.appendChild(p(trialLine(h.trial), 'body ar-mute'));
  // A free scan never loads a browser, so the room's own line is true and
  // incomplete: what reads the browser's side is said with it.
  box.appendChild(p('No page was loaded in a browser on this scan: a free scan reads the HTML your server sends, '
    + 'as most AI assistants do. Your account’s crawl loads pages in Chrome.', 'body ar-mute'));
  // /webmcp says it in its answer; /agent-readiness here (CVL-446).
  if (!webmcpFirst && sitemapLine(view)) box.appendChild(p(sitemapLine(view), 'body ar-mute'));
  if (view.finishedAt) box.appendChild(p(`From the scan finished on ${String(view.finishedAt).slice(0, 10)}.`, 'body ar-mute'));
  return box;
}

/** CVL-614 #11: the codes the check table has rows for. */
const checkIds = (a) => new Set((a.sections ?? []).flatMap((s) => (s.checks ?? []).map((c) => c.id)));

export function level(a) {
  const box = opensFolds(el('section', { className: 'ar-block', 'aria-labelledby': 'ar-level', 'data-evidence': 'agent-level' }));
  // CVL-614 #11: the crawler's sentences cite checks by code; each is a link to its row in the check table below.
  const ids = checkIds(a);
  const cited = (text, className) => withCodes(el('p', { className: className ?? 'body' }), text, ids);
  box.appendChild(el('h3', { id: 'ar-level', text: 'Agent level' }));
  if (a.level?.code) {
    box.appendChild(el('p', { className: 'ar-level', id: 'arLevelCode', text: `${a.level.code} · ${a.level.name}` }));
    box.appendChild(cited(levelRule(a, a.level.code), 'body ar-mute'));
    if (levelHeldLine(a.level)) box.appendChild(cited(levelHeldLine(a.level)));
    // L4 needs tools active in a browser (W-A01), which no free scan loads:
    // said when the crawler's own reason for stopping short names it.
    if (a.level.heldAt?.checks?.includes('W-A01')) {
      box.appendChild(cited('A free scan cannot reach L4: it needs WebMCP tools active in Chrome on a page (W-A01), and '
        + 'a free scan loads no browser. Your account’s crawl does.'));
    }
  } else {
    box.appendChild(cited(a.level?.reason ?? 'Not assessed.'));
  }
  if (levelNotMeasuredLine(a.level)) box.appendChild(cited(levelNotMeasuredLine(a.level)));
  box.appendChild(p(LEVEL_DISCLAIMER, 'body ar-mute'));
  const ladder = el('details', { className: 'ar-details' }, el('summary', { text: 'The five levels' }));
  const list = el('ul');
  for (const l of a.levels ?? []) list.appendChild(withCodes(el('li'), ladderLine(l), ids));
  ladder.appendChild(list);
  box.appendChild(ladder);
  return box;
}

export function pillars(a) {
  const box = opensFolds(el('section', { className: 'ar-block', 'aria-labelledby': 'ar-health', 'data-evidence': 'agent-health' }));
  box.appendChild(el('h3', { id: 'ar-health', text: 'Health per pillar' }));
  const grid = el('div', { className: 'ar-pillars' });
  for (const pl of a.pillars ?? []) {
    grid.appendChild(el('div', { className: 'ar-pillar', 'data-pillar': pl.code },
      el('p', { className: 'ar-pname', text: pl.name }),
      el('p', { className: 'ar-pnum', text: pl.display }),
      withCodes(el('p', { className: 'ar-mute ar-small' }), pillarCaption(pl), checkIds(a))));
  }
  box.appendChild(grid);
  box.appendChild(withCodes(el('p', { className: 'body ar-mute ar-small' }), formulaLine(a), checkIds(a)));
  const rules = el('details', { className: 'ar-details' }, el('summary', { text: 'When a pillar counts as adopted' }));
  const list = el('ul');
  for (const [code, rule] of Object.entries(a.adoption ?? {})) list.appendChild(withCodes(el('li'), adoptionLine(a, code, rule), checkIds(a)));
  rules.appendChild(list);
  box.appendChild(rules);
  return box;
}

export function checks(a, owner = false) {
  const box = el('section', { className: 'ar-block', 'aria-labelledby': 'ar-checks' });
  box.appendChild(el('h3', { id: 'ar-checks', text: 'The 103 checks, in nine sections' }));
  // CVL-558: on /agent-readiness the counts are the tally's, said once above; the crawler's own counts line moves into
  // "How this was measured".
  if (a.counts && !owner) box.appendChild(p(freeCountsLine(a), 'body ar-mute ar-small'));
  // CVL-512: a section a free scan could not run because it needs a browser says that, once, in a group of its own
  // after the sections that ran: neutral, never a tally of zeros that reads as a fail.
  // CVL-558: each row carries its mark; the checks that did not run on this scan fold into one line at the end of their
  // section, still each on the page, so a section reads as what was checked.
  const rows = (list) => list.map((c) => ({ attrs: { id: `check-${c.id}`, 'data-check-id': c.id, 'data-mark': checkMark(c) }, cells: [c.id, c.measures, owner ? resultCell(c) : checkResult(c), checkNote(c)] }));
  const head = ['Check', 'What it looks at', 'On this scan', 'Why, or what was seen'];
  const section = (s, browser) => {
    const d = el('details', { className: browser ? 'ar-details ar-section ar-browser' : 'ar-details ar-section', 'data-section': s.n });
    d.appendChild(el('summary', null, el('span', { text: `${s.n} · ${s.title}` }),
      el('span', { className: 'ar-mute', text: ` — ${browser ? needsBrowserLine(browser, s.checks.length) : owner ? sectionMarksLine(s) : sectionTally(s)}` })));
    const ran = browser ? [] : s.checks.filter((c) => checkMark(c) !== 'none');
    const rest = browser ? s.checks : s.checks.filter((c) => checkMark(c) === 'none');
    if (ran.length) d.appendChild(table(`Section ${s.n}: ${s.title}`, head, rows(ran)));
    if (rest.length) {
      const fold = el('details', { className: 'ar-fold', 'data-not-checked': String(rest.length) }, el('summary', { text: NOT_CHECKED_FOLD(rest.length) }));
      fold.appendChild(table(`Section ${s.n}: not checked on this scan`, head, rows(rest)));
      d.appendChild(ran.length ? fold : table(`Section ${s.n}: ${s.title}`, head, rows(rest)));
    }
    return d;
  };
  const browserOnly = [];
  for (const s of a.sections ?? []) {
    const n = browserOnlyChecks(s);
    if (n) browserOnly.push([s, n]);
    else box.appendChild(section(s));
  }
  if (browserOnly.length) {
    const group = el('div', { className: 'ar-needs-browser', 'data-evidence': 'needs-browser' });
    group.appendChild(el('h4', { text: NEEDS_BROWSER_HEAD }));
    group.appendChild(p(NEEDS_BROWSER_NOTE, 'body ar-mute ar-small'));
    for (const [s, n] of browserOnly) group.appendChild(section(s, n));
    box.appendChild(group);
  }
  return box;
}
