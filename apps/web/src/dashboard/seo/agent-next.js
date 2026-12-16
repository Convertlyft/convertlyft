/**
 * CVL-558 — WHAT AN OWNER CAN DO NEXT, from one agent-readiness answer.
 *
 * The free /agent-readiness result (src/free-tools/agent-readiness-result.js) leads with this: one sentence, a count of
 * checks passed beside how many were checked, the next three changes, and the MCP answer. It reads the crawler's stored
 * states as agentRoom() gated them, and it computes nothing about the site: a check that did not run is never turned
 * into a claim either way, and a problem whose check type is not proven (held) is never named.
 *
 * Problems found are said in the copy table's own reviewed words (copyFor). The files a site has not set up carry the
 * words below, each with a snippet the owner can paste; a snippet is given only for a published standard whose shape
 * is fixed (llms.txt, schema.org JSON-LD, Content Signals, RFC 9727). The MCP catalog's shape is a draft, so that change
 * names the file and gives no snippet.
 */
import { FREE_SCAN_PAGES } from '../../../../../packages/db/src/free-scan';
import { SEO_ACTION, SEO_SETUP } from '../../../../../packages/db/src/owner-words';
import { copyFor, rendersInRoom } from './copy-table';
import { checkNote, plural } from './agent-words';
import { ROBOTS_WORDS, robotsUnreadWords, rowState } from './ai-agents';
import { SITE_TEXT_CAPS, siteText } from './agent-room';

/** One mark per state, and its words: a colour never travels alone (voice.md). */
export const MARKS = Object.freeze({
  pass: { symbol: '✓', words: 'Passed' },
  fix: { symbol: '●', words: 'To fix' },
  // A fact the crawler recorded (present, or how many) is checked and never a pass: it says what is there, not that it is fine.
  seen: { symbol: '◆', words: 'Recorded' },
  gap: { symbol: '●', words: 'Not set up' },
  none: { symbol: '○', words: 'Not checked' },
});

export function checkMark(c) {
  if (c.state === 'found') return c.held ? 'none' : 'fix';
  if (c.state === 'clean') return 'pass';
  if (c.state === 'fact') return 'seen';
  if (c.state === 'not-adopted') return 'gap';
  return 'none';
}

const checksOf = (a) => (a?.sections ?? []).flatMap((s) => s.checks ?? []);
const stateOf = (a, id) => checksOf(a).find((c) => c.id === id)?.state ?? null;
/** A check's mark by id: a held problem reads as not checked, so it is never named (agentRoom's copy gate). */
const markOf = (a, id) => { const c = checksOf(a).find((x) => x.id === id); return c ? checkMark(c) : 'none'; };

/** Every check in one of four marks; the four always add up to the total. */
export function tally(a) {
  const t = { total: 0, passed: 0, toFix: 0, notSetUp: 0, recorded: 0, notChecked: 0, checked: 0 };
  for (const c of checksOf(a)) {
    t.total++;
    const m = checkMark(c);
    if (m === 'pass') t.passed++;
    else if (m === 'fix') t.toFix++;
    else if (m === 'gap') t.notSetUp++;
    else if (m === 'seen') t.recorded++;
    else t.notChecked++;
  }
  t.checked = t.passed + t.toFix + t.notSetUp + t.recorded;
  return t;
}

/** The free page's own words for what comes first (review 2026-10-28: named here, never typed in the page). */
export const CHANGES_HEAD = (n) => (n > 1 ? `Your next ${n} changes` : n ? 'Your next change' : 'Nothing to change from what this scan checked');
export const NOTHING_CAVEAT = 'That covers only the checks this scan could run; the count above says how many did not run.';
export const COPY_THIS = 'Copy this';
export const COPY_PROMPT = 'Copy a prompt for your coding agent';
export const PROMPT_COPIED = 'Copied: paste it into Claude, Cursor, Lovable or the tool that built your site.';
export const COPIED = SEO_ACTION.copied;
/** The glossary's copyBlocked, and where the text went. */
export const COPY_REFUSED = `${SEO_SETUP.copyBlocked} The text is selected below.`;
export const MCP_HEAD = 'MCP: can an AI agent find your MCP server?';
export const MCP_BLURB = 'An MCP server lets an AI agent use your service directly. These are the files that tell it where one is.';
export const ALL_AGENTS = (n) => `Every agent on our list (${n})`;
export const EXCEPTIONS_CAPTION = 'Agents that were kept out, refused or not asked';
/** /agent-readiness's first answer while the scan runs (CVL-558 S5). */
export const READING_HOME = 'Reading your homepage…';
/** What is still to come while it runs. */
export const AGENT_STILL = `Still checking the rest: up to ${FREE_SCAN_PAGES} pages, the agent files, and each AI agent on our list. `
  + 'The full answer and the next changes appear below when the scan finishes.';
/** The homepage answer's empty-shell line (CVL-563: the crawler's homepage.shell, the signal C-07 reads). */
export const FIRST_SHELL = Object.freeze({
  false: 'Your homepage’s HTML carries its text, so agents that do not run JavaScript can read it.',
  true: 'Your homepage’s HTML is an empty shell filled in by JavaScript, so agents that read only the HTML see little text.',
});
/** The homepage answer's file lines (CVL-563: the crawler's early read; null is not said). */
export const FIRST_LLMS = Object.freeze({ true: 'llms.txt: published.', false: 'llms.txt: not published.' });
export const FIRST_MCP = Object.freeze({ true: 'MCP catalog file: published.', false: 'MCP catalog file (/.well-known/ai-catalog.json): not published.' });
export const NOT_CHECKED_FOLD = (n) => `Not checked on this scan (${n})`;
/** For a problem whose fix text is not reviewed yet. */
export const NO_FIX_TEXT = 'The check row below says what the scan saw on your site.';
export const HOW_MEASURED = 'How this was measured';

/** A section's summary in the same four marks as the tally, so a held check is counted the same way everywhere. */
export function sectionMarksLine(s) {
  const t = tally({ sections: [s] });
  return `${t.passed} passed · ${t.toFix} to fix · ${t.notSetUp} not set up · ${t.recorded} recorded · ${t.notChecked} not checked`;
}

export const tallyLine = (t) => `${t.passed} of ${plural(t.checked, 'check', 'checks')} passed`;
export const coverageLine = (t) => `Checked ${t.checked} of ${t.total}. ${t.toFix} to fix · ${t.notSetUp} not set up · `
  + `${t.recorded} recorded · ${t.notChecked} not checked on this scan.`;

function agentCounts(ai) {
  // Each row's two states come from rowState (ai-agents.js), the rule the tables use for their cells.
  const states = (ai?.agents ?? []).map(rowState);
  const count = (fn) => states.filter(fn).length;
  return {
    n: states.length,
    allowed: count((x) => x.robots === 'allowed'),
    keptOut: count((x) => x.robots === 'blocked'),
    served: count((x) => x.live === 'reachable'),
    refused: count((x) => x.live === 'blocked'),
    unclear: count((x) => x.live === 'undetermined'),
    notAsked: count((x) => x.live === 'not-probed'),
  };
}

/** CVL-542: one of the crawler's script-tool signals (SEO-59) in owner words; a package name is the site's own.
 *  Worded without "the page", since a site-wide sentence names no page. inline-registertool covers provideContext too. */
function signWords(s) {
  if (s === 'inline-registertool') return 'a script in your HTML calls registerTool or provideContext';
  if (s === 'webmcp-polyfill-script' || s === 'polyfill-marker') return 'a WebMCP polyfill is loaded';
  if (s.startsWith('@mcp-b/')) return `a WebMCP helper script is loaded, ${siteText(s, SITE_TEXT_CAPS.name)}`;
  return null;
}

/** A polyfill or @mcp-b helper script: it answers for Chrome where Chrome has no WebMCP of its own (no trial token). */
const isPolyfill = (s) => s === 'webmcp-polyfill-script' || s === 'polyfill-marker' || s.startsWith('@mcp-b/');

/** The signals a page's scriptTools carries when it says likely; a malformed one (no signal) carries none. */
const signalsOf = (pg) => {
  const st = pg?.scriptTools;
  return st?.likely === true && Array.isArray(st.signals) ? st.signals.filter((s) => typeof s === 'string' && s !== '') : [];
};

/**
 * CVL-542: the signs that a script registers tools, which only a browser can list, in owner words, each once (the
 * codes stay in the crawler). Never counted as tools. A page whose HTML could not be read again (null), or that says
 * likely with no signal, gives none; a signal this build has no words for is said generally.
 */
export function scriptSigns(pages) {
  const out = [];
  const add = (w) => { if (!out.includes(w)) out.push(w); };
  for (const pg of pages) {
    const signals = signalsOf(pg);
    if (!signals.length) continue;
    const words = signals.map(signWords).filter(Boolean);
    for (const w of words.length ? words : ['the code shows a WebMCP script']) add(w);
  }
  return out;
}

/**
 * CVL-542: what a free scan can say about them, with the one next step ('' when there are none), said so it is true for
 * every site. The signed-in check "can show": its verdict says active, active-polyfill-only (Chrome's own list empty),
 * inactive (present, off in stock Chrome) or none, and a page outside its render sample, behind a site login, or on a
 * render-off crawl is not read (delta review of PR 1754). It never promises "lists them": a provideContext-only page, or an
 * inline call beside a bundled polyfill, lists nothing. Tools only a polyfill holds are never on Chrome's own list, and
 * the trial-token clause is said only of the trial (the testing flag lists tools without one; shipping is planned).
 */
export function scriptToolsLikely(pages) {
  const words = scriptSigns(pages);
  if (!words.length) return '';
  const signals = pages.flatMap(signalsOf);
  const next = signals.some(isPolyfill)
    ? 'a signed-in check that loads your pages in Chrome can show whether Chrome itself lists them: tools only a polyfill holds are not on Chrome’s own list, and while WebMCP is a Chrome trial, Chrome as your visitors have it lists a page’s tools only if the page carries a valid WebMCP trial token'
    : 'a signed-in check that loads your pages in Chrome can show whether Chrome lists them';
  return `script tools are likely (${words.slice(0, 3).join('; ')}), and ${next}`;
}

/** The one sentence a result opens with. Each clause stands on a measured state; none is said from a missing one. */
export function headline(a, view) {
  const ai = view?.aiAccess ?? null;
  // "Can reach" only when every agent the scan asked as was served; otherwise the measured count, never a claim.
  const ac = ai ? agentCounts(ai) : null;
  const asked = ac ? ac.n - ac.notAsked : 0;
  // The scan only asks as agents robots.txt lets in: the ones it keeps out are said first, and "can reach" is then said
  // of the agents let in, never of AI agents in general (review 2026-10-28).
  const keptOut = ai?.robotsTxt === true ? ac.keptOut : 0;
  const reach = asked > 0 && ac.served === asked;
  const shell = markOf(a, 'C-07');
  const read = shell === 'pass';
  const out = [];
  if (keptOut) out.push(`${keptOut} of the ${ac.n} AI agents we check ${keptOut === 1 ? 'is' : 'are'} kept out by your robots.txt.`);
  if (asked > 0 && !reach) out.push(`${ac.served} of the ${asked} AI agents the scan asked as ${ac.served === 1 ? 'was' : 'were'} served a page.`);
  // "Read" is said only of agents that were served a page: the empty-shell check (C-07) is the crawler's own fetch,
  // so with no agent served it is said of the HTML, never of agents (review 2026-10-28).
  const who = keptOut ? 'The AI agents your robots.txt lets in' : 'AI agents';
  if (reach) out.push(`${who} can ${read ? 'reach and read' : 'reach'} your pages.`);
  else if (ac?.served && read) out.push('The AI agents that were served a page can read it.');
  else if (read) out.push('The HTML your server sends carries the page text.');
  if (shell === 'fix') out.push(reach || ac?.served ? 'They see little text, because your pages are filled in by JavaScript.' : 'Your pages are filled in by JavaScript, so agents that read only the HTML see little text.');
  const mcp = markOf(a, 'D-02');
  const mcpThere = mcp === 'pass' || mcp === 'fix' || mcp === 'seen';
  // Said of the agents only when some were served a page; otherwise of the HTML (review 2026-10-29).
  const served = reach || Boolean(ac?.served);
  if (mcp !== 'none') out.push(mcpThere ? 'An MCP catalog file is published.' : served ? 'They find no MCP catalog file to use.' : 'No MCP catalog file points to an MCP server.');
  // [removed when published: a note that named a real site or a private business detail]
  // shows. This page decides no tool state of its own.
  if (view?.toolReport?.line) out.push(view.toolReport.line);
  return out.length ? out.join(' ') : 'This scan could not tell what AI agents can do on your site.';
}

/** The lines under the sentence: robots.txt and llms.txt, with this scan's numbers. */
export function readLines(a, view) {
  const ai = view?.aiAccess ?? null;
  const lines = [];
  if (ai) {
    const c = agentCounts(ai);
    if (ai.robotsTxt === true) lines.push(`Your robots.txt lets in ${c.allowed} of the ${c.n} AI agents we check; ${c.served} were served a page when the scan asked as them.`);
    else if (ai.robotsTxt === false) lines.push(`No robots.txt was served, so no rule of yours keeps AI agents out; ${c.served} of the ${c.n} agents we check were served a page.`);
    else lines.push(ai.robotsRead?.outcome === 'unreachable' ? robotsUnreadWords(ai.robotsRead) : 'Your robots.txt could not be read on this scan.');
    lines.push(ai.llmsTxt === true ? 'You publish an llms.txt file.' : ai.llmsTxt === false ? 'You publish no llms.txt file.' : 'Whether you publish llms.txt could not be read.');
  }
  return lines;
}

/** Files a site has not set up, most useful first, with the change and a snippet where the standard fixes its shape. */
const GAPS = [
  {
    check: 'C-01',
    applies: (view) => view?.aiAccess?.llmsTxt !== true,
    title: 'Publish an llms.txt file',
    why: 'It is a short, plain list of your most useful pages at one fixed address, for any tool that reads it. It has no proven effect on search rankings or on being cited by AI.',
    how: 'Save this as llms.txt at the top of your site, then replace the summary and the links with your own.',
    snippet: (o) => `# Your site name\n\n> One sentence: what you sell or do, and for whom.\n\n## Main pages\n- [Home](${o}/): what the site is\n- [Pricing](${o}/pricing): what it costs\n- [Contact](${o}/contact): how to reach you\n`,
  },
  {
    check: 'C-08',
    title: 'Describe your business in JSON-LD',
    why: 'Search engines and AI agents read it to tell what the site is and who runs it. No page this scan read carries any.',
    how: 'Add this to the <head> of your homepage, with your own name and logo.',
    snippet: (o) => `<script type="application/ld+json">\n{\n  "@context": "https://schema.org",\n  "@type": "Organization",\n  "name": "Your business name",\n  "url": "${o}/",\n  "logo": "${o}/logo.png"\n}\n</script>`,
  },
  {
    check: 'R-06',
    title: 'Say in robots.txt how AI may use your content',
    why: 'Content Signals say yes or no, separately, to search, to answers built from your pages, and to training. Without them an agent has only "allowed" or "kept out" to go on.',
    how: 'Add this line to robots.txt, under User-agent: *, and set each value yourself: the example is not a recommendation.',
    snippet: () => 'Content-Signal: search=yes, ai-input=yes, ai-train=no',
  },
  {
    check: 'D-02',
    title: 'If you run an MCP server, point to it from /.well-known/ai-catalog.json',
    why: 'That is the file this check asked for. Without it, an AI agent visiting your site has no file that leads it to your server. Skip this if you have no MCP server.',
    how: 'Publish the MCP AI catalog file at /.well-known/ai-catalog.json, listing your server\'s address. The format is a draft, so follow its current text.',
    snippet: null,
  },
  {
    check: 'D-06',
    title: 'If you have a public API, list it at /.well-known/api-catalog',
    why: 'RFC 9727 fixes this address for a list of a site\'s APIs, so an agent can find them without guessing. Skip this if you have no public API.',
    how: 'Serve this at /.well-known/api-catalog with the type application/linkset+json, pointing to your API\'s description.',
    snippet: (o) => `{\n  "linkset": [\n    {\n      "anchor": "${o}/.well-known/api-catalog",\n      "item": [{ "href": "${o}/api" }]\n    }\n  ]\n}`,
  },
];

/** A problem found carries a snippet only where the fix is an attribute or element whose shape is fixed (WebMCP's
 *  declarative form attributes, with the copy table's own example name). */
const FIX_SNIPPETS = {
  'W-D02': '<form toolname="search_flights" tooldescription="Finds flights between two cities on one date.">',
  'W-D03': '<button type="submit">Search</button>',
  'W-D04': '<form toolname="search_flights" tooldescription="Finds flights between two cities on one date.">',
  'W-D05': '<form toolname="search_flights" …>\n<form toolname="book_flight" …>',
};

const SEVERITY = { error: 0, critical: 0, warning: 1, notice: 2, info: 3 };

/** The next changes, at most `limit`: problems found first (worst first), then the most useful files not set up. */
export function nextChanges(a, view, origin, limit = 3) {
  const out = [];
  const found = checksOf(a)
    .filter((c) => checkMark(c) === 'fix')
    .sort((x, y) => (SEVERITY[x.firedAs ?? x.severity] ?? 9) - (SEVERITY[y.firedAs ?? y.severity] ?? 9));
  for (const c of found) {
    // The room's own gate (agentRoom): an id is named only when its copy is reviewed and this crawler build proves it.
    const row = (c.issueIds ?? []).filter((id) => rendersInRoom(id, view?.crawler)).map((id) => copyFor(id)).find((r) => r?.title && r?.howToFix);
    // A problem with no reviewed fix text is still a change to look at, so "to fix" and this list always agree: it is
    // named by what the check looks at, never with words nobody reviewed (review 2026-10-29).
    out.push(row
      ? { check: c.id, kind: 'fix', title: row.title, why: row.why ?? '', how: row.howToFix, snippet: FIX_SNIPPETS[c.id] ?? null }
      : { check: c.id, kind: 'fix', title: c.measures, why: '', how: NO_FIX_TEXT, snippet: null });
  }
  for (const g of GAPS) {
    if (stateOf(a, g.check) !== 'not-adopted' || (g.applies && !g.applies(view))) continue;
    out.push({ check: g.check, kind: 'gap', title: g.title, why: g.why, how: g.how, snippet: g.snippet ? g.snippet(origin) : null });
  }
  return out.slice(0, limit);
}

/** A prompt the owner can paste into a coding agent: the site, each change, and a request to see each one first. */
export function agentPrompt(origin, changes) {
  const steps = changes.map((c, i) => `${i + 1}. ${c.title}. ${c.how}${c.snippet ? `\n${c.snippet}` : ''}`).join('\n\n');
  return `My site is ${origin}. A scan of what AI agents can reach and read on it asked for these changes. `
    + `Make them one at a time, and show me each change before it goes live.\n\n${steps}\n`;
}

/** The MCP answer: the checks about a site advertising an MCP server, in plain words. */
const MCP_CHECKS = [
  ['D-02', 'MCP catalog file (/.well-known/ai-catalog.json)'],
  ['D-03', 'Sign-in details for an MCP server (OAuth protected-resource metadata)'],
  ['D-04', 'MCP Registry proof that the domain is yours'],
  ['D-13', 'Links in your pages or headers that point agents to these files'],
];
const MCP_WORDS = { pass: 'Published', seen: 'Published', fix: 'Published, with a problem', gap: 'Not published', none: 'Not checked on this scan' };

export function mcpRows(a) {
  const rows = MCP_CHECKS.map(([id, label]) => {
    const c = checksOf(a).find((x) => x.id === id);
    const mark = c ? checkMark(c) : 'none';
    // What the crawler saw, when it says (a held problem's note is never shown: checkNote returns nothing for it).
    return { id, label, mark, words: MCP_WORDS[mark], note: c && mark !== 'none' ? checkNote(c) : '' };
  });
  // No check of the 103 asks an advertised server for an answer: said plainly, never left out (review 2026-10-28).
  rows.splice(1, 0, { id: 'mcp-reachable', label: 'MCP server answers when asked', mark: 'none', words: MCP_WORDS.none, note: '' });
  return rows;
}

/** The AI-agent table's one line, and the rows worth showing: every one that is not "allowed and served". */
export function agentExceptions(ai) {
  const c = agentCounts(ai);
  const rows = (ai?.agents ?? []).filter((r) => { const x = rowState(r); return !(x.robots === 'allowed' && x.live === 'reachable'); });
  return {
    // robots.txt is quoted only when the site served one; with none (or none read) the crawler's "allowed" is no rule of
    // the site's, so the line says so in the AI-agent table's own words (ROBOTS_WORDS).
    line: [
      ai?.robotsTxt === true ? `${c.allowed} of ${c.n} agents allowed by robots.txt` : ai?.robotsTxt === false ? ROBOTS_WORDS.none : ROBOTS_WORDS.unknown,
      `${c.served} served when asked`,
      c.refused ? `${c.refused} refused` : '',
      c.unclear ? `${c.unclear} could not be told` : '',
      `${c.notAsked} not asked`,
    ].filter(Boolean).join(' · '),
    rows,
  };
}
