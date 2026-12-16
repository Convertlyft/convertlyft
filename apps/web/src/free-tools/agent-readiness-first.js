/**
 * CVL-388 / CVL-558 / CVL-563 — THE FIRST ANSWER, from the homepage alone, in seconds (the crawler's
 * /api/scan/webmcp-first), split out of agent-readiness-result.js. Text only: createElement and textContent.
 */
import { FREE_SCAN_PAGES } from '../../../../packages/db/src/free-scan';
import { AGENT_STILL, FIRST_LLMS, FIRST_MCP, FIRST_SHELL, READING_HOME } from '../dashboard/seo/agent-next';
import { el } from './agent-readiness-dom';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
/** The homepage poll: every second, for a minute. */
const POLL_MS = 1000;
const POLL_TRIES = 60;
/** CVL-563: the agent-file poll backs off 1 s, 2 s, 4 s, then stays at 4 s. */
const FILES_MAX_MS = 4 * POLL_MS;
/** CVL-563: the lines the crawler's early read fills in, in card order: [data-first, field, words]. */
const AGENT_FILES = [['llms', 'llmsTxt', FIRST_LLMS], ['mcp', 'mcpCatalog', FIRST_MCP]];

/** CVL-563: said only when the crawler says it (a boolean); an older crawler sends nothing and nothing is said. */
const fileLine = (first, [tag, key, words]) =>
  (typeof first?.[key] === 'boolean' ? el('p', { className: 'body ar-small', 'data-first': tag, text: words[first[key]] }) : null);

/**
 * CVL-388 FREE TOOLS — /webmcp's FIRST ANSWER, from the homepage alone, in seconds (the crawler's
 * /api/scan/webmcp-first, served while the rest of the scan runs). Plain words; the codes stay in the full result.
 */
export const SCRIPT_TOOLS_NOTE = 'Tools a script registers (document.modelContext.registerTool) are not checked on a free scan: '
  + 'it reads your pages without running their scripts. A signed-in check that loads your pages in Chrome can see them.';
export const FIRST_STILL = `Still checking the rest: the tool forms on up to ${FREE_SCAN_PAGES} pages, what is wrong with each, and what AI agents get. `
  + 'They appear below when the scan finishes.';
export const FIRST_DONE = 'The full check is below.';


/** Whether an answer on screen says script tools are likely: then it carries the next step, and the note is not said too. */
const saysLikely = (text) => /script tools are likely/i.test(text ?? '');

/** CVL-542: the card's scripts line under the answer it shows: none when that answer says script tools are likely (it
 *  carries the next step); once the full result is on the page, the result's own scripts line (one next step on the
 *  screen); before that, the note. */
/** W-4 S3: states where Chrome's own list, or "likely", already answers what a free scan cannot see: the note would
 *  contradict them. */
export const QUIET_STATES = new Set(['works', 'off', 'likely']);
/** The full result's tool state once THIS scan's result is on the page (#webmcpAnswer, as headline() reads it: a new
 *  scan removes it and leaves the last result's block), else the homepage's. */
const stateOf = (doc, first) => (doc.getElementById('webmcpAnswer') ? doc.querySelector('[data-tool-state]')?.getAttribute('data-tool-state') : null) ?? first?.toolReport?.state;
const cardScripts = (doc, answer, state) => (saysLikely(answer) || QUIET_STATES.has(state) ? '' : doc.getElementById('webmcpScripts')?.textContent || SCRIPT_TOOLS_NOTE);

/** CVL-446 / CVL-542: when the card's answer becomes the whole site's, its scripts line follows it, so the card never
 *  loses every script word, and never says the note beside a result that gives the next step. */
export function syncCardScripts(doc, head) {
  const card = head.parentNode;
  const text = cardScripts(doc, head.textContent, stateOf(doc));
  let line = card.querySelector('[data-first="scripts"]');
  if (!text) { line?.remove(); return; }
  if (!line) { line = el('p', { className: 'body ar-small ar-mute', 'data-first': 'scripts' }); card.querySelector('[data-first="robots"]')?.after(line); }
  line.textContent = text;
}

/** W-4 S3 (decision 15): the crawler's one tool report, from the homepage while the scan runs. Nothing is decided here. */
export function webmcpFirstAnswer(first) {
  const line = first?.toolReport?.line;
  // No report is the crawler's silence, not a fact about the site: said plainly, blaming nothing.
  if (!line) return 'This scan sent no answer about your tools yet.';
  // CVL-446: while the scan runs this is the homepage alone, and says so; the whole site's answer replaces it at the end.
  return first?.runStatus === 'running' ? `Your homepage so far: ${line} Checking the rest of the site…` : line;
}

/**
 * CVL-446: the headline, once the full result is on the page, is the whole site's answer — the same sentence the
 * full check says (#webmcpAnswer, from webmcpAnswer()), so the two can never disagree. Before that, the homepage's.
 */
function headline(doc, first) {
  return doc.getElementById('webmcpAnswer')?.textContent || webmcpFirstAnswer(first);
}

export function robotsLine(first) {
  const r = first?.robotsTxt;
  return `robots.txt: ${r === true ? 'found' : r === false ? 'not found' : 'not known yet'}.`;
}

/** The card, above the run, so the answer is the first thing on the screen once it is known. */
export function firstCard(doc, first) {
  const root = doc.getElementById('agentResult');
  const agentPage = root?.getAttribute('data-focus') !== 'webmcp';
  // CVL-558: on /agent-readiness the first answer is the start of the result itself, in the result's own place, so
  // the full result later grows below it and moves nothing above (a card over the run shifted the page 0.6 to 1.2).
  if (agentPage && root) {
    // Once the scan has finished, the full read owns this place, result or error: a late homepage answer never
    // replaces it (review 2026-10-28).
    if (root.getAttribute('data-scan-id') || first?.runStatus === 'done') return root;
    doc.getElementById('result')?.classList.remove('hidden');
    doc.getElementById('gate')?.classList.add('hidden');
    root.textContent = '';
    root.appendChild(el('div', { id: 'arFirst', 'aria-live': 'polite' },
      el('h2', { id: 'resultHead', text: 'What AI agents can reach, read and use' }),
      el('p', { className: 'ar-headline', 'data-first': 'answer', text: first?.pending ? READING_HOME : webmcpFirstAnswer(first) }),
      el('p', { className: 'body ar-small', 'data-first': 'robots', text: robotsLine(first) }),
      // CVL-563: said only when the crawler says it (a boolean); an older crawler sends nothing and nothing is said.
      typeof first?.homepage?.shell === 'boolean' ? el('p', { className: 'body ar-small', 'data-first': 'shell', text: FIRST_SHELL[first.homepage.shell] }) : null,
      ...AGENT_FILES.map((f) => fileLine(first, f)),
      el('p', { className: 'body ar-small ar-mute', 'data-first': 'rest', text: AGENT_STILL })));
    return root;
  }
  let card = doc.getElementById('webmcpFirst');
  if (!card) {
    card = el('section', { id: 'webmcpFirst', className: 'block', 'aria-live': 'polite' });
    const run = doc.getElementById('run');
    run?.parentNode?.insertBefore(card, run);
  }
  card.textContent = '';
  const answer = first?.pending ? READING_HOME : headline(doc, first);
  const scripts = cardScripts(doc, answer, stateOf(doc, first));
  card.appendChild(el('div', { className: 'card' },
    el('h2', { text: 'Your WebMCP answer' }),
    el('p', { className: 'body', 'data-first': 'answer', text: answer }),
    el('p', { className: 'body ar-small', 'data-first': 'robots', text: robotsLine(first) }),
    // CVL-542: decided from the words shown, so a whole-site answer that landed first never loses both.
    scripts ? el('p', { className: 'body ar-small ar-mute', 'data-first': 'scripts', text: scripts }) : null,
    el('p', { className: 'body ar-small ar-mute', 'data-first': 'rest', text: first?.runStatus === 'running' ? FIRST_STILL : FIRST_DONE })));
  // A late homepage answer after the full result: it lands folded, as the full result left it.
  if (doc.getElementById('agentResult')?.getAttribute('data-scan-id')) foldFirst(doc);
  return card;
}

/** The fold's one line (owner Q34, CVL-580). */
export const QUICK_ANSWER = 'Quick answer';

/**
 * Owner Q34 (CVL-580, 2026-10-29): once the full result has loaded, /webmcp's first-answer card folds to one line,
 * "Quick answer", that opens on a click: open, it repeated the first lines of the full result right under it. While
 * the scan runs it shows open, as before. The card's own nodes move into the fold, so nothing it says is lost.
 */
export function foldFirst(doc) {
  const card = [...(doc.getElementById('webmcpFirst')?.children ?? [])].find((c) => c.classList.contains('card'));
  if (!card || card.tagName === 'DETAILS') return;
  card.replaceWith(el('details', { className: 'card quick-answer' }, el('summary', { text: QUICK_ANSWER }), ...card.childNodes));
}

/**
 * CVL-742 (live check of #2229, 4 Nov): /webmcp's first-answer card sits above the run, so its landing (open or
 * folded) and its fold move the run. A run on screen when `change` runs stays where it was: the view scrolls by what
 * the run moved, at once, so nothing in view jumps. Also at the very top of the page (#2229 review LOW): a small
 * scroll beats the run jumping. A run off screen (the visitor scrolled away) is left alone. Says whether it held.
 */
export function holdRun(doc, change) {
  const run = doc.getElementById('run');
  const win = doc.defaultView;
  const was = run?.getBoundingClientRect?.().top;
  change();
  const moved = was == null ? 0 : run.getBoundingClientRect().top - was;
  if (!moved || !win || was < 0 || was >= win.innerHeight) return false;
  win.scrollBy({ top: moved, behavior: 'instant' });
  return true;
}

/**
 * Ask for the first answer until the homepage is stored: every second, for a minute. A 404 (no such scan) or a
 * scan that ended first stops it; the full result is then the answer. Scrolled into view when it lands below the
 * fold (a phone), never when it is already on screen, and never on /agent-readiness (owner, 31 Oct).
 */
export async function loadFirst(doc, ctx, fetchImpl = fetch, isCurrent = () => true, wait = pause) {
  for (let attempt = 0; attempt < POLL_TRIES && isCurrent(); attempt++) {
    const { res, body } = await askFirst(ctx, fetchImpl);
    if (!isCurrent()) return null;
    if (res?.status === 200 && body) {
      // Once the scan has finished, a homepage answer still marked running is said as finished (#1457 review).
      const finished = !!ctx.finished?.();
      const shown = finished ? { ...body, runStatus: 'done' } : body;
      let card = null;
      // CVL-742 live check (4 Nov): /webmcp's card, landing above the run once the scan has finished (a pressed cached
      // scan, 0.6 s after done live), pushed the run and the result down in view (0.32 at 1440, 0.57 at 390). It lands
      // folded, as the full result about to land leaves it; the page then scrolls to the result (seo-audit.js
      // collapseRun). Live check of #2229 (4 Nov): it also lands before the stored stream (open, the scan not yet
      // finished) and pushed the run as much, so every landing keeps a run in view where it was (holdRun).
      const held = holdRun(doc, () => {
        card = firstCard(doc, shown);
        if (finished && card.id === 'webmcpFirst') foldFirst(doc);
      });
      if (finished && card.id === 'webmcpFirst') return body;
      const top = card.getBoundingClientRect?.().top ?? 0;
      // Owner 31 Oct: /agent-readiness never scrolls by itself; the visitor scrolls, as on /seo-audit (CVL-512).
      const still = doc.body?.getAttribute('data-scan-page') === '/agent-readiness';
      // A held run stays on screen: the card above it is never scrolled to (the visitor scrolls up to it).
      if (!held && !still && (top < 0 || top > (doc.defaultView?.innerHeight ?? Infinity) * 0.6)) card.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
      if (shown.runStatus === 'running' && card.querySelector?.('#arFirst')) await loadAgentFiles(doc, ctx, fetchImpl, isCurrent, wait, body);
      return body;
    }
    if (res && res.status === 404) return null;
    await wait(POLL_MS);
  }
  return null;
}

async function askFirst(ctx, fetchImpl) {
  let res = null;
  let body = null;
  try {
    res = await fetchImpl(`${ctx.spider}/api/scan/webmcp-first?scanId=${encodeURIComponent(ctx.scanId)}`);
    try { body = await res.json(); } catch { body = null; }
  } catch { res = null; }
  return { res, body };
}

/**
 * CVL-563 (#1731 review): the crawler's early read of llms.txt and the MCP catalog lands 100-200 ms after the homepage,
 * so the first answer often has them null. Asked again, backing off to every 4 s for at most the homepage poll's minute,
 * until both are known or the scan ends; each line is added as it lands and nothing else on the card is redrawn. Only
 * on /agent-readiness's card (the /webmcp card does not say them), and only for a field the crawler sends as null.
 */
async function loadAgentFiles(doc, ctx, fetchImpl, isCurrent, wait, body) {
  const card = () => doc.getElementById('arFirst');
  const open = (b) => AGENT_FILES.filter(([tag, key]) => b?.[key] === null && !card()?.querySelector(`[data-first="${tag}"]`));
  for (let waited = 0, ms = POLL_MS; open(body).length && waited + ms <= POLL_TRIES * POLL_MS; waited += ms, ms = Math.min(2 * ms, FILES_MAX_MS)) {
    await wait(ms);
    if (!isCurrent() || ctx.finished?.() || !card()) return;
    const next = await askFirst(ctx, fetchImpl);
    if (!isCurrent() || ctx.finished?.() || !card() || next.res?.status === 404) return;
    if (next.res?.status !== 200 || !next.body) continue;
    // The scan ended: the full read owns this place now, and says both.
    if (next.body.runStatus !== 'running') return;
    for (const f of open(body)) {
      const line = fileLine(next.body, f);
      if (!line) continue;
      const later = AGENT_FILES.slice(AGENT_FILES.indexOf(f) + 1).map(([t]) => `[data-first="${t}"]`).concat('[data-first="rest"]');
      card().insertBefore(line, card().querySelector(later.join(', ')));
    }
    body = next.body;
  }
}
