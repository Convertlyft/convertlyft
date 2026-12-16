// CVL-924 — "AI at work", what a job shows and in what order (no React, no fetch, no clock).
//
// A job with no AI is a few real reads. This file turns their ANSWERS into a script: timed steps the room plays at
// reading speed (the pointer goes to a row, the row flashes, a pin drops, a card leaves for the stream). The mockup
// typed such a script by hand; here every step comes from a read's answer, so:
//   - the pointer rests only on a row the read returned (targets are the rows' own `t` names, made below);
//   - NO NUMBER IS MADE HERE: every figure in a line, a card or an answer is one the read returned.
// The reducer keeps what the room draws. Times are seconds from the job's start, paced as the mockup was.
import { DESK, EVIDENCE, SEO_OVERVIEW, SHELL, seoMoveLine } from '../../../../../packages/db/src/owner-words';
import { pathOf } from '../seo/room/format';
import { todoTitle } from './todoView';

const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const num = (n) => Number(n).toLocaleString('en-US');
const count = (n, one, many) => `${num(n)} ${Number(n) === 1 ? one : many}`;
const U = DESK.units;
/** The one built-in worker. */
export const WORKER = 'cv';

// ---- what each pane lists, with the names a job points at ----

/** The main funnel's rows (internals/funnelPage.js stepRows), each with its pointer names. */
/** A step's name is stepNames' object ({ text, key, … }); the desk says its text. */
export const funnelView = (rows) => (rows ?? []).map((r) => ({ ...r, name: r.name?.text ?? r.name, t: `f${r.number}`, lostT: `f${r.number}-lost` }));

/** Pages on Google: the SEO Overview's movers in one list (up, then down), and its "shown a lot, clicked little" moves. */
export function googleView(o) {
  if (!o?.search) return { rows: [], snippets: [], unit: null };
  const unit = o.pages?.measure === 'clicks' ? U.visits : U.timesShown;
  const rows = [...(o.pages?.up ?? []).slice(0, 3), ...(o.pages?.down ?? []).slice(0, 3)]
    .map((r, i) => ({ t: `s${i + 1}`, chgT: `s${i + 1}-chg`, page: r.page, path: pathOf(r.page), before: r.before, now: r.now, change: r.change, dir: r.change < 0 ? 'down' : 'up' }));
  const snippets = (o.moves ?? []).filter((m) => m.kind === 'snippet').slice(0, 2)
    .map((m, i) => ({ t: `q${i + 1}`, query: m.query, position: m.position, views: m.views, clicks: m.clicks ?? 0 }));
  return { rows, snippets, unit };
}

/** Recorded visits that stopped at a step (GET /funnel-stopped rows), newest first, at most three on the desk. */
export const visitsView = (sessions) => (sessions ?? []).slice(0, 3).map((s, i) => ({ ...s, t: `v${i + 1}` }));

/** Where visits came from (internals/analyticsModel.js channelRows, with each row's share), at most five. */
export const trafficView = (rows) => (rows ?? []).filter((r) => r.visits > 0).slice(0, 5).map((r, i) => ({ ...r, t: `c${i + 1}` }));

// ---- typed words to a job ----

/** One of the three jobs, or null (nothing is sent anywhere for a question this cannot answer). */
export function jobOf(text) {
  const t = String(text ?? '').toLowerCase();
  if (/\bfix\b|wrong|broken|stuck|stop|drop|leav|lose|losing|funnel|checkout/.test(t)) return 'fix';
  if (/come from|coming from|source|channel|where .*visit|who sends/.test(t)) return 'traffic';
  if (/traffic|seo|google|rank|search|more visit|grow/.test(t)) return 'google';
  return null;
}

// ---- scripts ----

/** Steps in time order; a builder adds at a running clock. */
function scriptOf() {
  const steps = [];
  let t = 0;
  return {
    at: (dt, ...acts) => { t += dt; for (const a of acts) steps.push({ at: Math.round(t * 100) / 100, ...a }); },
    done: () => steps,
  };
}
const status = (text, state = 'work') => ({ type: 'status', text, state });
const cursor = (target, label, ax = 0.4, ay = 0.6) => ({ type: 'cursor', target, label, ax, ay });

/**
 * "What should I fix first?": the main funnel row by row, the step that loses most, the recorded visits that stopped
 * there, and (only when the Site health read has them) the clicks that did nothing on the page those visits ended on.
 * @param {{ rows: any[], stopped?: any[] | null, dead?: { path: string, text: string, n: number } | null }} reads
 */
export function fixScript({ rows, stopped = null, dead = null }) {
  const f = funnelView(rows);
  const s = scriptOf();
  const most = f.find((r) => r.most && r.lost != null) ?? null;
  s.at(0.4, status(DESK.st.fixRead), { type: 'presence', pane: 'funnel' }, cursor('f-head', DESK.cur.reading, 0.5, 1.4));
  s.at(1.2, { type: 'line', key: 'fix-read', text: fill(DESK.did.fixRead, { steps: count(f.length, U.step, U.steps), visits: count(f[0]?.people ?? 0, U.visit, U.visits) }), label: EVIDENCE.measured });
  f.forEach((r, i) => s.at(i === 0 ? 0 : 0.7, { type: 'read', target: r.t }, cursor(r.t, i === 0 ? DESK.cur.reading : null)));
  if (!most) {
    s.at(1, { type: 'line', key: 'fix-none', text: DESK.did.fixNone, label: null });
    s.at(0.8, status(DESK.worker.doneNone, 'done'), { type: 'presence', pane: null }, cursor(f.at(-1)?.t ?? 'f-head', DESK.cur.done));
    s.at(1.6, { type: 'leave' });
    return s.done();
  }
  const facts = { step: most.name, lost: num(most.lost), reached: num(most.people), share: most.lostShare };
  s.at(1, status(fill(DESK.st.fixCheck, facts)), cursor(most.lostT, DESK.cur.checking, 0.2, 0.5),
    { type: 'line', key: 'fix-stopped', text: fill(DESK.did.fixStopped, facts), label: EVIDENCE.measured });
  s.at(1, { type: 'pin', target: most.lostT, n: 1 }, cursor(most.lostT, DESK.cur.marked, 0.2, 0.5));
  const v = visitsView(stopped);
  if (v.length) {
    s.at(1, { type: 'open', pane: 'visits' }, { type: 'presence', pane: 'visits' }, status(DESK.st.fixVisits), cursor(v[0].t, DESK.cur.reading, 0.7, 0.5),
      { type: 'line', key: 'fix-visits', text: fill(DESK.did.fixVisits, { n: count(stopped.length, U.recorded, U.recordeds) }), label: EVIDENCE.measured });
    v.forEach((r, i) => s.at(i === 0 ? 0.2 : 0.8, { type: 'read', target: r.t }, { type: 'visit', target: r.t }, cursor(r.t, null, 0.7, 0.5)));
    if (dead) s.at(0.9, { type: 'line', key: 'fix-dead', text: fill(DESK.did.fixDead, { path: dead.path, text: dead.text, n: num(dead.n) }), label: EVIDENCE.measured });
  }
  const text = [fill(DESK.card.fix, facts), v.length ? fill(DESK.card.fixVisits, { n: num(stopped.length) }) : null].filter(Boolean).join(' ');
  s.at(1.1, cursor(most.lostT, DESK.cur.found, 0.2, 0.5), {
    type: 'found', key: `desk:fix:${most.name}`, tone: 'fix', tag: SHELL.fix, text, label: EVIDENCE.measured,
    pane: v.length ? 'visits' : 'funnel', from: most.lostT, short: fill(DESK.card.fixShort, facts), todo: todoTitle(fill(DESK.card.fixTodo, facts)), top: fill(DESK.top.fix, facts),
  });
  s.at(1.3, status(fill(DESK.worker.done, { n: count(1, U.thing, U.things) }), 'done'), { type: 'presence', pane: null }, cursor(most.lostT, DESK.cur.done, 0.2, 0.5));
  s.at(1.8, { type: 'leave' });
  return s.done();
}

/**
 * "Where do my visits come from?": the traffic pane's rows, then the answer in the read's own numbers.
 * @param {{ rows: any[], total: number }} reads
 */
export function trafficScript({ rows, total }) {
  const c = trafficView(rows);
  const s = scriptOf();
  s.at(0.4, { type: 'open', pane: 'traffic' }, { type: 'presence', pane: 'traffic' }, status(DESK.st.traffic), cursor('t-head', DESK.cur.reading, 0.5, 1.4),
    { type: 'line', key: 'traffic-read', text: fill(DESK.did.traffic, { n: num(total ?? 0) }), label: EVIDENCE.measured });
  c.forEach((r, i) => s.at(i === 0 ? 0.7 : 0.6, { type: 'read', target: r.t }, cursor(r.t, i === 0 ? DESK.cur.reading : null)));
  const say = (tpl, r) => fill(tpl, { name: r.name, n: num(r.visits), total: num(total), share: r.share });
  const text = c.length ? [say(DESK.reply.traffic, c[0]), c[1] ? say(DESK.reply.trafficNext, c[1]) : null].filter(Boolean).join(' ') : DESK.reply.trafficNone;
  s.at(1, { type: 'reply', key: 'traffic-reply', text, label: c.length ? EVIDENCE.measured : null, pane: 'traffic' },
    status(DESK.worker.answered, 'done'), { type: 'presence', pane: null }, cursor(c.at(-1)?.t ?? 't-head', DESK.cur.done));
  s.at(1.6, { type: 'leave' });
  return s.done();
}

/**
 * "Get more traffic", its first part: Pages on Google row by row, the page that fell most, and a Grow card in Google's
 * own numbers (the SEO Overview's sentence for that page when it has one). The site audit and the SEO steps follow it.
 * @param {{ o: any, r: any }} reads the /seo/overview answer and the site's result words
 */
export function googleScript({ o, r }) {
  const g = googleView(o);
  const s = scriptOf();
  if (!o?.search) {
    s.at(0.4, status(DESK.st.google), { type: 'presence', pane: 'google' }, cursor('s-head', DESK.cur.reading, 0.5, 1.4),
      { type: 'line', key: 'google-none', text: SEO_OVERVIEW.gscTile[o?.searchConsole] ?? SEO_OVERVIEW.gscTile.waiting, label: null });
    s.at(1, status(DESK.worker.doneNone, 'done'), { type: 'presence', pane: null }, { type: 'leave' });
    return s.done();
  }
  s.at(0.4, status(DESK.st.google), { type: 'presence', pane: 'google' }, cursor('s-head', DESK.cur.reading, 0.5, 1.4),
    { type: 'line', key: 'google-read', text: DESK.did.google, label: EVIDENCE.indexedConsole });
  g.rows.forEach((row, i) => s.at(i === 0 ? 1.2 : 0.7, { type: 'read', target: row.t }, cursor(row.t, i === 0 ? DESK.cur.reading : null, 0.3, 0.6)));
  g.snippets.forEach((q) => s.at(0.7, { type: 'read', target: q.t }, cursor(q.t, DESK.cur.checking, 0.3, 0.6)));
  const down = g.rows.filter((x) => x.dir === 'down').sort((a, b) => a.change - b.change)[0] ?? null;
  if (!down) {
    s.at(0.9, { type: 'line', key: 'google-flat', text: DESK.did.googleNone, label: EVIDENCE.indexedConsole });
    s.at(0.8, status(DESK.worker.doneNone, 'done'), { type: 'presence', pane: null }, cursor(g.rows.at(-1)?.t ?? 's-head', DESK.cur.done));
    s.at(1.6, { type: 'leave' });
    return s.done();
  }
  const facts = { path: down.path, before: num(down.before), now: num(down.now), unit: g.unit };
  s.at(1, { type: 'flag', target: down.t }, { type: 'pin', target: down.chgT, n: 1 }, cursor(down.chgT, DESK.cur.marked, 0.3, 0.6),
    { type: 'line', key: 'google-down', text: fill(DESK.did.googleDown, facts), label: EVIDENCE.indexedConsole });
  const move = (o.moves ?? []).find((m) => m.kind === 'recover' && m.page === down.page) ?? null;
  const said = move ? seoMoveLine(move, r) : null;
  s.at(1.3, cursor(down.chgT, DESK.cur.found, 0.3, 0.6), {
    type: 'found', key: `desk:google:${down.path}`, tone: 'grow', tag: SHELL.grow, text: said ? `${said.lever} ${said.facts}` : fill(DESK.did.googleDown, facts), label: EVIDENCE.indexedConsole,
    pane: 'google', from: down.chgT, short: DESK.card.googleShort, todo: todoTitle(fill(DESK.card.googleTodo, facts)), top: fill(DESK.top.google, facts),
  });
  s.at(1.3, status(fill(DESK.worker.done, { n: count(1, U.thing, U.things) }), 'done'), { type: 'presence', pane: null }, cursor(down.chgT, DESK.cur.done, 0.3, 0.6));
  s.at(1.8, { type: 'leave' });
  return s.done();
}

// ---- what the room draws ----

export const showStart = () => ({
  worker: { text: DESK.worker.idle, state: 'idle', t0: null, ms: null },
  presence: {}, cursor: null, pins: {}, flags: {}, visit: null, opened: [], stream: [], top: null, topTick: 0,
});

/** Apply one step. `now` (ms) comes with the step from the player, so this stays pure. */
export function showReducer(s, a) {
  switch (a.type) {
    case 'status': {
      const starts = a.state === 'work' && s.worker.state !== 'work';
      const stops = a.state !== 'work' && s.worker.state === 'work';
      return { ...s, worker: { text: a.text, state: a.state, t0: starts ? a.now : s.worker.t0, ms: stops ? a.now - s.worker.t0 : starts ? null : s.worker.ms } };
    }
    case 'presence': {
      const presence = Object.fromEntries(Object.entries(s.presence).map(([p, v]) => [p, v === 'here' ? 'was' : v]));
      if (a.pane) presence[a.pane] = 'here';
      return { ...s, presence };
    }
    case 'cursor': return { ...s, cursor: { target: a.target, label: a.label ?? s.cursor?.label ?? '', ax: a.ax, ay: a.ay } };
    // ux-14 / sam-17: once the AI leaves, the pane it was on says "was here", not "is here".
    case 'leave': return { ...s, cursor: null, presence: Object.fromEntries(Object.entries(s.presence).map(([p, v]) => [p, v === 'here' ? 'was' : v])) };
    case 'pin': return { ...s, pins: { ...s.pins, [a.target]: a.n } };
    case 'flag': return { ...s, flags: { ...s.flags, [a.target]: true } };
    case 'visit': return { ...s, visit: a.target };
    case 'open': return s.opened.includes(a.pane) ? s : { ...s, opened: [...s.opened, a.pane] };
    case 'ask': return { ...s, stream: [...s.stream, { kind: 'q', key: `q${s.stream.length}`, text: a.text }] };
    case 'line': {
      // ui2-6 / pu2-5 (17 Nov): "Read your to-do list." three times in a row shows once, with its count.
      const last = s.stream[s.stream.length - 1];
      if (last?.kind === 'step' && last.text === a.text && (last.pane ?? null) === (a.pane ?? null)) return { ...s, stream: [...s.stream.slice(0, -1), { ...last, n: (last.n ?? 1) + 1, at: a.now ?? last.at }] };
      return { ...s, stream: [...s.stream, { kind: 'step', key: `${a.key}:${s.stream.length}`, text: a.text, label: a.label ?? null, pane: a.pane ?? null, params: a.params ?? null, at: a.now ?? null }] };
    }
    case 'reply': return { ...s, stream: [...s.stream, { kind: 'a', key: `${a.key}:${s.stream.length}`, text: a.text, label: a.label ?? null, pane: a.pane ?? null, at: a.now ?? null }] };
    case 'note': return { ...s, stream: [...s.stream, { kind: 'note', key: `n${s.stream.length}`, text: a.text, alert: Boolean(a.alert), ...(a.again ? { again: a.again } : {}) }] };
    // Owner, 17 Nov ("Do it all"): a change Convertlyft made itself, with what puts it back when it can be; then that
    // Undo's outcome (null while it runs, true put back, false it failed).
    case 'act': return { ...s, stream: [...s.stream, { kind: 'act', key: `${a.key}:${s.stream.length}`, text: a.text, undo: typeof a.undo === 'function' ? a.undo : null, undone: undefined, pane: a.pane ?? null, at: a.now ?? null }] };
    // CVL-942 (owner, 18 Nov): a content brief Convertlyft started or read; its card follows it until it is written.
    // Started twice, it is the same card.
    case 'brief': {
      if (typeof a.keyword !== 'string' || !a.keyword.trim()) return s;
      if (s.stream.some((x) => x.kind === 'brief' && x.keyword === a.keyword && (x.page ?? null) === (a.page ?? null))) return s;
      return { ...s, stream: [...s.stream, { kind: 'brief', key: `brief:${s.stream.length}`, keyword: a.keyword, market: a.market ?? null, page: a.page ?? null, at: a.now ?? null }] };
    }
    // ux3 minor 4: Ask again, once pressed, goes.
    case 'again': return { ...s, stream: s.stream.map((x) => (x.key === a.key ? { ...x, again: null } : x)) };
    case 'undone': return { ...s, stream: s.stream.map((x) => (x.key === a.key ? { ...x, undone: a.ok } : x)) };
    case 'found': {
      if (s.stream.some((x) => x.kind === 'found' && x.todoKey === a.key)) return s; // asked twice: the same card, once
      const card = { kind: 'found', key: `${a.key}:${s.stream.length}`, todoKey: a.key, tone: a.tone, tag: a.tag, text: a.text, label: a.label ?? null, pane: a.pane, from: a.from ?? null, short: a.short ?? '', todo: a.todo, top: a.top, at: a.now ?? null, flying: Boolean(a.from) && !a.instant };
      const stream = [...s.stream, card];
      const cards = stream.filter((x) => x.kind === 'found');
      return { ...s, stream, top: cards.length > 1 ? fill(DESK.top.many, { n: num(cards.length) }) : fill(DESK.top.found, { text: a.top }), topTick: s.topTick + 1 };
    }
    // CVL-942: by the card's key, or by its to-do key when the chip had nowhere to fly (the AI panel folded to its rail)
    case 'landed': return { ...s, stream: s.stream.map((x) => (x.key === a.key || (a.todoKey && x.todoKey === a.todoKey) ? { ...x, flying: false } : x)) };
    default: return s;
  }
}

/** The whole script at once (reduced motion, or a job found already played): the finished state. */
export const showAll = (s, script, now) => script.reduce((acc, step) => showReducer(acc, { ...step, now, instant: true }), s);

/** How many cards the stream holds. */
export const foundCount = (s) => s.stream.filter((x) => x.kind === 'found').length;
