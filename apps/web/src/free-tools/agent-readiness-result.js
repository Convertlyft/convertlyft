/**
 * THE FREE /agent-readiness TOOL'S RESULT (S39), on the marketing site.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * THE ROOM'S RULES, NOT A SECOND ENGINE
 * ────────────────────────────────────────────────────────────────────────────
 * The page (Home Page/site/agent-readiness.html) runs the free scan on the
 * same wire as /seo-audit (seo-audit.js). When the scan is done, this reads
 * what it found about AI agents from the crawler (GET /api/scan/agent-readiness:
 * the static and probe tiers, never the browser's) and lays it out. It computes
 * nothing about the site. Everything it shows goes through the code the room's
 * Pages › AI agents area (S38) runs:
 *
 *   - agentRoom() (agent-room.js) shapes the crawler's answer — the copy gate
 *     on the 103 checks and on each page's findings, the site-text guard on
 *     every string the site wrote, the crawler's document rule — fed a crawl
 *     built from the public answer by crawlOf() below;
 *   - agent-words.js says each state, the level, the ladder, the formula and
 *     the header in the room's exact words;
 *   - ai-agents.js (S15) groups the AI-agent table into training, search and
 *     asked-for, and says each row's two states.
 *
 * So the level a stranger reads here is the crawler's stored level for the run
 * id in the address bar, and the words around it are the room's.
 *
 * ────────────────────────────────────────────────────────────────────────────
 * TEXT ONLY
 * ────────────────────────────────────────────────────────────────────────────
 * Every node below is built with createElement and filled with textContent.
 * Nothing is parsed as HTML, nothing the site wrote becomes a link, and the one
 * site-written string the crawler serves — a tool form's name — passes the
 * room's siteText guard (capped, control and bidirectional characters out)
 * before it is set. Nothing here reaches a model.
 *
 * BUILT, NOT COPIED: scripts/build-public-tools.mjs bundles this module for the
 * browser into the marketing site at deploy, so the room's modules are
 * imported, never pasted.
 */

import { agentRoom, siteText, SITE_TEXT_CAPS } from '../dashboard/seo/agent-room';
import {
  FINDING_GROUP_LABELS, READINESS_MESSAGES, freeCountsLine, heldFindingsLine, plural,
} from '../dashboard/seo/agent-words';
import { pathOf } from '../dashboard/seo/labels';
import { HOW_MEASURED, scriptSigns, scriptToolsLikely } from '../dashboard/seo/agent-next';
// The room's own reader of the crawler's answer. seo-spider-client.mjs imports
// nothing and the bundle keeps only what is used: no transport code ships.
import { agentReadinessOf } from '../../seo-spider-client.mjs';
import { el, p } from './agent-readiness-dom';
import { changes, lead, mcp, tiles } from './agent-readiness-owner';
import { agents } from './agent-readiness-agents';
import { FIRST_DONE, FIRST_STILL, QUIET_STATES, SCRIPT_TOOLS_NOTE, firstCard, foldFirst, holdRun, loadFirst, robotsLine, syncCardScripts, webmcpFirstAnswer } from './agent-readiness-first';
import { FREE_SCAN_NEVER_CALLS, checks, header, level, pillars, sitemapLine } from './agent-readiness-evidence';

// Moved with the split (CVL-558 review); still answered from here for the page and its tests.
export { FREE_SCAN_NEVER_CALLS, sitemapLine };
export { FIRST_DONE, FIRST_STILL, SCRIPT_TOOLS_NOTE, loadFirst, robotsLine, webmcpFirstAnswer };

/**
 * Why there is no level, by the reason the room's reader gave (agentReadinessOf
 * decides the reason; these say it on a public page, where the read happened
 * just now and "this room" means nothing). "No report" is the room's sentence.
 */
export const FREE_MESSAGES = Object.freeze({
  'no-report': READINESS_MESSAGES['no-report'],
  'no-assessment': 'The crawler’s report for this scan carries no agent level this page can read, so none is shown. That is not a clean result.',
  unread: 'The crawler did not answer when this page asked for the result. Reload the page to try again: the scan itself is kept.',
});

/**
 * The crawler's public answer as the room's crawl, so agentRoom() reads it
 * exactly as it reads a workspace's. `webmcp` is null on every row: the browser
 * verdict is not in a free scan's answer (it is behind signup), and agentRoom
 * reads a missing verdict as "not assessed", never as "no tools".
 */
export function crawlOf(view) {
  return {
    status: 'done',
    finishedAt: view?.finishedAt ?? null,
    pages: (view?.pages ?? []).map((p) => ({
      url: p.url, statusCode: p.statusCode, bodyAudited: p.bodyAudited, checks: p.checks ?? {}, webmcp: null,
    })),
    summary: {
      agentReadiness: view?.assessment
        ? { assessment: view.assessment, reason: null }
        : { assessment: null, reason: 'no-assessment' },
      crawler: view?.crawler ?? null,
    },
  };
}

/**
 * The pages to list under "WebMCP tools in your HTML": every page whose HTML
 * declares a tool form, or that carries a form, gating or safety finding —
 * with agentRoom()'s gated findings, and the declared names through siteText.
 */
export function formToolPages(view, room) {
  const byUrl = new Map((room.webmcp?.pages ?? []).map((p) => [p.url, p]));
  return (view?.pages ?? [])
    .map((p) => {
      const judged = byUrl.get(p.url);
      return {
        url: p.url,
        path: siteText(pathOf(String(p.url ?? '')), SITE_TEXT_CAPS.script),
        tools: Array.isArray(p.formTools) ? p.formTools.map((n) => siteText(n, SITE_TEXT_CAPS.name)) : null,
        signs: scriptSigns([p]),
        findings: judged?.findings ?? {},
        held: judged?.held ?? 0,
      };
    })
    .filter((p) => (p.tools?.length ?? 0) > 0 || p.held > 0 || Object.values(p.findings).some((l) => l.length > 0));
}

/** W-4 S3 (decision 15): the crawler's one tool report, plus what this scan could not read. No state is decided here. */
export function webmcpAnswer(view) {
  const unread = (view?.pages ?? []).filter((pg) => !Array.isArray(pg.formTools)).length;
  const sm = sitemapLine(view);
  const tail = (sm ? ` ${sm}` : '') + (unread ? ` The HTML of ${plural(unread, 'page', 'pages')} is no longer kept, so ${unread === 1 ? 'its' : 'their'} tool forms cannot be listed.` : '');
  return `${view?.toolReport?.line ?? 'No tool form is counted.'}${tail}`;
}

// ── CVL-558: what an owner can act on, first ────────────────────────────────

/** `answered`: /webmcp says the report's line just above (#webmcpAnswer), so the block does not say it again. */
function forms(view, room, answered = false) {
  const box = el('section', { className: 'ar-block', 'aria-labelledby': 'ar-forms', 'data-evidence': 'webmcp-forms' });
  box.appendChild(el('h3', { id: 'ar-forms', text: 'WebMCP tools in your HTML' }));
  box.appendChild(p('A form with a toolname and a tooldescription is a WebMCP tool an agent in Chrome can fill in. These are the tool forms your HTML declares, and what the scan found wrong with them.', 'body ar-mute'));
  const pages = formToolPages(view, room);
  // CVL-542: no page declares a tool form, but a script likely registers tools. Said whether or not pages are listed for
  // their findings, and whether or not some page's HTML is gone: it is never left out of the block.
  const likely = view?.toolReport?.state === 'likely';
  if (likely && !answered) box.appendChild(el('p', { className: 'body', 'data-empty-reason': 'script-tools-likely', text: view.toolReport.line }));
  // A page whose HTML the crawler no longer keeps (it clears a scan's pages
  // after a day) cannot be re-read for tool names: said once, and never
  // turned into "no tool forms".
  const unread = (view?.pages ?? []).filter((pg) => pg.formTools === null).length;
  if (unread) {
    box.appendChild(el('p', {
      className: 'body', 'data-empty-reason': 'tool-forms-not-stored',
      text: `The HTML of ${plural(unread, 'page', 'pages')} is no longer kept by the crawler, so ${unread === 1 ? 'its' : 'their'} tool forms cannot be listed by name; what the scan found on them is still counted in the checks.`,
    }));
  }
  if (!pages.length) {
    if (!unread && !likely) box.appendChild(el('p', { className: 'body', 'data-empty-reason': 'no-tool-forms', text: 'No page this scan read declares a WebMCP tool form.' }));
    return box;
  }
  for (const pg of pages) {
    const item = el('div', { className: 'ar-page', 'data-page': pg.path });
    item.appendChild(el('p', { className: 'ar-path', text: pg.path }));
    item.appendChild(p(pg.tools === null
      ? 'Its tool forms could not be listed by name.'
      : pg.tools.length ? `Tool forms: ${pg.tools.join(', ')}`
        // CVL-542: a page whose code shows a script registering tools says so, beside its findings.
        : pg.signs.length ? `No tool form, but script tools are likely here (${pg.signs.slice(0, 3).join('; ')}).` : 'No tool form a browser would register.', 'body'));
    for (const [group, label] of Object.entries(FINDING_GROUP_LABELS)) {
      const list = pg.findings[group] ?? [];
      if (!list.length) continue;
      item.appendChild(p(label, 'body ar-mute ar-small'));
      const ul = el('ul');
      for (const f of list) ul.appendChild(el('li', { 'data-issue': f.id, text: f.title }));
      item.appendChild(ul);
    }
    if (pg.held) item.appendChild(p(heldFindingsLine(pg.held, 'page'), 'body ar-mute ar-small'));
    box.appendChild(item);
  }
  return box;
}

/**
 * CVL-558 (owner, 2026-10-28): /agent-readiness opens on what an owner can act on — one sentence, the checks passed
 * beside how many were checked, the next changes, the MCP answer — then the evidence. The agent level, the pillars,
 * the formula and the crawler's revision move into one closed "How this was measured" block: still on the page, never
 * in front of the answer.
 */
function renderOwnerFirst(root, view, room) {
  const r = room.readiness;
  if (r?.reason) {
    root.appendChild(el('p', { className: 'body', 'data-empty-reason': r.reason, text: FREE_MESSAGES[r.reason] ?? FREE_MESSAGES['no-assessment'] }));
  } else if (r) {
    if (r.partial) root.appendChild(p(`This covers part of the site only: ${r.partial}.`));
    root.appendChild(lead(r, view));
    root.appendChild(tiles(r));
    root.appendChild(changes(r, view));
    root.appendChild(mcp(r));
  }
  root.appendChild(agents(view.aiAccess ?? null));
  root.appendChild(forms(view, room));
  if (r && !r.reason) root.appendChild(checks(r, true));
  const how = el('details', { className: 'ar-details ar-how', id: 'arHow', 'data-evidence': 'how-measured' }, el('summary', { text: HOW_MEASURED }));
  how.appendChild(header(room, view, false));
  if (r?.counts && !r.reason) {
    how.appendChild(p(freeCountsLine(r), 'body ar-mute ar-small ar-counts'));
    // The crawler counts a problem held back by the copy gate as found; the tally above counts it as not checked.
    const held = (r.sections ?? []).flatMap((x) => x.checks).filter((c) => c.state === 'found' && c.held).length;
    if (held) how.appendChild(p(`${heldFindingsLine(held, 'scan')} The line above counts ${held === 1 ? 'it' : 'them'} as found; the count at the top, as not checked.`, 'body ar-mute ar-small ar-counts'));
  }
  if (r && !r.reason) {
    how.appendChild(level(r));
    how.appendChild(pillars(r));
  }
  root.appendChild(how);
  return room;
}

/** The whole result, into `root`. `view` is the crawler's public answer. */
export function renderAgentReadiness(root, view) {
  root.textContent = '';
  const room = agentRoom(crawlOf(view));
  // /webmcp reads the same result for its tool forms first (data-focus).
  const webmcpFirst = root.getAttribute('data-focus') === 'webmcp';
  root.appendChild(el('h2', { id: 'resultHead', text: webmcpFirst ? 'Your WebMCP tools, and what AI agents can use' : 'What AI agents can reach, read and use' }));
  if (!webmcpFirst) return renderOwnerFirst(root, view, room);
  // /webmcp: the plain answer about its tool forms leads (CVL-388); the agent level and its pillars are about the whole
  // site, so they sit in a closed details block under it.
  root.appendChild(header(room, view, true));
  const box = forms(view, room, true);
  if (view?.toolReport?.state) box.setAttribute('data-tool-state', view.toolReport.state);
  box.insertBefore(el('p', { className: 'body', id: 'webmcpAnswer', text: webmcpAnswer(view) }), box.children[1] ?? null);
  // What a free scan cannot see, said where the answer is, not as a "Not assessed" pillar further down. CVL-542: one
  // next step wherever "script tools are likely" shows. A site with no tool forms says it in the answer and the block,
  // with the step, so the note is left out. On a forms site a listed row says it with no step: the step takes the
  // note's place, for those rows' signs. The first card repeats this line (#webmcpScripts).
  const anyForms = (view?.pages ?? []).some((pg) => Array.isArray(pg.formTools) && pg.formTools.length > 0);
  const rows = new Set(formToolPages(view, room).filter((pg) => pg.tools?.length === 0 && pg.signs.length).map((pg) => pg.url));
  const rowsLikely = anyForms ? scriptToolsLikely((view?.pages ?? []).filter((pg) => rows.has(pg.url))) : '';
  const scripts = QUIET_STATES.has(view?.toolReport?.state) ? '' : rowsLikely ? `${rowsLikely[0].toUpperCase()}${rowsLikely.slice(1)}.` : SCRIPT_TOOLS_NOTE;
  if (scripts) box.insertBefore(el('p', { className: 'body ar-mute', id: 'webmcpScripts', 'data-first': 'scripts', text: scripts }), box.children[2] ?? null);
  root.appendChild(box);
  const r = room.readiness;
  const rating = el('details', { className: 'ar-details', 'data-evidence': 'site-rating' },
    el('summary', { text: 'How AI-ready the whole site is: its agent level and the checks behind it' }));
  if (r?.reason) {
    rating.appendChild(el('p', { className: 'body', 'data-empty-reason': r.reason, text: FREE_MESSAGES[r.reason] ?? FREE_MESSAGES['no-assessment'] }));
  } else if (r) {
    if (r.partial) rating.appendChild(p(`This covers part of the site only: ${r.partial}.`));
    rating.appendChild(level(r));
    rating.appendChild(pillars(r));
  }
  if (rating.childNodes.length > 1) root.appendChild(rating);
  root.appendChild(agents(view.aiAccess ?? null));
  if (r && !r.reason) rating.appendChild(checks(r));
  return room;
}

// ── the page hook ───────────────────────────────────────────────────────────
//
// seo-audit.js calls window.CvlScanResult.render(summary, { spider, scanId })
// when the stream's summary frame arrives, and .notify(ok, target) at the end.
// This page keeps seo-audit-result.js's page log and notification check, and
// answers those two for itself.

/** What the page says while it reads, and when there is no result: the
 *  room's words for the reason, never a level. */
function say(root, text, reason) {
  root.textContent = '';
  // CVL-558: whatever the page ends on, the sign-up wall the first answer hid comes back with it.
  if (reason) root.ownerDocument?.getElementById('gate')?.classList.remove('hidden');
  root.removeAttribute('data-scan-id');
  root.appendChild(el('h2', { id: 'resultHead', text: 'What AI agents can reach, read and use' }));
  root.appendChild(el('p', { className: 'body', ...(reason ? { 'data-empty-reason': reason } : {}), text }));
}

/**
 * Read the crawler's answer for one scan and lay it out.
 *
 * THE ROOM'S READER DECIDES WHAT THE ANSWER IS (agentReadinessOf, from
 * seo-spider-client.mjs, which the poll and the free-scan claim use): a 404 or
 * 409 is "no report", anything else that is not a 200 is "could not be read",
 * and an assessment under a contract this app does not know is "no
 * assessment" — so the page and the room can never read one answer two ways.
 * The AI-agent table and the tool forms do not depend on the assessment's
 * contract and are shown whenever the crawler answered 200.
 *
 * `isCurrent` lets the caller drop an answer that arrives after a newer read
 * started (a stream that reconnects replays its summary, and so asks again).
 */
/** CVL-388 free tools: a read that failed for a reason that passes (no answer, 409 not finished yet, a 5xx) is asked
 *  again, up to three more times, 1 s, 2 s, 4 s apart. Any other answer is final. */
const RETRY_MS = [1000, 2000, 4000];
const transient = (res) => !res || res.status === 409 || res.status >= 500;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

export async function loadAndRender(doc, ctx, fetchImpl = fetch, isCurrent = () => true, wait = pause) {
  const root = doc.getElementById('agentResult');
  const result = doc.getElementById('result');
  if (!root || !result) return null;
  result.classList.remove('hidden');
  if (root.getAttribute('data-scan-id') !== ctx.scanId && !doc.getElementById('arFirst')) say(root, 'Reading what the scan found about AI agents…');
  let res = null;
  let body = null;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetchImpl(`${ctx.spider}/api/scan/agent-readiness?scanId=${encodeURIComponent(ctx.scanId)}`);
      try { body = await res.json(); } catch { body = null; }
    } catch {
      res = null;
    }
    if (!transient(res) || attempt >= RETRY_MS.length || !isCurrent()) break;
    await wait(RETRY_MS[attempt]);
  }
  if (!isCurrent()) return null;
  const read = agentReadinessOf(res ? { status: res.status, body } : null);
  if (res?.status !== 200 || !body) {
    say(root, FREE_MESSAGES[read.reason] ?? FREE_MESSAGES.unread, read.reason ?? 'unread');
    return null;
  }
  try {
    const room = renderAgentReadiness(root, { ...body, assessment: read.assessment, reason: read.reason, sitemap: ctx.sitemap ?? null });
    // CVL-742: the card's new head and its fold, below, move the run as one change; a run in view stays put.
    holdRun(doc, () => {
      // CVL-446: the card above the run now heads with the whole site's answer, not the homepage's.
      const head = doc.querySelector('#webmcpFirst [data-first="answer"]');
      const site = doc.getElementById('webmcpAnswer');
      if (head && site) { head.textContent = site.textContent; syncCardScripts(doc, head); }
      // The run id the result belongs to, on the page: the story's proof is that
      // it is the spider's.
      root.setAttribute('data-scan-id', String(body.scanId ?? ''));
      foldFirst(doc); // owner Q34: /webmcp's first answer folds to "Quick answer" now the full result is here
    });
    doc.getElementById('gate')?.classList.remove('hidden');
    // Owner 31 Oct: the result is never scrolled to (CVL-558 did, on /agent-readiness); the visitor scrolls.
    return room;
  } catch {
    // An answer this page cannot lay out is said, never left at "Reading…".
    say(root, FREE_MESSAGES.unread, 'unread');
    return null;
  }
}

/** Take over `render` and `notify` on the page's CvlScanResult, keeping the
 *  page log and the notification check seo-audit-result.js put there. */
export function install(win) {
  const base = win.CvlScanResult ?? {};
  let reads = 0;
  let firsts = 0;
  // The scan's summary frame: only its sitemap count is read here (CVL-446), for the run it came from.
  let summary = null;
  // This scan's `done` has fired, and its homepage answer once known: the card then never says "checking".
  let finished = false;
  let firstBody = null;
  win.CvlScanResult = {
    ...base,
    // The SEO summary frame is not this page's result: /seo-audit's renderer
    // writes into elements this page does not have, so it is answered with
    // nothing here.
    render(d) { summary = d ?? null; },
    // CVL-1060: the press itself (seo-audit.js start), before the crawler answers: the first card takes its place in the
    // press's own frame. Placed only from started(), it came with the answer, 0.8 s or more later on a real network, and
    // #result pushed the page down (0.11 at 1280).
    pressed() {
      const root = win.document.getElementById('agentResult');
      if (root && root.getAttribute('data-focus') !== 'webmcp') firstCard(win.document, { pending: true, runStatus: 'running' });
    },
    // A scan started (seo-audit.js listen): /webmcp asks for its first answer while the scan runs.
    started(ctx) {
      if (!ctx?.scanId || !ctx?.spider) return;
      if (!win.document.getElementById('agentResult')) return;
      const ticket = ++firsts;
      // CVL-558: the card takes its place as the button is pressed (pressed, CVL-1060), so the answer filling it later
      // moves nothing. A scan with no press (a result link opened again) places it here.
      if (win.document.getElementById('agentResult')?.getAttribute('data-focus') !== 'webmcp' && !win.document.getElementById('arFirst')) firstCard(win.document, { pending: true, runStatus: 'running' });
      void loadFirst(win.document, { ...ctx, finished: () => finished }, win.fetch.bind(win), () => ticket === firsts)
        .then((body) => { if (ticket === firsts && body) firstBody = body; });
    },
    reset() {
      firsts++;
      // An older scan's full read still retrying is dropped too: it never writes into this scan's page (#1457 review).
      reads++;
      summary = null;
      finished = false;
      firstBody = null;
      win.document.getElementById('webmcpFirst')?.remove();
      // The last scan's whole-site answer is never the next scan's headline (CVL-446).
      win.document.getElementById('webmcpAnswer')?.remove();
      win.document.getElementById('arFirst')?.remove();
      // The last scan's result id goes with it, or the next scan's first answer would think it already had one.
      win.document.getElementById('agentResult')?.removeAttribute('data-scan-id');
      base.reset?.();
    },
    // The scan is done (seo-audit.js calls this from its `done` frame, which
    // the crawler sends whether or not it could build the SEO summary): read
    // the result. A newer read always wins over an older, slower one.
    done(ctx) {
      if (!ctx?.scanId || !ctx?.spider) return;
      finished = true;
      // /agent-readiness: the full read owns the result now; the homepage poll stops, so a late answer never scrolls it.
      if (win.document.getElementById('agentResult')?.getAttribute('data-focus') !== 'webmcp') {
        firsts++;
        // A scan pressed here keeps its run card open, so its "While it runs:" offer is said without the "while" once the
        // scan is done (a finished scan's link folds the card, offer and all: seo-audit.js runStays).
        const offer = win.document.getElementById('tryWhile');
        const [lead, link, tail] = offer ? [...offer.childNodes] : [];
        if (lead?.nodeType === 3 && /^While it runs: /.test(lead.textContent) && link && tail?.nodeType === 3) {
          lead.textContent = '';
          link.textContent = 'Try the dashboard on sample data';
          tail.textContent = ' (opens in a new tab).';
        }
      }
      // Said as finished before the full read: if that read fails, the card still never says "checking" (#1457 review).
      const rest = win.document.querySelector('#webmcpFirst [data-first="rest"], #arFirst [data-first="rest"]');
      if (rest) rest.textContent = FIRST_DONE;
      const answer = win.document.querySelector('#webmcpFirst [data-first="answer"]');
      if (answer && firstBody && !win.document.getElementById('webmcpAnswer')) answer.textContent = webmcpFirstAnswer({ ...firstBody, runStatus: 'done' });
      const ticket = ++reads;
      const sitemap = summary && summary.runId === ctx.scanId && Number.isFinite(summary.sitemapDeclared)
        ? { declared: summary.sitemapDeclared, lowerBound: summary.sitemapDeclaredIsLowerBound === true } : null;
      void loadAndRender(win.document, { spider: ctx.spider, scanId: ctx.scanId, sitemap }, win.fetch.bind(win), () => ticket === reads);
    },
    // CVL-558: the scan stopped before it finished (seo-audit.js's non-done end): the first answer's place gives way to
    // the run note, which says why, and the wall comes back.
    stopped() {
      // /webmcp keeps its homepage poll: its card still shows a late answer after an early stop, as before CVL-558.
      if (win.document.getElementById('agentResult')?.getAttribute('data-focus') === 'webmcp') return;
      firsts++;
      win.document.getElementById('arFirst')?.remove();
      win.document.getElementById('gate')?.classList.remove('hidden');
      const root = win.document.getElementById('agentResult');
      if (root && !root.getAttribute('data-scan-id') && !root.childElementCount) win.document.getElementById('result')?.classList.add('hidden');
    },
    notify(ok, target) {
      try {
        const host = String(target || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
        const n = ok
          ? new win.Notification('Your agent-readiness check is done', { body: `${host ? `${host}: ` : ''}the result is ready.` })
          : new win.Notification('Your agent-readiness check stopped', { body: `${host ? `${host}: ` : ''}it did not finish. The page says why.` });
        n.onclick = () => { win.focus(); n.close(); };
      } catch { /* a browser that only notifies from a service worker */ }
    },
  };
}

// In the page, the bundle (an IIFE) installs itself as it loads, after
// seo-audit-result.js and before seo-audit.js.
if (typeof window !== 'undefined' && typeof document !== 'undefined') install(window);
