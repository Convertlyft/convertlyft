// The local workbench program. It runs on this machine only and does four jobs:
//   1. serves the screen,
//   2. answers every question through one Answer module (answer.js), from the
//      invented sample (sample.js) or the live database (live.js, read-only),
//      in one shared shape,
//   3. holds "the question on screen" and the terminal link, so a terminal can
//      connect, move the screen and read what is on it (wb.mjs),
//   4. keeps live counts in memory only for a minute (in answer.js), and never on disk.
// Run: node serve.mjs, then open it in a browser and install it as an app (PWA).
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname, join, normalize, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAnswers, plain, statusOf } from './answer.js';
import { createDb, lit } from './db.js';
import { createLive, ownScreenOnly } from './live.js';
import { createHeat } from './heat.js';
import { createRec } from './rec.mjs';
import { readCred } from './db.js';
import { createSample } from './sample.js';
import { describe, move, parse, toHash } from './state.js';
import { dayIso } from './format.js';
import { createTerm } from './term.mjs';
import { createNotes } from './notes.mjs';
import { createAccess } from './access.mjs';
import { MEASURES } from './defs.js';
import { createPreview } from './preview.js';
import { createEdits } from './edits.mjs';
import { handleMcp } from './mcp.mjs';
import { ask as askClaude } from './ask.mjs';
import { createSeo } from './seo.mjs';
import { buildReport, reportHtml, reportText } from './report.js';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT) || 3000;
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
};

// The live source always exists, so its field list is known; without a credential it only refuses to read.
// The checks switch it off (WB_NO_LIVE). WB_CHECK_DB then stands in for the database's API, in check-control.mjs only:
// it must be an address on this machine, and it serves the check's invented sites, never a database.
const dbCheck = process.env.WB_NO_LIVE && /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.WB_CHECK_DB || '') ? process.env.WB_CHECK_DB : null;
const db = dbCheck ? createDb({ api: dbCheck }) : process.env.WB_NO_LIVE ? null : createDb();
const live = createLive(db);
// Replays and click maps played here (rec.mjs): only with a storage key; without one, recordings open in the app as before.
const rec = createRec(db, { url: readCred('SUPABASE_URL'), key: readCred('CONVERTLYFT_SUPABASE_SERVICE_KEY') });
const heat = createHeat(db, live.window, live.windowFor, { ownPlayer: rec.available }); // CVL-1001 (CVL-994: the site's own days): clicks, scroll, friction, outbound, recordings (0607 views)
// CVL-994 B6: a preview can become an edit (edits.mjs). The checks have no editor login: nothing is ever applied there.
const edits = process.env.WB_NO_LIVE ? createEdits({ url: '' }) : createEdits();
const preview = createPreview(db, { dry: edits.ready ? edits.dry : null }); // write PREVIEWS: reads only, see preview.js
const answers = createAnswers({ sample: createSample(), live });
const term = createTerm(undefined, port);
// SEO: DataForSEO and what Convertlyft publishes (seo.mjs). The checks never reach either: WB_CHECK_DFS stands in for
// both in check-control.mjs only, and must be an address on this machine; it brings its own login and a one-cent cap.
const dfsCheck = /^http:\/\/127\.0\.0\.1:\d+$/.test(process.env.WB_CHECK_DFS || '') ? process.env.WB_CHECK_DFS : null;
const seo = createSeo(dfsCheck ? { login: { user: 'check', password: 'check' }, origins: { live: dfsCheck, sandbox: dfsCheck }, site: dfsCheck, cap: 0.01 } : process.env.WB_NO_LIVE ? { login: null, site: null } : {});
let asking = null; // the one Ask question running now (ponytail: one at a time; a queue if several people ask at once)
// A saved analysis gets its site, dates and totals from the Answer module, not from whoever saved it.
const notes = createNotes(process.env.WB_NO_LIVE ? '' : undefined, { fill: (q) => fill(q) }); // checks never write to the database
// The terminal pane's browser files, by name: nothing else under node_modules is ever served.
// Only the scripts the pages load are served: everything the two pages import, followed from their <script> tags.
// Server-only modules (db.js, live.js, answer.js and the rest) are never sent, whoever asks.
function browserScripts() {
  const seen = new Set(), todo = [];
  for (const page of ['index.html', 'term.html', 'play.html', 'rec-player.html']) for (const m of readFileSync(join(root, page), 'utf8').matchAll(/src="\.?\/?([\w.-]+\.js)"/g)) todo.push(m[1]);
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const m of readFileSync(join(root, f), 'utf8').matchAll(/(?:import|from)\s*\(?\s*'\.\/([\w.-]+\.js)'/g)) todo.push(m[1]);
  }
  return seen;
}
const BROWSER_JS = browserScripts();
const PLAYER_PAGES = new Set(['play.html', 'rec-player.html']);
const VENDOR = { '/vendor/xterm.js': '@xterm/xterm/lib/xterm.js', '/vendor/xterm.css': '@xterm/xterm/css/xterm.css', '/vendor/addon-fit.js': '@xterm/addon-fit/lib/addon-fit.js' };
// The question on screen right now. The live unit (port 3000) keeps it in a file, so a restart does not drop the owner's
// window back to sample data under a live analysis; checks and test instances on other ports never read or write it.
const KEPT = port === 3000 ? join(homedir(), '.config', 'cvl-workbench', 'question') : null;
let question = answers.check((() => { try { return KEPT ? readFileSync(KEPT, 'utf8').slice(0, 4000) : ''; } catch { return ''; } })()).question;
const keep = () => { if (KEPT) try { mkdirSync(join(homedir(), '.config', 'cvl-workbench'), { recursive: true, mode: 0o700 }); writeFileSync(KEPT, question, { mode: 0o600 }); } catch { /* not kept: a restart starts on sample */ } };
let active = null; // the window that last reported its question: the terminal moves and reads that one
const screens = new Map(); // open windows (their event stream -> their name), told when a terminal moves the question
const link = { name: null, since: null }; // the terminal that said it is connected
const log = []; // the trail: what the terminal did and what the owner clicked, newest first, in memory only

const tell = (event, body) => { for (const screen of screens.keys()) screen.write(`event: ${event}\ndata: ${JSON.stringify(body)}\n\n`); };
const note = (by, who = 'terminal') => { log.unshift({ at: Date.now(), by: String(by).slice(0, 120), who, question }); log.length = Math.min(log.length, 200); };
// The owner's move, as words: never a visitor id, only that one is opened.
const clicked = (st) => [st.src === 'live' ? 'Live' : 'Sample', describe(st), MEASURES.find((m) => m.key === st.measure)?.label,
  st.compare && 'compared', st.open && (st.open.user ? 'one user opened' : 'users open')].filter(Boolean).join(' · ');
const oops = (code, message) => Object.assign(new Error(message), { code });

/**
 * CVL-1007: the question for a read that NAMES its site (?site=<site id>): the question on screen with that site in it,
 * so the read never depends on, nor moves, whatever the shared screen happens to show. Null when no site is named.
 * [removed when published: a note that named a real site or a private business detail]
 */
async function siteQuestion(ask) {
  const id = ask.get('site');
  if (id == null) return null;
  const s = (await live.listSites()).find((x) => x.id === id);
  if (!s) throw oops(404, 'No live site has that id. List them with: wb sites');
  if (ownScreenOnly(s, parse(question))) throw oops(403, `${s.name} is not read from the terminal or Ask: only from its own screen, when the owner has it open.`);
  return toHash({ ...parse(ask.get('question') ?? question), src: 'live', ws: s.id, open: null });
}
const SITE_FIRST = 'Live data needs a site. Pick one with: wb site <name>';

/** CVL-994 B6: a site's last 20 edits, the audit lines (0615; read by the reader). None before 0615 is applied. */
async function editLines(ws) {
  if (!db) return [];
  try {
    return (await db.query(`select id, kind, sentence, visits, events, approved_by, applied_at, undone_at, undone_by, restored, skipped
      from operator.workbench_edits where workspace_id = ${lit(ws)} order by applied_at desc limit 20`)).rows;
  } catch { return []; }
}

/** The answer to a question that must have numbers: live without a site has none yet. */
async function numbers(q, page = 0) {
  const a = await answers.answer(q, page);
  if (a.needsSite) throw oops(409, `${SITE_FIRST}. There are ${a.sites.length} sites; list them with: wb sites`);
  return a;
}

/** What a saved analysis records about its question, read through the same answer the screen shows. */
async function fill(q) {
  const a = await numbers(toHash({ ...parse(q), open: null }));
  return { question: a.question, site_id: a.view.src === 'live' ? a.view.ws : null, from_date: dayIso(a.from, a.days?.zone), to_date: dayIso(a.to - 1, a.days?.zone),
    totals: { users: a.total.users, visits: a.total.visits, converted: a.total.converted, rate: a.total.rate } };
}

// Only this machine may talk to the workbench. The request must be addressed to
// localhost, and if a web page sent it, that page must be the workbench itself.
const LOCAL = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
// The public name (behind Cloudflare Access, see access.mjs) counts as this machine only once its token is checked.
// WB_CHECK_ACCESS_CERTS stands in for the team's key list in check-control.mjs only; setting it needs the same
// rights as editing this file, and without the public host, team and aud it does nothing.
const access = createAccess(process.env.WB_CHECK_ACCESS_CERTS ? { certs: async () => JSON.parse(process.env.WB_CHECK_ACCESS_CERTS) } : {});
const allowed = (req) => (req.wbSignedIn
  ? !req.headers.origin || req.headers.origin === access.origin
  : LOCAL.test(req.headers.host || '') && (!req.headers.origin || LOCAL.test(req.headers.origin.replace(/^https?:\/\//, ''))));

const json = (res, code, body) => res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));

function readJson(req) {
  if (!/^application\/json/.test(req.headers['content-type'] || '')) return Promise.reject(oops(415, 'Send JSON.'));
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', (chunk) => { text += chunk; if (text.length > 65536) { reject(oops(400, 'Too large.')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(text)); } catch { reject(oops(400, 'That was not JSON.')); } });
    req.on('error', reject);
  });
}

// A move's arguments come from outside: a few short texts, flags or lists of texts, nothing else.
const ARG = (v) => v == null || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 4000) || (Array.isArray(v) && v.length <= 4 && v.every((x) => typeof x === 'string' && x.length <= 200));
const page = (ask) => Math.min(1e6, Math.max(0, Math.floor(Number(ask.get('offset')) || 0)));

/** CVL-994 A6: one Notebook project as a client report (report.js), with the live sites' names. */
async function projectReport(project) {
  const sites = live.available ? await live.listSites().catch(() => []) : [];
  return buildReport(await notes.list(), { project: String(project ?? ''), siteName: (id) => sites.find((s) => s.id === id)?.name ?? null });
}

async function api(req, res, url) {
  if (!allowed(req)) return json(res, 403, { error: 'Only this machine may talk to the workbench.' });
  const path = url.pathname, get = req.method === 'GET', post = req.method === 'POST', ask = url.searchParams;
  // ?rev=0: this one ask without revenue (wb answer --no-revenue); the question on screen is not changed.
  const asked = () => { const q = ask.get('question') ?? question; return ask.get('rev') === '0' ? `${q}${q.includes('?') ? '&' : '?'}rev=0` : q; };

  if (path === '/api/events' && get) {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    const name = ask.get('window');
    screens.set(res, typeof name === 'string' && /^[\w-]{1,40}$/.test(name) ? name : null);
    req.on('close', () => screens.delete(res));
    return;
  }
  if (path === '/api/question' && get) return json(res, 200, { question, screens: screens.size });
  if (path === '/api/question' && post) {
    const body = await readJson(req);
    // A terminal names a move, and it is made here on the question this program holds, so two
    // movers never overwrite each other's change. A window reports its own clicks as a whole question.
    let next;
    if (body.move != null) {
      const args = body.args ?? [];
      if (typeof body.move !== 'string' || !Array.isArray(args) || args.length > 4 || !args.every(ARG)) throw oops(400, 'A move is { move, args }: a name and up to four short arguments.');
      next = move(parse(question), body.move, ...args);
      // CVL-1007: a terminal or Ask never moves the screen onto a site read only from its own screen.
      if (next.src === 'live' && next.ws && next.ws !== parse(question).ws) {
        const s = (await live.listSites()).find((x) => x.id === next.ws);
        if (s && ownScreenOnly(s, parse(question))) throw oops(403, `${s.name} is opened only from its own screen, by the owner; the terminal and Ask do not move there.`);
      }
    } else next = parse(body.question);
    const checked = answers.check(next); // unknown fields and measures fell away in parse; cuts this source lacks fall away here
    const was = question;
    question = checked.question;
    if (question !== was) keep();
    if (!body.by && typeof body.window === 'string' && /^[\w-]{1,40}$/.test(body.window)) active = body.window;
    // A move that names its command came from a terminal: the window it is reading follows it.
    // A window reporting its own clicks is only remembered and put in the trail as the owner's, never echoed back.
    if (!body.by && question !== was) {
      note(clicked(parse(question)), 'owner');
      tell('trail', {});
    }
    if (body.by) {
      if (!link.name) Object.assign(link, { name: 'terminal', since: Date.now() });
      note(body.by);
      // CVL-994 A1: only the window last used follows the terminal. Every other window is told that one moved and reads
      // nothing, so a second tab or a teammate's window never replays the owner's moves. With that window closed, none does.
      const by = String(body.by).slice(0, 120), to = active && [...screens.values()].includes(active) ? active : null;
      for (const [screen, name] of screens) {
        screen.write(name && name === to ? `event: question\ndata: ${JSON.stringify({ question, by, window: to })}\n\n` : `event: moved\ndata: ${JSON.stringify({ by, window: to })}\n\n`);
      }
    }
    return json(res, 200, { question, screens: screens.size, dropped: checked.dropped });
  }
  // Exact links: fixed days and an opened user travel only sealed, and only to a holder of the secret.
  if ((path === '/api/seal' || path === '/api/unseal') && post) {
    if (term.check(req) !== 204) return json(res, 403, { error: 'An exact link (fixed days or an opened user) needs the workbench secret in this browser. Run: node wb.mjs token' });
    const body = await readJson(req);
    if (path === '/api/seal') return json(res, 200, { sealed: term.seal(toHash(parse(body.question))) });
    const text = term.unseal(body.sealed);
    if (!text || !text.startsWith('#/workbench')) return json(res, 400, { error: 'This exact link is broken, or it was made before the workbench secret changed.' });
    return json(res, 200, { question: toHash(parse(text)) });
  }
  // The live terminal: a root shell, so it also needs the secret, which only term.mjs knows.
  if (path === '/api/term/check' && get) { const code = term.check(req); return code === 204 ? res.writeHead(204).end() : json(res, code, { error: term.refusal(code) }); }
  if (path === '/api/term/stream' && get) { if (!term.stream(req, res, ask)) json(res, 403, { error: term.refusal(403) }); return; }
  if (path === '/api/term/input' && post) { const code = term.input(req, await readJson(req)); return code === 204 ? res.writeHead(204).end() : json(res, code, { error: term.refusal(code) }); }
  // A write PREVIEW on the site and days on screen. Nothing is written (preview.js).
  if (path === '/api/preview' && get) {
    const { view } = answers.check(asked());
    if (view.src !== 'live') throw oops(409, 'Previews read live data. Switch with: wb source live, then wb site <name>');
    const { site } = await live.place(view.ws);
    if (!site) throw oops(409, SITE_FIRST);
    const spec = Object.fromEntries([...ask].filter(([k]) => !['kind', 'question'].includes(k)));
    const win = live.window(view.range, view.to);
    const made = await preview(ask.get('kind'), spec, view, win, site.name);
    if (made.edit) {
      made.edit.id = edits.remember({ kind: made.kind, ws: view.ws, site: site.name, spec: made.spec, from: win.from, to: win.to, n: made.edit.n, sentence: made.sentence });
      made.text += `\nTo apply it: open Edits on the screen, signed in (preview ${made.edit.id}, kept 15 minutes).`;
    }
    note(`preview ${made.kind}`, 'ask');
    return json(res, 200, made);
  }
  // CVL-994 B6: the edits of the site on screen, and the previews waiting to be applied. Applying and undoing need the
  // data_edit right (a signed-in address on WB_DATA_EDIT) and an explicit yes; this machine (terminal, Ask) never has it.
  if (path === '/api/edits' && get) {
    const { view } = answers.check(asked());
    const who = req.wbSignedIn ? await access.who(req) : null;
    const ws = view.src === 'live' ? view.ws : null;
    return json(res, 200, { ready: edits.ready, can: edits.can(who), pending: ws ? edits.pending(ws) : [], done: ws ? await editLines(ws) : [] });
  }
  if ((path === '/api/edit/apply' || path === '/api/edit/undo') && post) {
    const body = await readJson(req);
    const who = req.wbSignedIn ? await access.who(req) : null;
    if (!edits.can(who)) throw oops(403, 'Applying or undoing an edit needs the data_edit right: sign in on the public address with an allowed address.');
    if (body.yes !== true) throw oops(400, 'Say yes: an edit changes past visits.');
    if (path === '/api/edit/apply') {
      const r = await edits.apply(body.id, who);
      note(`edit applied: ${r.sentence} (${r.visits} visits)`, 'owner');
      await notes.add({ kind: 'note', title: `Edit applied: ${r.sentence}`.slice(0, 200), created_by: 'owner',
        body: `${r.site}: ${r.visits} visits and ${r.events} of their events changed, ${r.days} days to be re-counted. Undo it in Edits (edit ${r.edit_id}).` }).catch(() => {});
      return json(res, 200, r);
    }
    const r = await edits.undo(body.edit_id, who);
    note(`edit undone: ${r.restored} visits put back, ${r.skipped} changed since and left`, 'owner');
    return json(res, 200, r);
  }
  // Ask: one question to the locked Claude (ask.mjs), its answer streamed back as it comes.
  if (path === '/api/ask' && post) {
    const body = await readJson(req);
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const session = typeof body.session === 'string' && /^[0-9a-f-]{36}$/.test(body.session) ? body.session : null;
    if (!text || text.length > 4000) throw oops(400, 'Ask a question of up to 4,000 characters.');
    if (asking) throw oops(409, 'Ask is still answering the last question. Wait for it, or stop it.');
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    note(`asked: ${text.replace(/\s+/g, ' ').slice(0, 100)}`, 'owner');
    tell('trail', {});
    const send = (ev) => { if (!res.writableEnded) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
    try {
      asking = askClaude(text, session, port, (ev) => { send(ev); if (ev.kind === 'done' || ev.kind === 'error') { asking = null; res.end(); } });
    } catch (e) { asking = null; send({ kind: 'error', text: e.message }); return res.end(); }
    res.on('close', () => { if (asking && !res.writableFinished) { asking(); asking = null; } });
    return;
  }
  // The notebook, shared by the screen and the terminal.
  if (path === '/api/report' && get) { const r = await projectReport(ask.get('project')); return json(res, 200, { report: r, text: reportText(r) }); }
  if (path === '/api/notes' && get) return json(res, 200, { store: notes.store, notes: await notes.list() });
  if (path === '/api/notes' && post) {
    const made = await notes.add(await readJson(req));
    tell('notes', { id: made.id, by: made.created_by });
    return json(res, 201, made);
  }
  if (path === '/api/notes/update' && post) {
    const body = await readJson(req);
    const { id, ...patch } = body;
    const changed = await notes.change(String(id), patch);
    if (!changed) return json(res, 404, { error: 'No note with that id.' });
    tell('notes', { id: changed.id });
    return json(res, 200, changed);
  }
  if (path === '/api/notes/delete' && post) {
    const { id } = await readJson(req);
    if (!(await notes.remove(String(id)))) return json(res, 404, { error: 'No note with that id.' });
    tell('notes', { id, deleted: true });
    return json(res, 200, { id, deleted: true });
  }
  // SEO. Reading the lists and a sandbox run are free. A live run is billed, so it needs the owner: the sign-in under the
  // public name, or the workbench secret (which the locked Ask AI cannot read).
  if (path === '/api/seo/catalogue' && get) return json(res, 200, { available: seo.available, ...seo.catalogue() });
  if (path === '/api/seo/endpoint' && get) { const e = await seo.endpoint(ask.get('m'), ask.get('p')); return e ? json(res, 200, e) : json(res, 404, { error: 'No such endpoint.' }); }
  if (path === '/api/seo/runs' && get) return json(res, 200, await seo.runs());
  if (path === '/api/seo/product' && get) return json(res, 200, await seo.product());
  if (path === '/api/seo/run' && post) {
    const body = await readJson(req);
    // ponytail: every signed-in person is the owner today (Access admits only him). When others are admitted, a billed run needs a right of its own.
    const by = req.wbSignedIn ? 'owner' : term.check(req) === 204 ? 'secret' : null;
    if (body?.mode !== 'sandbox' && !by) return json(res, 403, { error: 'A live DataForSEO call is billed, so it needs the owner: open the workbench at its public address and sign in, or put the workbench secret in this browser (run: node wb.mjs token).' });
    const out = await seo.run(body, by || 'this machine');
    note(`DataForSEO ${out.mode === 'live' ? 'live' : 'sample'}: ${String(body.p).slice(0, 90)}`, 'owner');
    tell('trail', {});
    return json(res, 200, out);
  }
  if (path === '/api/link' && get) return json(res, 200, { ...link, log, live: live.available, command: `${port === 3000 ? '' : `PORT=${port} `}node "${join(root, 'wb.mjs')}" connect claude` });
  if (path === '/api/link' && post) {
    const body = await readJson(req);
    const name = body.name ? String(body.name).replace(/[^\w .-]/g, '').slice(0, 24) : null;
    const was = link.name;
    Object.assign(link, { name, since: name ? Date.now() : null });
    note(name ? `${name} connected` : `${was || 'terminal'} disconnected`);
    tell('link', { note: name ? `${name} connected from a terminal` : 'The terminal disconnected' });
    return json(res, 200, { ...link, screens: screens.size });
  }
  // The two reads. The screen and the terminal ask the same Answer module, so the same question is one read.
  if (path === '/api/model' && get) return json(res, 200, await answers.answer(asked(), page(ask), gone(res)));
  if (path === '/api/answer' && get) return json(res, 200, plain(await numbers(asked())));
  if (path === '/api/values' && get) {
    const field = String(ask.get('field') || '');
    if (!/^[a-z_]{1,40}$/.test(field)) return json(res, 404, { error: `No field called "${field}".` });
    return json(res, 200, await answers.values(asked(), field, gone(res)));
  }
  if (path === '/api/funnel' && get) {
    const f = await answers.funnel(asked(), ask.getAll('step'), gone(res));
    // CVL-1001: which of the dropped people have a recorded visit in the dates on screen, with the player link.
    const rec = f.dropped ? await heat.recordedFor(answers.check(asked()).view, f.dropped.flat(), gone(res), { from: f.from, to: f.to }) : null;
    const dropped = rec ? f.dropped.map((ids) => ids.map((id) => ({ id, recorded: rec.get(id)?.recorded ?? 0, recording: rec.get(id)?.link ?? null }))) : null;
    return json(res, 200, { ...f, dropped, recordings: rec ? 'read' : 'unavailable' });
  }
  // The site's event names in the dates on screen (?site=<id> names the site, as the page reads do; CVL-1007).
  if (path === '/api/event-keys' && get) return json(res, 200, await answers.events((await siteQuestion(ask)) ?? asked(), gone(res)));
  if (path === '/api/sites' && get) return json(res, 200, { live: live.available, sites: live.available ? await live.listSites() : [] });
  // The users behind the number open on screen, or behind the whole question when none is open.
  if (path === '/api/users' && get) {
    const st = parse((await siteQuestion(ask)) ?? asked()); // CVL-1007: ?site=<id> reads that site without moving the screen
    // CVL-1024: wb recordings on a live question with no filter and no open number lists the people behind the newest
    // recordings, read from the recordings themselves (heat.recorded): the site's users are not rolled up for it.
    if (ask.get('recorded') === '1' && st.src === 'live' && !st.filters.length && !st.open) {
      const view = answers.check(toHash(st)).view, got = await heat.recorded(view, gone(res));
      return json(res, 200, { question: toHash(view), source: 'live', sample: false, open: false, clicked: null, users: got.users, looked: got.looked, look_cap: got.cap, people_cap: got.people, recordings: 'read', site: (await live.place(view.ws)).site?.name ?? null });
    }
    const a = await numbers(toHash(st.open ? st : { ...st, open: { filters: [], t: null, n: null, who: null } }), page(ask));
    // CVL-1001: per user, the visits in the dates on screen that have a recording, and the newest one's player link.
    const rec = await heat.recordedFor(a.view, a.drill.rows.map((u) => u.id), gone(res), { from: a.drill.from, to: a.drill.to });
    const users = rec ? a.drill.rows.map((u) => ({ ...u, recorded: rec.get(u.id)?.recorded ?? 0, recording: rec.get(u.id)?.link ?? null })) : a.drill.rows;
    return json(res, 200, { question: toHash({ ...a.view, open: null }), source: a.source, sample: a.source === 'sample', open: !!st.open, clicked: st.open?.n ?? null, matched: a.drill.count, users, recordings: rec ? 'read' : 'unavailable', site: a.view.ws ? (await live.place(a.view.ws)).site?.name ?? null : null });
  }
  if (path === '/api/user' && get) {
    const found = await answers.story(asked(), ask.get('id'));
    if (!found) return json(res, 404, { error: 'No user with that ID in the question on screen. List some with: wb users' });
    // CVL-1001: which of their visits has a recording, with the app player's link.
    const view = answers.check(asked()).view, rec = found.visits ? await heat.recordedVisits(view, found.visits.map((v) => v.session), gone(res)) : null;
    const visits = found.visits && rec ? found.visits.map((v) => ({ ...v, recording: rec.get(v.session) ?? null })) : found.visits;
    return json(res, 200, { ...found, visits, recordings: rec ? 'read' : 'unavailable', source: view.src });
  }
  // CVL-1001: what people did on a page (live only; 0607 views). The dates are the question's; the site is the one the
  // request names (?site=<id>: the terminal and Ask always name it, CVL-1007) or, from the window, the one on screen.
  if (path.startsWith('/api/pages/') && get) {
    const q = await siteQuestion(ask), view = answers.check(q ?? asked()).view, device = ask.get('device') || null, where = ask.get('path') || null;
    const site = view.ws ? (await live.place(view.ws)).site?.name ?? null : null, named = (x) => json(res, 200, { site, ...x });
    if (path === '/api/pages/list') return named(await heat.pages(view, gone(res)));
    if (path === '/api/pages/clicks') return named(await heat.clicks(view, { path: where, device }, gone(res)));
    if (path === '/api/pages/scroll') return named(await heat.scroll(view, { path: where, device }, gone(res)));
    if (path === '/api/pages/outbound') return named(await heat.outbound(view, { path: where }, gone(res)));
    if (path === '/api/pages/friction') return named(await heat.friction(view, { device }, gone(res)));
    if (path === '/api/pages/map') return named({ ...await heat.map(view, { path: where, device, kind: ask.get('kind') || 'click' }, gone(res)), player: rec.available });
  }
  // One visit's recording for the player copied from the product (play.html, the Pages map): read fresh, never kept.
  if (path === '/api/rec' && get) {
    // CVL-1007: a site read only from its own screen plays only while that screen is the one held (the owner has it open).
    const s = live.available ? (await live.listSites()).find((x) => x.id === ask.get('ws')) : null;
    if (s && ownScreenOnly(s, parse(question))) throw oops(403, `${s.name} recordings play only while its own screen is open, by the owner.`);
    return json(res, 200, await rec.recording(ask.get('ws'), ask.get('session'), gone(res)));
  }
  // The recorded page's own stylesheets, images and fonts, for the player (rec.mjs asset(): the product's rules).
  if (path === '/api/replay/asset' && get) { const a = await rec.asset(ask); return res.writeHead(a.status, a.headers).end(a.body); }
  // The fields the question's source can answer: a fixed list, so no data is read.
  if (path === '/api/fields' && get) return json(res, 200, answers.fields(asked()));
  return json(res, 404, { error: 'No such thing here.' });
}

/** A signal that fires when the screen stops waiting (it asked something newer, or closed): its read is withdrawn. */
function gone(res) {
  const ctl = new AbortController();
  res.on('close', () => { if (!res.writableFinished) ctl.abort(); });
  return ctl.signal;
}

const server = createServer(async (req, res) => {
  try {
    if (access?.isPublic(req)) {
      if (!(await access.who(req))) return res.writeHead(403, { 'content-type': 'text/plain' }).end(`Sign in at ${access.origin} first.`);
      req.wbSignedIn = true;
    }
    const url = new URL(req.url, 'http://x');
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    // CVL-994 A6: the client report as a page to read and print (never a file written here).
    if (url.pathname === '/report' && req.method === 'GET') {
      if (!allowed(req)) return json(res, 403, { error: 'Only this machine may talk to the workbench.' });
      let r;
      try { r = await projectReport(url.searchParams.get('project')); } catch (e) { return res.writeHead(e.code === 404 ? 404 : 500, { 'content-type': 'text/plain; charset=utf-8' }).end(e.message); }
      return res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(reportHtml(r));
    }
    // The workbench as an MCP server: the tools in contract.js, for this machine or a checked sign-in only.
    if (url.pathname === '/mcp') {
      if (!allowed(req)) return json(res, 403, { error: 'Only this machine may talk to the workbench.' });
      if (req.method !== 'POST') return res.writeHead(405, { allow: 'POST' }).end();
      const out = await handleMcp(await readJson(req), port);
      return out ? json(res, 200, out) : res.writeHead(202).end();
    }
    // The page and its files, like the API: only under the public name with a checked sign-in, or on this machine.
    if (!req.wbSignedIn && !LOCAL.test(req.headers.host || '')) return res.writeHead(403, { 'content-type': 'text/plain' }).end('Not here.');
    const path = decodeURIComponent(url.pathname);
    if (VENDOR[path]) return res.writeHead(200, { 'content-type': types[extname(path)], 'cache-control': 'no-store' }).end(await readFile(join(root, 'node_modules', VENDOR[path])));
    const file = normalize(join(root, path === '/' ? 'index.html' : path));
    // Stay inside this folder, serve only the types above, never a dotfile or a dependency.
    if (!file.startsWith(root) || !types[extname(file)] || path.includes('/.') || path.includes('node_modules')) throw new Error('refused');
    if (extname(file) === '.js' && !BROWSER_JS.has(relative(root, file))) throw new Error('refused'); // server-only code
    const body = await readFile(file);
    // The player and its page show a visitor's recording: never framed by another site (the product's /app headers).
    const own = PLAYER_PAGES.has(relative(root, file)) ? { 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': "frame-ancestors 'self'", 'referrer-policy': 'no-referrer' } : {};
    res.writeHead(200, { 'content-type': types[extname(file)], 'cache-control': 'no-store', ...own }).end(body);
  } catch (err) {
    if (err.name === 'AbortError' || res.destroyed) return res.destroy(); // nobody is waiting for this answer
    if (res.headersSent) return res.end();
    if (new URL(req.url, 'http://x').pathname.startsWith('/api/')) return json(res, statusOf(err), { error: err.message }); // a timeout's code is 23: not an HTTP status, and writeHead throws on it
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  }
});

/** Resolves once the program is listening; rejects when the port is taken. */
export const ready = new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => { console.log(`Workbench: http://localhost:${port}   live database: ${live.available ? 'available (read-only)' : 'not available'}   (control it with: node wb.mjs help)`); resolve(port); });
});
ready.catch((err) => { console.error(err.code === 'EADDRINUSE' ? `Port ${port} is busy. Is the workbench already running?` : err.message); process.exitCode = 1; });
