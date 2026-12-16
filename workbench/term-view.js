// One view of the live terminal session, in the side pane or in its own window.
// Output arrives as a server-sent stream; keystrokes go back in order, a few at a time.
// Leaving the view only detaches it: the session and Claude in it keep running.
let loaded = null;
const script = (src) => new Promise((ok, no) => document.head.append(Object.assign(document.createElement('script'), { src, onload: ok, onerror: no })));
const style = (href) => new Promise((ok) => document.head.append(Object.assign(document.createElement('link'), { rel: 'stylesheet', href, onload: ok, onerror: ok })));
const loadXterm = () => (loaded ||= Promise.all([script('vendor/xterm.js').then(() => script('vendor/addon-fit.js')), style('vendor/xterm.css')]));

export const termToken = () => { try { return localStorage.getItem('wb-token'); } catch { return null; } };

/** A link opened as /?token=… hands this browser the terminal secret once; it is then dropped from the address. */
export function takeToken() {
  const u = new URL(location.href), t = u.searchParams.get('token');
  if (!t) return;
  try { localStorage.setItem('wb-token', t); } catch { /* private window: the terminal will ask again */ }
  u.searchParams.delete('token');
  history.replaceState(null, '', u.pathname + u.search + u.hash);
}

const say = (el, text) => el.replaceChildren(Object.assign(document.createElement('p'), { className: 'term-msg', textContent: text }));
// The program words every refusal itself (term.mjs), so this page never needs to know where the secret is kept.
const refused = (token) => fetch('/api/term/check', { headers: token ? { 'x-wb-token': token } : {} })
  .then(async (r) => (r.status === 204 ? null : (await r.json()).error), () => 'The workbench is not answering. Is it running?');

export async function mountTerm(el, mode = 'shell') {
  const token = termToken();
  const no = await refused(token);
  if (no) { say(el, no); return () => {}; }
  try { await loadXterm(); } catch { say(el, 'The terminal files did not load. Is the workbench running?'); return () => {}; }
  el.replaceChildren();
  const set = document.documentElement.dataset.theme, dark = set ? set === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches; // the theme switch, else the device
  const t = new window.Terminal({ fontFamily: '"JetBrains Mono", ui-monospace, monospace', fontSize: 13, cursorBlink: true, scrollback: 5000,
    theme: dark ? { background: '#14171f' } : { background: '#ffffff', foreground: '#14171f', cursor: '#14171f', selectionBackground: '#c9d6ea' } });
  const fit = new window.FitAddon.FitAddon();
  t.loadAddon(fit);
  t.open(el);
  fit.fit();

  let id = null, chain = Promise.resolve(), buf = '', timer = null;
  const send = (body) => (chain = chain.then(() => fetch('/api/term/input', { method: 'POST', headers: { 'content-type': 'application/json', 'x-wb-token': token }, body: JSON.stringify({ id, ...body }) }).catch(() => {})));
  const es = new EventSource(`/api/term/stream?token=${encodeURIComponent(token)}&mode=${mode}&cols=${t.cols}&rows=${t.rows}`);
  es.addEventListener('refused', (e) => { es.close(); t.write(`\r\n\x1b[2m[${JSON.parse(e.data)}]\x1b[0m\r\n`); });
  es.addEventListener('hello', (e) => { id = JSON.parse(e.data).id; send({ cols: t.cols, rows: t.rows }); }); // a reconnect gets a new view id
  es.onmessage = (e) => t.write(JSON.parse(e.data));
  es.onerror = () => { if (es.readyState === EventSource.CLOSED) refused(token).then((why) => why && t.write(`\r\n\x1b[2m[${why}]\x1b[0m\r\n`)); };
  t.onData((d) => { buf += d; timer ||= setTimeout(() => { const data = buf; buf = ''; timer = null; if (id) send({ data }); }, 8); });
  t.onResize(({ cols, rows }) => id && send({ cols, rows }));
  const ro = new ResizeObserver(() => { if (el.offsetWidth) fit.fit(); });
  ro.observe(el);
  t.focus();
  const stop = () => { ro.disconnect(); es.close(); t.dispose(); };
  // Type a prompt for the person; Enter goes separately, so Claude does not take it as part of a paste.
  stop.type = (text, enter) => { if (!id) return; send({ data: text }); if (enter) setTimeout(() => send({ data: '\r' }), 300); t.focus(); };
  return stop;
}

// The Terminal tab (owner ruling Q9): pick the locked Claude or a plain root shell with no AI.
// The pick is remembered; switching only detaches, both sessions keep running.
const MODES = {
  claude: ['Start Claude', 'Locked Claude', 'Claude with the workbench tools only. It runs as a separate user without a shell, files or the web, and it cannot change data: only preview a change.'],
  shell: ['Open a plain shell', 'Plain shell', 'A root shell on the workbench server with no AI in it. Only what you type runs.'],
};
// Ready prompts above the terminal: Copy puts one on the clipboard, Send types it in (and runs it, unless it has a blank to fill).
// A prompt with <…> in it is typed without Enter, so the blank can be filled first.
const PROMPTS = {
  claude: [
    'What is on screen now, in two lines?',
    'Which first channel brings users who convert? Group the screen by it.',
    'Compare with the period before: what changed most, and for which group?',
    'Show me the users behind the biggest drop and open one of them.',
    'Build a funnel from the landing page to a purchase and tell me where most users stop.',
    'Preview marking visits from <referrer> as internal.',
    'Save this question to the notebook with a one-line finding.',
  ],
  shell: ['where', 'answer', 'users', 'sites', 'notes', 'help'],
};
let wbBase = null;
const wbCommand = async () => (wbBase ||= fetch('/api/link').then((r) => r.json()).then((l) => l.command.replace(/ connect claude$/, '')).catch(() => 'node wb.mjs'));
async function copy(text, btn) {
  try { await navigator.clipboard.writeText(text); btn.textContent = 'Copied'; }
  catch { const r = document.createRange(); r.selectNodeContents(btn.parentElement.querySelector('.tp-text, .tp-cmd-text')); getSelection().removeAllRanges(); getSelection().addRange(r); btn.textContent = 'Selected'; }
  setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
}
/** The node command that connects any other terminal or Claude Code session on this server, with Copy (and Send in the shell). */
function connectRow(termRef, mode) {
  const code = el('code', { className: 'tp-cmd-text', textContent: 'node …/wb.mjs connect claude' });
  const c = el('button', { type: 'button', className: 'btn btn-primary tp-btn', textContent: 'Copy' });
  const row = el('div', { className: 'tp-cmd' },
    el('div', { className: 'tp-cmd-head' }, el('strong', { textContent: 'Connect your own terminal' }),
      el('span', { className: 'tp-cmd-note', textContent: 'Paste in any shell or Claude Code session on this server. It connects to this screen and prints the wb commands.' })),
    el('div', { className: 'tp-cmd-line' }, code, c));
  wbCommand().then((base) => {
    const text = `${base} connect claude`;
    code.textContent = text;
    c.addEventListener('click', () => copy(text, c));
    if (mode === 'shell') { const go = el('button', { type: 'button', className: 'btn tp-btn', textContent: 'Send', title: 'Types it in and runs it' }); go.addEventListener('click', () => termRef.current?.type?.(text, true)); row.lastChild.append(go); }
  });
  return row;
}

function promptList(mode, termRef) {
  const open = (() => { try { return localStorage.getItem('wb-prompts') !== 'closed'; } catch { return true; } })();
  const box = el('details', { className: 'tp-prompts', open });
  box.addEventListener('toggle', () => { try { localStorage.setItem('wb-prompts', box.open ? 'open' : 'closed'); } catch { /* fine */ } });
  box.append(el('summary', { textContent: mode === 'claude' ? 'Prompts to start with' : 'wb commands' }));
  const list = el('ul', { className: 'tp-list' });
  box.append(list);
  (async () => {
    const base = mode === 'shell' ? await wbCommand() : null;
    for (const p of PROMPTS[mode]) {
      const text = base ? `${base} ${p}` : p, blank = /<[^>]+>/.test(p);
      const c = el('button', { type: 'button', className: 'btn btn-quiet tp-btn', textContent: 'Copy' });
      c.addEventListener('click', () => copy(text, c));
      const go = el('button', { type: 'button', className: 'btn tp-btn', textContent: blank ? 'Type it' : 'Send', title: blank ? 'Types it in so you can fill the blank, then press Enter' : 'Types it in and runs it' });
      go.addEventListener('click', () => termRef.current?.type?.(text, !blank));
      list.append(el('li', { className: 'tp-p' }, el('span', { className: `tp-text${base ? ' mono' : ''}`, textContent: base ? `wb ${p}` : p, title: text }), c, go));
    }
  })();
  return box;
}

const keep = (v) => { try { localStorage.setItem('wb-term-mode', v || ''); } catch { /* not kept: fine */ } };
export const termMode = () => { try { return MODES[localStorage.getItem('wb-term-mode')] ? localStorage.getItem('wb-term-mode') : null; } catch { return null; } };
const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids); return n; };

export function mountTermPane(pane) {
  let stop = null, gone = false;
  async function draw(mode) {
    stop?.(); stop = null;
    if (gone) return;
    keep(mode);
    if (!mode) {
      const pick = (m, primary) => el('button', { type: 'button', className: `btn${primary ? ' btn-primary' : ''}`, textContent: MODES[m][0], onclick: () => draw(m) });
      pane.replaceChildren(el('div', { className: 'tp-pick' },
        el('h2', { textContent: 'Terminal' }),
        ...['claude', 'shell'].map((m, i) => el('div', { className: 'tp-way' }, pick(m, i === 0), el('p', { textContent: MODES[m][2] }))), connectRow({ current: null }, null)));
      return;
    }
    const other = mode === 'claude' ? 'shell' : 'claude';
    const box = el('div', { className: 'tp-term' }), ref = { current: null };
    pane.replaceChildren(el('div', { className: 'tp-bar' },
      el('span', { className: 'tp-name', textContent: MODES[mode][1] }),
      el('button', { type: 'button', className: 'btn btn-quiet', textContent: `Switch to ${MODES[other][1].toLowerCase()}`, onclick: () => draw(other) })), connectRow(ref, mode), promptList(mode, ref), box);
    stop = ref.current = await mountTerm(box, mode);
  }
  draw(termMode());
  return () => { gone = true; stop?.(); };
}
