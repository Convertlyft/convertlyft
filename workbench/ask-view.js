// The Ask panel: questions to the locked Claude (ask.mjs on the server). Answers stream in and are
// drawn as a page (md.js: tables, lists, bar charts); each tool Claude uses shows as a chip, and any
// screen move it makes happens in this window at once.
// Linked to the Notebook both ways: every answer, or the whole chat, saves into it, and a saved
// chat or analysis opens back here ("Continue this chat" / "Ask about this").
import { render } from './md.js';
import { currentProject, join } from './project.js';

const el = (tag, props = {}, ...kids) => { const n = Object.assign(document.createElement(tag), props); n.append(...kids.filter((k) => k != null)); return n; };
const NAMES = { workbench_where: 'reads the screen', workbench_answer: 'reads the table', workbench_users: 'lists users', workbench_user: 'opens a user',
  workbench_values: 'reads values', workbench_fields: 'reads fields', workbench_sites: 'lists sites', workbench_funnel: 'runs a funnel',
  workbench_notes: 'reads the notebook', workbench_save: 'saves to the notebook' };
const chip = (name) => NAMES[name] || (name.startsWith('preview_') ? `previews ${name.slice(8).replace(/_/g, ' ')}` : name.startsWith('workbench_') ? `moves the screen: ${name.slice(10)}` : name);
const MARK = 'Ask conversation: '; // the last line of a saved chat: the id that lets it continue
export const sessionIn = (body) => (String(body || '').match(/Ask conversation: ([0-9a-f-]{36})/) || [])[1] || null;

const post = async (path, body) => {
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `The workbench answered ${r.status}.`);
  return data;
};
const flash = (btn, text) => { const was = btn.textContent; btn.textContent = text; btn.disabled = true; setTimeout(() => { btn.textContent = was; btn.disabled = false; }, 2000); };

export function initAsk(pane) {
  let session = null, stop = null;
  const turns = []; // { q, a } for saving the chat
  const log = el('div', { className: 'ask-log', role: 'log', ariaLive: 'polite' });
  const input = el('textarea', { className: 'nb-in ask-in', id: 'ask-in', rows: 3, maxLength: 4000, placeholder: 'Ask about the site on screen, e.g. “Which channel brings users who convert, and how did that change on mobile?”' });
  input.setAttribute('aria-label', 'Your question');
  const send = el('button', { type: 'submit', className: 'btn btn-primary', textContent: 'Ask' });
  const halt = el('button', { type: 'button', className: 'btn', textContent: 'Stop', hidden: true });
  const saveChat = el('button', { type: 'button', className: 'btn', textContent: 'Save chat', disabled: true, title: 'Save the whole conversation to the Notebook' });
  const fresh = el('button', { type: 'button', className: 'btn btn-quiet', textContent: 'New conversation' });
  const form = el('form', { className: 'ask-form' }, input, el('div', { className: 'nb-row' }, send, halt, el('span', { className: 'spacer' }), saveChat, fresh));
  const empty = el('p', { className: 'ask-empty', textContent: 'Ask reads the workbench for you and can move this screen. It cannot change any data: for a change it shows a preview of what would happen. Answers marked live are real visitors. Save an answer or the whole chat to the Notebook.' });
  pane.replaceChildren(el('div', { className: 'ask' }, log, form));
  log.append(empty);

  const add = (node) => { empty.remove(); log.append(node); log.scrollTop = log.scrollHeight; return node; };
  const busy = (on) => { send.disabled = on; halt.hidden = !on; input.disabled = on; saveChat.disabled = on || !turns.length; };
  const reset = () => { stop?.(); session = null; turns.length = 0; saveChat.disabled = true; log.replaceChildren(empty); };

  fresh.addEventListener('click', () => { reset(); input.focus(); });
  halt.addEventListener('click', () => stop?.());
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } });

  saveChat.addEventListener('click', async () => {
    if (!turns.length) return;
    const body = `${turns.map((t) => `**You:** ${t.q}\n\n${t.a}`).join('\n\n---\n\n')}${session ? `\n\n---\n${MARK}${session}` : ''}`;
    try { await post('/api/notes', { kind: 'note', title: join(currentProject(), `Ask: ${turns[0].q}`), body: body.slice(0, 20000), created_by: 'claude' }); flash(saveChat, 'Saved to Notebook'); }
    catch (err) { add(el('p', { className: 'ask-err', textContent: err.message })); }
  });

  /** One answer's own Save: the question on screen now, with the answer as its note. The Notebook adds the dates and totals. */
  const saveButton = (t) => {
    const b = el('button', { type: 'button', className: 'btn btn-quiet ask-save', textContent: 'Save to Notebook' });
    b.addEventListener('click', async () => {
      try {
        const { question } = await fetch('/api/question').then((r) => r.json());
        await post('/api/notes', { kind: 'analysis', title: join(currentProject(), t.q), question, body: t.a.slice(0, 20000), created_by: 'claude' });
        flash(b, 'Saved');
      } catch (err) { b.after(el('p', { className: 'ask-err', textContent: err.message })); }
    });
    return b;
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || send.disabled) return;
    input.value = '';
    add(el('div', { className: 'ask-me', textContent: text }));
    const turn = add(el('div', { className: 'ask-turn' }, el('p', { className: 'ask-wait', textContent: 'Reading…' })));
    busy(true);
    const ctl = new AbortController();
    stop = () => ctl.abort();
    const said = [];
    const show = (ev) => {
      turn.querySelector('.ask-wait')?.remove();
      if (ev.kind === 'session') session = ev.session;
      else if (ev.kind === 'tool') turn.append(el('span', { className: 'ask-chip', textContent: chip(ev.name) }));
      else if (ev.kind === 'text') { said.push(ev.text); turn.append(el('div', { className: 'ask-text' }, ...render(ev.text))); }
      else if (ev.kind === 'error') turn.append(el('p', { className: 'ask-err', textContent: ev.text }));
      else if (ev.kind === 'done' && ev.session) session = ev.session;
      log.scrollTop = log.scrollHeight;
    };
    try {
      const res = await fetch('/api/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, session }), signal: ctl.signal });
      if (!res.ok) { show({ kind: 'error', text: (await res.json().catch(() => ({}))).error || `The workbench answered ${res.status}.` }); return; }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buf = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let cut;
        while ((cut = buf.indexOf('\n\n')) >= 0) {
          const block = buf.slice(0, cut); buf = buf.slice(cut + 2);
          const data = block.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
          if (data) show(JSON.parse(data));
        }
      }
      if (!said.length && !turn.querySelector('.ask-err')) show({ kind: 'error', text: 'Ask stopped without an answer.' });
    } catch (err) {
      show({ kind: 'error', text: err.name === 'AbortError' ? 'Stopped.' : 'The workbench is not answering. Is it running?' });
    } finally {
      if (said.length) { const t = { q: text, a: said.join('\n\n') }; turns.push(t); turn.append(saveButton(t)); }
      stop = null;
      busy(false);
      input.focus();
    }
  });

  return {
    focus: () => input.focus(),
    /** From the Notebook: continue a saved chat (its conversation id), or start a question about an entry. */
    open({ text = '', resume = null, title = '' } = {}) {
      if (resume || turns.length) reset();
      if (resume) { session = resume; add(el('p', { className: 'ask-note', textContent: `Continuing the saved chat “${title}”. Claude remembers it.` })); }
      input.value = text;
      input.focus();
      input.setSelectionRange(text.length, text.length);
    },
  };
}
