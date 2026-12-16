import * as React from 'react';
import PropTypes from 'prop-types';
import { connectCall } from '../../internals/connect-call';
import { todosChanged } from '../../internals/todoCount';
import { lastUsedText } from '../../internals/developer-tokens';
import { fmtDate, fmtTime } from '../../seo/room/format';
import { DESK } from '../../../../../../packages/db/src/owner-words';
import { Mark } from './DeskPanes';
import { loadAppsFolded, saveAppsFolded } from '../../internals/deskStore';
import { answerBlocks } from '../../internals/deskText';
import DeskBriefCard from './DeskBriefCard';

// CVL-924 — "AI at work", the side column in the approved mockup's markup: who can work here (Convertlyft, and the
// site's connected AI apps with when each was last used), what they did (one stream of lines, answers and cards), and
// the ask box with its starter questions.
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const two = (n) => String(n).padStart(2, '0');
const clock = (ms) => `${Math.floor(ms / 60000)}:${two(Math.floor(ms / 1000) % 60)}`;
const stamp = (at) => (at == null ? '' : typeof at === 'number' ? fmtTime(new Date(at).toISOString()) : /T/.test(at) ? `${fmtDate(at)} ${fmtTime(at)}` : fmtDate(at));
const CHECK = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>;
const SEND = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5.5M6 11l6-6 6 6" /></svg>;
const CHEVRON = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="m10 7.5 4.5 4.5-4.5 4.5" /></svg>;

// Owner, 17 Nov ("the formatting of text is poor"): an answer keeps its paragraphs, lists, bold lead lines and code
// marks (internals/deskText.js). Every part is text React escapes; nothing in an answer is read as HTML.
const inline = (parts) => parts.map((p, i) => (p.t === 'code' ? <code key={i}>{p.v}</code> : p.t === 'b' ? <strong key={i}>{p.v}</strong> : p.v));
export function Answer({ text }) {
  return (
    <div className="ans">
      {answerBlocks(text).map((b, i) => {
        if (b.type === 'h') return <h3 key={i}>{inline(b.parts)}</h3>;
        if (b.type === 'p') return <p key={i}>{inline(b.parts)}</p>;
        if (b.type === 'table') {
          return (
            <div key={i} className="tbl"><table>
              {b.head ? <thead><tr>{b.head.map((c, j) => <th key={j} scope="col">{inline(c)}</th>)}</tr></thead> : null}
              <tbody>{b.rows.map((r, j) => <tr key={j}>{r.map((c, k) => <td key={k}>{inline(c)}</td>)}</tr>)}</tbody>
            </table></div>
          );
        }
        const List = b.type;
        return <List key={i} start={b.type === 'ol' && b.start !== 1 ? b.start : undefined}>{b.items.map((it, j) => <li key={j}>{inline(it)}</li>)}</List>;
      })}
    </div>
  );
}
Answer.propTypes = { text: PropTypes.string.isRequired };

/** The worker's timer: runs while it works, holds its time when it stops. */
function Timer({ worker }) {
  const [, tick] = React.useReducer((n) => n + 1, 0);
  React.useEffect(() => {
    if (worker.state !== 'work') return undefined;
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [worker.state]);
  const ms = worker.state === 'work' && worker.t0 != null ? Date.now() - worker.t0 : worker.ms;
  return <span className="tm">{ms == null ? '0:00' : clock(ms)}</span>;
}
Timer.propTypes = { worker: PropTypes.object.isRequired };

/** A card under What they did. Added to What to do on the press and only on the press. */
function Card({ ws, item, canAdd, onShow }) {
  const [state, setState] = React.useState('idle');
  const add = async () => {
    setState('adding');
    const res = await connectCall('/connect/todos/add', { method: 'POST', body: { ws, title: item.todo, key: item.todoKey } });
    if (res.status !== 200) { setState('failed'); return; }
    setState('added');
    todosChanged();
  };
  return (
    <li className={`it found${item.flying ? ' wait' : ''}`} data-found="" data-key={item.key} data-todo-key={item.todoKey}>
      <div className={`fc ${item.tone}`}>
        <div className="fh"><span className={`tag ${item.tone}`}>{item.tag}</span>{item.label ? <span className="ev">{item.label}</span> : null}</div>
        <p>{item.text}</p>
        <div className="ff">
          <span className="by"><Mark />{DESK.who}{item.at ? <> · <time>{stamp(item.at)}</time></> : null}</span>
          {state === 'added' ? <span className="st ok">{CHECK}{DESK.found.added}</span> : canAdd && item.todo ? (
            <button className="add" type="button" onClick={add} disabled={state === 'adding'}>{state === 'adding' ? DESK.found.adding : DESK.found.add}</button>
          ) : null}
          {item.pane ? <button className="lnk" type="button" onClick={() => onShow(item.pane)}>{DESK.showMe}</button> : null}
        </div>
        {state === 'failed' ? <p className="note" role="alert">{DESK.found.notAdded}</p> : null}
      </div>
    </li>
  );
}
Card.propTypes = { ws: PropTypes.string.isRequired, item: PropTypes.object.isRequired, canAdd: PropTypes.bool, onShow: PropTypes.func.isRequired };

/**
 * CVL-942 (owner, 16 Nov: "collapse the part showing the AI part"; a thin rail): folded, the panel is one button that
 * opens it again, carrying Convertlyft's mark, the working dot and how many things need the owner (amber only then).
 */
function Rail({ need, working, onOpen }) {
  return (
    <aside className="agents rail" aria-label={DESK.ais}>
      <button type="button" className="rail-open" aria-label={DESK.rail.open} title={DESK.rail.open} onClick={onOpen}>
        <span className="mk cv" aria-hidden="true">C</span>
        <span className={`dot${working ? ' live' : ''}`} aria-hidden="true" />
        <span className={`rail-need${need ? ' amber' : ''}`} aria-hidden="true"><b>{need}</b></span>
        <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 6.5-5.5 5.5 5.5 5.5" /></svg>
      </button>
    </aside>
  );
}
Rail.propTypes = { need: PropTypes.number, working: PropTypes.bool, onOpen: PropTypes.func.isRequired };

/**
 * Owner, 17 Nov ("Do it all"): a change Convertlyft made itself, said as done. Undo shows while the change can be put
 * back (its engine gave a way to); once pressed it says whether it was.
 */
function Act({ item, onUndo, onShow }) {
  const state = item.undone === true ? DESK.act.undone : item.undone === false ? DESK.act.undoFailed : null;
  return (
    <li className="it step act" data-line="done">
      <Mark />
      <div>
        <p>{item.text}</p>
        <small>{DESK.who}{item.at ? ` · ${stamp(item.at)}` : ''}
          {item.undo && item.undone === undefined ? <button className="lnk" type="button" onClick={() => onUndo(item)}>{DESK.act.undo}</button> : null}
          {state ? <span className="undone" role="status"> · {state}</span> : null}
          {item.pane ? <button className="lnk" type="button" onClick={() => onShow(item.pane)}>{DESK.showMe}</button> : null}</small>
      </div>
    </li>
  );
}
Act.propTypes = { item: PropTypes.object.isRequired, onUndo: PropTypes.func.isRequired, onShow: PropTypes.func.isRequired };

export default function DeskSide({ ws, worker, apps, items, canAdd, busy, onShow, onJob, onAsk, said, folded = false, need = 0, working = false, onOpen = () => {}, onUndo = () => {}, announce = '', ai = false, onStop = null, onAgain = null, onBrief = () => {} }) {
  const [filter, setFilter] = React.useState('all');
  const [typed, setTyped] = React.useState('');
  // Owner, 17 Nov: the connected AI apps fold under one line; Convertlyft's own line stays, with its status.
  const [appsFolded, setAppsFolded] = React.useState(loadAppsFolded);
  const foldApps = () => { const next = !appsFolded; setAppsFolded(next); saveAppsFolded(next); };
  const stream = React.useRef(null);
  const found = items.filter((x) => x.kind === 'found').length;
  React.useEffect(() => {
    const el = stream.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    // Owner, 17 Nov: a new answer shows its start; a long one used to land scrolled to its last lines.
    const last = el.lastElementChild;
    if (items.at(-1)?.kind === 'a' && last) el.scrollTop += last.getBoundingClientRect().top - el.getBoundingClientRect().top - 8;
  }, [items.length, folded]);
  const submit = (e) => { e.preventDefault(); const t = typed.trim(); if (!t) return; setTyped(''); onAsk(t); };
  if (folded) return <Rail need={need} working={working} onOpen={onOpen} />;
  return (
    <aside className="agents" data-filter={filter} aria-label={DESK.ais}>
      <ul className="ag-list">
        <li className="ag" data-agent="cv" data-state={worker.state}>
          <button type="button" onClick={() => onShow(null)}>
            <span className="mk cv" aria-hidden="true">C</span>
            <span className="agt"><b>{DESK.who}</b><span className="src">{DESK.worker.src}</span><span className="ags" data-worker="">{worker.text}</span></span>
            <Timer worker={worker} />
          </button>
        </li>
        {apps.length ? (
          <li className="ag-more">
            <button type="button" aria-expanded={!appsFolded} onClick={foldApps}>
              <span className="mks" aria-hidden="true">
                {apps.slice(0, 4).map((a) => <span key={a.app} className="mk app">{a.app.slice(0, 2).toUpperCase()}</span>)}
              </span>
              <span className="lbl">{fill(apps.length === 1 ? DESK.app.countOne : DESK.app.count, { n: apps.length })}</span>
              {CHEVRON}
            </button>
          </li>
        ) : null}
        {appsFolded ? null : apps.map((a) => (
          <li key={a.app} className="ag" data-agent="app" data-state="idle">
            <button type="button" tabIndex={-1}>
              <span className="mk app" aria-hidden="true">{a.app.slice(0, 2).toUpperCase()}</span>
              <span className="agt"><b>{a.app}</b><span className="src">{DESK.app.src}</span>
                <span className="ags">{a.last_used_at ? fill(DESK.app.used, { when: lastUsedText(a.last_used_at) }) : DESK.app.unused}</span></span>
              <span className="tm" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
      <div className="st-head">
        <h2>{DESK.did.heading}</h2>
        <div className="seg" role="group">
          <button type="button" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>{DESK.filter.all}</button>
          <button type="button" aria-pressed={filter === 'found'} onClick={() => setFilter('found')}>{DESK.filter.found} <span>{found}</span></button>
        </div>
      </div>
      <ol className="stream" ref={stream} tabIndex={0} aria-label={DESK.did.heading}>
        {items.length === 0 ? <li className="it note">{DESK.did.empty}</li> : null}
        {filter === 'found' && found === 0 ? <li className="it note">{DESK.filter.none}</li> : null}
        {items.map((x) => {
          if (x.kind === 'found') return <Card key={x.key} ws={ws} item={x} canAdd={canAdd} onShow={onShow} />;
          if (x.kind === 'q') return <li key={x.key} className="it q">{x.text}</li>;
          if (x.kind === 'note') return <li key={x.key} className="it note" role={x.alert ? 'alert' : undefined}>{x.text}{x.again && onAgain ? <button type="button" className="lnk" onClick={(e) => { const box = e.currentTarget.closest('.cvl-desk')?.querySelector('.composer textarea'); onAgain(x.again, x.key); box?.focus(); }}>{DESK.ask.again}</button> : null}</li>;
          if (x.kind === 'act') return <Act key={x.key} item={x} onUndo={onUndo} onShow={onShow} />;
          if (x.kind === 'brief') return <DeskBriefCard key={x.key} ws={ws} item={x} when={stamp(x.at)} onReview={onBrief} />;
          return (
            <li key={x.key} className={`it ${x.kind === 'a' ? 'a' : 'step'}`} data-line={x.state ?? 'done'}>
              <Mark />
              <div>
                {x.kind === 'a' ? <Answer text={x.text} /> : <p>{x.text}{x.n > 1 ? <><small className="times" aria-hidden="true">{DESK.did.times.replace('{n}', String(x.n))}</small><span className="sr">{` ${DESK.did.timesSr.replace('{n}', String(x.n))}`}</span></> : null}</p>}
                {x.kind === 'a' ? (
                  <div className="ff">{x.label ? <span className="ev">{x.label}</span> : null}<span className="by"><time>{stamp(x.at)}</time></span>
                    {x.pane ? <button className="lnk" type="button" onClick={() => onShow(x.pane)}>{DESK.showMe}</button> : null}</div>
                ) : (
                  <small>{x.state === 'working' ? `${DESK.tally.working} · ` : ''}{x.label ? `${x.label} · ` : ''}{DESK.who}{x.at ? ` · ${stamp(x.at)}` : ''}
                    {x.pane ? <button className="lnk" type="button" onClick={() => onShow(x.pane, x.params)}>{DESK.showMe}</button> : null}</small>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <form className="composer" onSubmit={submit}>
        <div className="starters">
          <button type="button" disabled={busy} onClick={() => onJob('fix')}>{DESK.jobs.fix}</button>
          <button type="button" disabled={busy} onClick={() => onJob('traffic')}>{DESK.jobs.traffic}</button>
          <button type="button" disabled={busy} onClick={() => onJob('google')} data-job="traffic">{DESK.box.traffic}</button>
        </div>
        <div className="box">
          <textarea rows={1} value={typed} placeholder={DESK.ask.placeholder} aria-label={DESK.ask.placeholder}
            onChange={(e) => setTyped(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) submit(e); if (e.key === 'Escape' && onStop) { e.preventDefault(); onStop(); } }} />
          {onStop ? <button className="btn sm stop" type="button" onClick={(e) => { const box = e.currentTarget.closest('.box')?.querySelector('textarea'); onStop(); box?.focus(); }}>{DESK.ask.stop}</button> : null}
          <button className="send" type="submit" aria-label={DESK.ask.send} disabled={!typed.trim()}>{SEND}</button>
        </div>
        {said ? <p className="foot" role="status" data-said="">{said}</p> : <p className="foot">{ai ? DESK.ask.footAi : DESK.ask.foot}</p>}
        <p className="sr" aria-live="polite" data-announce="">{announce}</p>
      </form>
    </aside>
  );
}
DeskSide.propTypes = {
  ws: PropTypes.string.isRequired, worker: PropTypes.object.isRequired, apps: PropTypes.array.isRequired, items: PropTypes.array.isRequired,
  canAdd: PropTypes.bool, busy: PropTypes.bool, onShow: PropTypes.func.isRequired, onJob: PropTypes.func.isRequired, onAsk: PropTypes.func.isRequired, said: PropTypes.string,
  folded: PropTypes.bool, need: PropTypes.number, working: PropTypes.bool, onOpen: PropTypes.func, onUndo: PropTypes.func, announce: PropTypes.string, ai: PropTypes.bool, onStop: PropTypes.func, onAgain: PropTypes.func, onBrief: PropTypes.func,
};
