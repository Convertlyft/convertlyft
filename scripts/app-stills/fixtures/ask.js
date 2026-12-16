// CVL-661 Ask S10: the Ask reads, for a harness built with VITE_ASK=1 (the pane's browser checks,
// tests/e2e/ask-pane.spec.mjs, and the S12 gate against the real pane). Ask is off in every committed config, so a
// harness without the switch never asks for these. Fixture text, no figures.
//   The Chat's list read answers the pages the server can read (ask-page-map.ts MAPPED_PAGES, the real list).
//   The S1 runner contract (packages/db/src/ask-runner-contract.ts) answers a scripted turn: start → three lines that
//   arrive one per read → done, with its answer (bold and a RELATED: tail, as the model writes them; the pane shows the
//   answer, never the tail). ?ask=off: start refuses (503 ask_off), the "didn't start" state. ?ask=slow: the turn stays
//   running (a check that needs Stop on screen). ?ask=fail: the turn ends failed, with no answer. ?ask=chatoff: The Chat's list
//   is off (503), as on a site switched on per site only (CVL-768). Modes combine with a comma (?ask=chatoff,slow: our site
//   with a turn in flight, CVL-770 PR C's shots). window.__askStarts counts starts (a repeat press sends none),
//   window.__askPolls lists the turn each steps read asked for (the fetch mock is in the page, so no request shows).
//   The turns are kept in sessionStorage, as the server keeps them, so a reload reads the same rows (R2-9).
//   S14 (CVL-667): start answers the conversation each turn is in (a follow-up names it); Past conversations lists the
//   tab's conversations, newest first, and reopens one from the same turns, with the same answer.
import { MAPPED_PAGES } from '../../../apps/connect-server/lib/ask-page-map.ts';
import { ASK_NOT_CHANGED, ASK_PANE, ASK_PRESS } from '../../../packages/db/src/owner-words.ts';

const mode = (m) => (new URLSearchParams(globalThis.location?.search ?? '').get('ask') ?? '').split(',').includes(m);
const LINES = ['Reading this page', 'Splitting phones and computers', 'Checking errors on this page'];
const KEY = 'cvl-stills-ask-turns';
const load = () => { try { return new Map(JSON.parse(sessionStorage.getItem(KEY) ?? '[]')); } catch { return new Map(); } };
const turns = load();
const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify([...turns])); } catch { /* the turn lives for this load only */ } };
const at = '2026-10-12T05:30:00Z';
/** Fixture text, no figures: what a done turn's answer carries (ask_turns.answer), with the model's RELATED: tail. */
const ANSWER = 'Most people who leave do so on the **cart**, mostly on phones.\n\nRELATED:\n- Which pages lose phone visitors?\n- What changed on the cart?\n- Where do they go next?';
// CVL-770 (UX review, 3 Nov): ?ask=list: an answer in the shape the model writes (a bold lead line, then "- **Name.** …"
// items, then a closing line), as the owner read it in the pane with its markup showing. Fixture text, no real figures.
const LIST_ANSWER = '**This week is just underway, with one visit resulting in an enquiry.**\n\n- **Traffic.** People made visits on the completed day so far.\n- **Results.** One visit resulted in an enquiry.\n- **Site health.** A couple of visits hit an error.\n\nI’d look at the errors next.\n\nRELATED:\n- What were the errors?';
const answerText = () => (mode('list') ? LIST_ANSWER : ANSWER);
// CVL-770 (4 Nov): ?ask=notes: one kept note, as an Apply press keeps one (cvl_remember). Delete removes it; the ids
// deleted are in window.__askForgets and each read of the list counts in window.__askMemoryReads (the mock is in the page).
const NOTE_ID = '00000000-0000-4000-8000-0000000000aa';
let notes = mode('notes') ? [{ id: NOTE_ID, kind: 'decision', statement: 'Fixture note: the funnel starts on pricing.', created_at: at, turn_stale: false }] : [];
/** UUID-shaped, as the server's are: the pane keeps a conversation across a reload only by a well-formed id. */
const conversationNo = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const conversations = () => [...new Set([...turns.values()].map((t) => t.conversation).filter(Boolean))];
const turnsOf = (id) => [...turns.entries()].filter(([, t]) => t.conversation === id);
const titleOf = (ts) => String(ts[0]?.question ?? '').slice(0, 80) || 'Untitled';

// CVL-770 5a: ?ask-funnel=on: the second step is Ask's refused funnel, its draft on the owner line, as the steps route
// sends it to a seat that may save it (any other seat reads the label alone, as with no ?ask-funnel). ?ask-funnel=unseen:
// the same with a third step the site has never sent (the Funnels form says "never sent"; nothing is dropped).
const FUNNEL = { name: 'Cart to purchase', steps: [{ eventKey: 'add_to_cart', pathContains: null, method: null }, { eventKey: 'purchase', pathContains: '/thanks', method: null }] };
const lineFor = (label, i) => {
  const q = new URLSearchParams(globalThis.location?.search ?? '');
  // The step that proposes a funnel says what it did, as the server words it (#2235 STEP_WORDS): it drafted one. On a
  // press-on site (?ask-card=funnel) the live server stamps 5a's draft on that step too (live 4 Nov, Apply check: its
  // refusedFunnelDraft read the carded call as refused), so this does; the pane draws the card alone.
  const f = q.get('ask-funnel') ?? (q.get('ask-card') === 'funnel' ? 'on' : null);
  if (i !== 1 || (f !== 'on' && f !== 'unseen')) return { label };
  const steps = f === 'unseen' ? [...FUNNEL.steps, { eventKey: 'newsletter_signup', pathContains: null, method: null }] : FUNNEL.steps;
  return { label: ASK_PANE.draftingFunnel, funnel_draft: { ...FUNNEL, steps } };
};

// CVL-770 S24 P2: ?ask-card=note|untrusted|long|funnel: the done turn proposed one change, its card on the steps read as
// AskPressCardView (no args). Apply (POST /connect/ask/press) presses it and queues an apply turn whose reads move it on:
// pressed, applying, then ?ask-press's end (applied when unset; unknown, refused, expired). ?ask-press=busy|off: the press
// is refused (429; 503 press_off) and nothing moves; ?ask-press=slow: the apply turn stays running (a check that needs
// Stop). Close (POST /connect/ask/close) closes the conversation: its waiting card expires and a follow-up is 409.
// window.__askPresses counts the presses that reached the route.
const param = (k) => new URLSearchParams(globalThis.location?.search ?? '').get(k);
const NOTE = 'Report every figure in **USD**, never in euros.';
const LONG = `${'Always compare a month with the same month last year, never with the month before it, because seasons differ. '.repeat(5)}Thanks.`;
function cardFor(turnId) {
  const kind = param('ask-card');
  if (!kind) return null;
  const funnel = kind === 'funnel';
  const writes = funnel
    ? [{ field: 'name', text: 'Cart to purchase' }, { field: 'steps[0].event', text: 'add_to_cart' }, { field: 'steps[1].event', text: 'purchase' }, { field: 'steps[1].path', text: '/thanks' }]
    : [{ field: 'kind', text: 'preference' }, { field: 'statement', text: kind === 'long' ? LONG : NOTE }];
  return {
    id: `00000000-0000-4000-8000-c0000000000${turns.size}`, turn_id: turnId, apply_turn_id: null, tool: funnel ? 'cvl_create_funnel' : 'cvl_remember',
    args_digest: 'a'.repeat(64), why: kind === 'untrusted' ? 'untrusted' : 'always', writes, state: 'proposed', result_code: null,
    proposed_at: at, pressed_at: null, finished_at: null, pressed_by_me: false,
  };
}
const change = (card) => ASK_NOT_CHANGED[card.tool];
const END = { applied: null, unknown: 'already_sent', refused: 'tool_refused', expired: 'press_expired' };
const forget = (card, state, code) => Object.assign(card, { state, result_code: code, writes: ['refused', 'expired', 'cancelled'].includes(state) ? null : card.writes });

function applySteps(turnId, t, after) {
  const card = turns.get(t.apply).card;
  const end = Object.hasOwn(END, param('ask-press') ?? '') ? param('ask-press') : 'applied';
  const working = ['pressed', 'applying'].includes(card.state);
  if (t.status === 'cancelled') {
    if (working) forget(card, 'cancelled', 'stopped');
  } else {
    t.reads += 1;
    const done = param('ask-press') !== 'slow' && t.reads >= 3;
    t.status = done ? 'done' : 'running';
    if (done) forget(card, end, END[end]);
    else card.state = t.reads === 1 ? 'pressed' : 'applying';
  }
  save();
  const status = t.status === 'running' ? 'running' : t.status === 'cancelled' ? 'cancelled' : 'done';
  // As the server (#2159, 660c7ac2e): no line while the change is out (the card's own Applying… covers the wait); at its end
  // "Applying …" only when the change was applied, and no line at all when it was refused, expired, unknown or stopped.
  const lined = status === 'done' && card.state === 'applied';
  const row = { step_no: 1, kind: 'press', status, visible: lined ? { label: ASK_PRESS.applyStep.replace('{change}', change(card)) } : null, created_at: at, finished_at: status === 'running' ? null : at };
  return {
    turn_id: turnId, status: t.status, steps: [row].filter((r) => r.step_no > after), cursor: status === 'running' ? 0 : 1, error: null,
    answer: t.status === 'done' && card.state === 'applied' ? ASK_PRESS.applied.replace('{change}', change(card)) : null, cards: [card],
  };
}

function steps(turnId, after) {
  const t = turns.get(turnId);
  if (!t) return { __status: 404, body: { error: 'not_found' } };
  if (t.apply) return applySteps(turnId, t, after);
  if (t.status !== 'cancelled') t.reads += 1;
  // CVL-770: ?ask=quiet: the server's first line takes two reads to arrive (the pane's "Starting…" shows meanwhile).
  const lag = mode('quiet') ? 2 : 0;
  const shown = Math.min(LINES.length, Math.max(0, t.reads - lag));
  const done = !mode('slow') && t.reads - lag > LINES.length;
  if (t.status !== 'cancelled') t.status = done ? (mode('fail') ? 'failed' : 'done') : 'running';
  globalThis.__askPolls = [...(globalThis.__askPolls ?? []), turnId];
  save();
  const rows = LINES.slice(0, shown).map((label, i) => {
    const last = i === shown - 1;
    // CVL-770: ?ask=between: each line arrives finished, as the server writes a step's line today (at its end), so the
    // turn works with none of its lines working (the pane's "Thinking…" shows between them).
    const status = t.status === 'cancelled' && last ? 'cancelled' : last && !done && !mode('between') ? 'running' : 'done';
    return { step_no: i + 1, kind: 'fixture', status, visible: lineFor(label, i), created_at: at, finished_at: status === 'running' ? null : at };
  });
  const final = rows.filter((r) => r.status !== 'running').map((r) => r.step_no);
  if (t.status === 'done' && t.card === undefined) { t.card = cardFor(turnId); save(); }
  return {
    turn_id: turnId, status: t.status, steps: rows.filter((r) => r.step_no > after), cursor: final.length ? Math.max(...final) : 0,
    error: t.status === 'failed' ? 'failed' : null, answer: t.status === 'done' ? answerText() : null, cards: t.card ? [t.card] : [],
  };
}

export const routes = {
  // CVL-768: ?ask=chatoff is a site switched on per site only, as ours is in production: The Chat's own routes are off
  // (503 ask_off: CVL_ASK_ENABLED unset) while the pane's runner (/connect/ask/start) answers.
  'GET /connect/ask/list': () => (mode('chatoff')
    ? { __status: 503, body: { error: 'ask_off' } }
    : { conversations: [], model_available: false, mode_line: '', coverage: '', stop_line: '', mapped_pages: MAPPED_PAGES }),
  'GET /connect/ask/memory': () => { globalThis.__askMemoryReads = (globalThis.__askMemoryReads ?? 0) + 1; return { notes }; },
  'DELETE /connect/ask/memory': (url) => {
    const id = url.searchParams.get('id');
    (globalThis.__askForgets ??= []).push(id);
    const before = notes.length;
    notes = notes.filter((n) => n.id !== id);
    return { deleted: before - notes.length };
  },
  'GET /connect/ask/pins': { pins: [] },
  'GET /connect/ask/projects': { projects: [] },
  'POST /connect/ask/open': { ok: true },
  'POST /connect/ask/start': (url, init) => {
    globalThis.__askStarts = (globalThis.__askStarts ?? 0) + 1;
    if (mode('off')) return { __status: 503, body: { error: 'ask_off' } };
    const body = JSON.parse(init?.body ?? '{}');
    const turnId = `demo-turn-${turns.size + 1}`;
    const known = typeof body.conversation_id === 'string' && conversations().includes(body.conversation_id);
    if (body.conversation_id && !known) return { __status: 404, body: { error: 'not_found' } };
    if (known && turnsOf(body.conversation_id).some(([, x]) => x.closed)) return { __status: 409, body: { error: 'conversation_closed' } };
    const conversation = known ? body.conversation_id : conversationNo(conversations().length + 1);
    turns.set(turnId, { status: 'queued', reads: 0, page: body.page, question: body.question ?? '', conversation });
    save();
    return { __status: 201, body: { turn_id: turnId, status: 'queued', conversation_id: conversation } };
  },
  // S14: Past conversations, from this tab's turns (the server's are the asker's own; here the tab is the asker).
  'GET /connect/ask/conversations': (url) => {
    const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
    const list = conversations().map((id) => {
      const ts = turnsOf(id).map(([, t]) => t);
      return { id, title: titleOf(ts), turns: ts.length, created_at: at, updated_at: at, questions: ts.map((t) => String(t.question ?? '').toLowerCase()) };
    }).reverse();
    const found = q ? list.filter((c) => c.title.toLowerCase().includes(q) || c.questions.some((x) => x.includes(q))) : list;
    return { conversations: found.map(({ questions: _q, ...c }) => c) };
  },
  'GET /connect/ask/conversation': (url) => {
    const mine = turnsOf(url.searchParams.get('id'));
    if (!mine.length) return { __status: 404, body: { error: 'not_found' } };
    return {
      id: url.searchParams.get('id'), title: titleOf(mine.map(([, t]) => t)),
      turns: mine.map(([turnId, t]) => ({ turn_id: turnId, question: t.question ?? '', status: t.status, answer: t.status === 'done' ? answerText() : null, asked_at: at })),
    };
  },
  'GET /connect/ask/steps': (url) => steps(url.searchParams.get('turn_id'), Number(url.searchParams.get('after_step') ?? 0)),
  'POST /connect/ask/press': (url, init) => {
    globalThis.__askPresses = (globalThis.__askPresses ?? 0) + 1;
    if (param('ask-press') === 'busy') return { __status: 429, body: { error: 'limit' } };
    if (param('ask-press') === 'off') return { __status: 503, body: { error: 'press_off' } };
    const body = JSON.parse(init?.body ?? '{}');
    const [ownId, own] = [...turns.entries()].find(([, t]) => t.card?.id === body.card_id) ?? [];
    if (!own) return { __status: 404, body: { error: 'not_found' } };
    if (own.card.apply_turn_id) return { card_id: body.card_id, apply_turn_id: own.card.apply_turn_id };
    if (own.card.state !== 'proposed') return { __status: 410, body: { error: 'expired' } };
    const applyId = `demo-turn-${turns.size + 1}`;
    turns.set(applyId, { status: 'queued', reads: 0, apply: ownId, question: ASK_PRESS.applyQuestion.replace('{change}', change(own.card)), conversation: own.conversation });
    Object.assign(own.card, { state: 'pressed', apply_turn_id: applyId, pressed_at: at, pressed_by_me: true });
    save();
    return { __status: 201, body: { card_id: body.card_id, apply_turn_id: applyId } };
  },
  'POST /connect/ask/close': (url, init) => {
    const id = JSON.parse(init?.body ?? '{}').conversation_id;
    const mine = turnsOf(id);
    if (!mine.length) return { __status: 404, body: { error: 'not_found' } };
    for (const [, t] of mine) {
      t.closed = true;
      if (t.card?.state === 'proposed') forget(t.card, 'expired', 'conversation_closed');
    }
    save();
    return { conversation_id: id, closed: true };
  },
  'POST /connect/ask/cancel': (url, init) => {
    const id = JSON.parse(init?.body ?? '{}').turn_id;
    const t = turns.get(id);
    if (t) t.status = 'cancelled';
    save();
    return { turn_id: id, status: t ? 'cancelled' : 'not_found' };
  },
};
