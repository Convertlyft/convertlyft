import * as React from 'react';
import PropTypes from 'prop-types';
import CrawlLive from '../../seo/room/CrawlLive';
import { fmtDate, fmtNum } from '../../seo/room/format';
import { rowFacts, rowMarks, rowTime } from '../../internals/sessionsPage';
import { funnelView, googleView, trafficView, visitsView } from '../../internals/deskShow';
import { DESK, EVIDENCE, FUNNEL_WORDS, SEO_OVERVIEW as OV, SHELL } from '../../../../../../packages/db/src/owner-words';
import { countPct } from '../../../../count-compare.mjs';
import { tooSlowLine } from '../../internals/analyticsModel';

// CVL-924 — "AI at work", the panes, in the approved mockup's own markup (agent-desk/index.html) and classes
// (deskStyles.js). Each pane's numbers are its owning room's read; rows carry `data-t`, the names a job points at.
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const Ic = ({ d, fill: f = false }) => (
  <svg className="ic" viewBox="0 0 24 24" aria-hidden="true" style={f ? { fill: 'currentColor', stroke: 'none' } : undefined}>{d}</svg>
);
Ic.propTypes = { d: PropTypes.node, fill: PropTypes.bool };
const GRIP = <><circle cx="8.5" cy="5.5" r="1.7" /><circle cx="15.5" cy="5.5" r="1.7" /><circle cx="8.5" cy="12" r="1.7" /><circle cx="15.5" cy="12" r="1.7" /><circle cx="8.5" cy="18.5" r="1.7" /><circle cx="15.5" cy="18.5" r="1.7" /></>;
const MAX = <path d="M5 9.5V5h4.5M19 9.5V5h-4.5M5 14.5V19h4.5M19 14.5V19h-4.5" />;
const X = <path d="m6.5 6.5 11 11M17.5 6.5l-11 11" />;
const OPEN = <path d="M9 6.5h8.5V15M17.5 6.5 7 17" />;
// a speech mark: the pane's own ask box (owner, 17 Nov)
const ASK = <path d="M5 6.5h14v9H10l-4 3.5v-3.5H5z" />;
const CORNER = <path d="M19 12.5 12.5 19M19 7 7 19" />;

/**
 * CVL-942 (owner, 16 Nov: "we need more space"): a pane's size handle. The arrow keys make it wider, narrower, taller
 * or shorter; dragged, it snaps once the pointer has gone half a column, or half a row, past where it started.
 */
function SizeHandle({ span, onSize }) {
  const from = React.useRef(null);
  const want = (next) => { if ((next.w && next.w !== span.w) || (next.h && next.h !== span.h)) onSize(next); };
  const onKeyDown = (e) => {
    const next = { ArrowRight: { w: 'full' }, ArrowLeft: { w: 'half' }, ArrowDown: { h: 'tall' }, ArrowUp: { h: 'normal' } }[e.key];
    if (!next) return;
    e.preventDefault();
    e.stopPropagation();
    want(next);
  };
  const onPointerDown = (e) => {
    const pane = e.currentTarget.closest('.pane');
    const desk = pane?.parentElement;
    if (!pane || !desk) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    from.current = { x: e.clientX, y: e.clientY, col: (desk.getBoundingClientRect().width - 16) / 2, row: pane.getBoundingClientRect().height / (span.h === 'tall' ? 2 : 1) };
  };
  const onPointerUp = (e) => {
    const f = from.current;
    from.current = null;
    if (!f) return;
    const dx = e.clientX - f.x;
    const dy = e.clientY - f.y;
    want({ ...(dx > f.col / 2 ? { w: 'full' } : dx < -f.col / 2 ? { w: 'half' } : {}), ...(dy > f.row / 2 ? { h: 'tall' } : dy < -f.row / 2 ? { h: 'normal' } : {}) });
  };
  return (
    <button
      className="psize" type="button" aria-label={DESK.pane.size}
      onKeyDown={onKeyDown} onPointerDown={onPointerDown} onPointerUp={onPointerUp} onPointerCancel={() => { from.current = null; }}
    >
      <Ic d={CORNER} />
    </button>
  );
}
SizeHandle.propTypes = { span: PropTypes.shape({ w: PropTypes.string, h: PropTypes.string }).isRequired, onSize: PropTypes.func.isRequired };
const Tri = ({ up }) => <svg className="tri" viewBox="0 0 10 10" aria-hidden="true"><path d={up ? 'M5 1.5 9.2 8.5H.8z' : 'M5 8.5.8 1.5h8.4z'} /></svg>;
Tri.propTypes = { up: PropTypes.bool };

/** Convertlyft's mark, as the mockup marks a worker. */
export const Mark = ({ small = false }) => <span className={`mk cv${small ? '' : ''}`} aria-hidden="true">C</span>;
Mark.propTypes = { small: PropTypes.bool };

/** A numbered pin on what a job singled out. */
const Pin = ({ n }) => (n ? <span className="pin cv">{n}</span> : null);
Pin.propTypes = { n: PropTypes.number };

/** One pane: its title row (grip, title and what it is from, the name tag, fill, take off), then its body. */
export function Pane({ id, head, sub, tag, order, pos, full, onOff, onFill, onKey, onDragStart, onDrop, onDragOver, children, rec = false, span = { w: 'half', h: 'normal' }, onSize = null, title: named = null, room = false, onOpen = null, added = false, onSeen = null, onAsk = null, askOpen = false, ask = null }) {
  const title = named ?? DESK.panes[id];
  // Owner, 17 Nov: a pane Convertlyft put on itself says so until the owner presses or types in it.
  const seen = added && onSeen ? onSeen : undefined;
  return (
    <article
      className={`pane${full ? ' max' : ''}`} data-pane={id} data-pos={pos} data-here={tag ?? ''} data-w={span.w} data-h={span.h}
      style={{ order, viewTransitionName: `desk-${id}` }} aria-label={title} tabIndex={-1}
      onDragOver={onDragOver} onDrop={onDrop} onPointerDownCapture={seen} onKeyDownCapture={seen}
      onKeyDown={full ? (e) => { if (e.key === 'Escape') { e.preventDefault(); onFill(); } } : undefined}
    >
      <header className="ph">
        <button className="grip" type="button" aria-label={DESK.pane.move} draggable onKeyDown={onKey} onDragStart={onDragStart}><Ic d={GRIP} fill /></button>
        <div className="pt" data-t={head}><h2>{title}</h2>{sub ? <small>{sub}</small> : null}{added ? <span className="ptag" title={DESK.pane.added}>{DESK.pane.added}</span> : null}</div>
        <span className={`pres${tag === 'here' ? ' on cv' : tag === 'was' ? ' was' : ''}`}>{tag ? <><Mark />{tag === 'here' ? DESK.here : DESK.wasHere}</> : null}</span>
        {onAsk ? <button className="pbtn" type="button" data-act="ask" aria-label={DESK.pane.ask.replace('{title}', title)} title={DESK.pane.ask.replace('{title}', title)} aria-expanded={askOpen} onClick={onAsk}><Ic d={ASK} /></button> : null}
        {onOpen ? <button className="pbtn" type="button" data-act="open" aria-label={DESK.pane.open.replace('{title}', title)} title={DESK.pane.open.replace('{title}', title)} onClick={onOpen}><Ic d={OPEN} /></button> : null}
        <button className="pbtn" type="button" data-act="max" aria-label={`${full ? DESK.pane.unfill : DESK.pane.fill}: ${title}`} aria-pressed={full} onClick={onFill}><Ic d={MAX} /></button>
        <button className="pbtn" type="button" data-act="close" aria-label={`${DESK.pane.off}: ${title}`} onClick={onOff}><Ic d={X} /></button>
      </header>
      <div className={`pb${rec ? ' rec' : ''}${room ? ' room' : ''}`}>{children}</div>
      {askOpen ? ask : null}
      {onSize && !full ? <SizeHandle span={span} onSize={onSize} /> : null}
    </article>
  );
}
Pane.propTypes = {
  id: PropTypes.string.isRequired, head: PropTypes.string, sub: PropTypes.string, tag: PropTypes.string, order: PropTypes.number, pos: PropTypes.number,
  full: PropTypes.bool, onOff: PropTypes.func, onFill: PropTypes.func, onKey: PropTypes.func, onDragStart: PropTypes.func, onDrop: PropTypes.func, onDragOver: PropTypes.func,
  title: PropTypes.string, room: PropTypes.bool, onOpen: PropTypes.func, added: PropTypes.bool, onSeen: PropTypes.func,
  onAsk: PropTypes.func, askOpen: PropTypes.bool, ask: PropTypes.node,
  children: PropTypes.node, rec: PropTypes.bool, span: PropTypes.shape({ w: PropTypes.string, h: PropTypes.string }), onSize: PropTypes.func,
};

const Empty = ({ alert = false, children }) => <p className="empty" role={alert ? 'alert' : undefined}>{children}</p>;
Empty.propTypes = { alert: PropTypes.bool, children: PropTypes.node };

/** Main funnel: Funnels' own count for the desk's days, the step that loses most marked as Funnels marks it. */
export function FunnelBody({ funnel, pins }) {
  if (funnel.state === 'failed') return <Empty alert>{DESK.cant.funnel}</Empty>;
  if (funnel.state === 'none') return <Empty>{DESK.funnel.none}</Empty>;
  if (funnel.state === 'refused') return <Empty>{funnel.refused === 'too_big' ? FUNNEL_WORDS.tooBig : FUNNEL_WORDS.tooSlow}</Empty>;
  if (funnel.state !== 'ready') return null;
  const rows = funnelView(funnel.steps);
  const first = rows[0]?.people ?? 0;
  const last = rows.at(-1)?.people ?? 0;
  return (
    <>
      <div className="fhead"><span>{DESK.funnel.step}</span><span>{DESK.funnel.visits}</span><span>{DESK.funnel.lost}</span></div>
      <ol className="fun">
        {rows.map((r) => (
          <li key={r.t} data-t={r.t} className={r.most ? 'most' : undefined}>
            <span className="fi">{r.number}</span>
            <span className="fn"><b>{r.name}</b><span className="bar"><i style={{ width: `${Math.max(r.width, 0)}%` }} /></span></span>
            <span className="fv">{fmtNum(r.people)}</span>
            <span className={`fl${pins[r.lostT] ? ' has-pin' : ''}`} data-t={r.lostT}>
              {r.lost == null ? '—' : <>{fmtNum(r.lost)} <small>{r.lostShare}</small>{r.most ? <em>{DESK.funnel.most}</em> : null}</>}
              <Pin n={pins[r.lostT]} />
            </span>
          </li>
        ))}
      </ol>
      <p className="pnote"><span className="ev">{EVIDENCE.measured}</span>{fill(DESK.funnel.note, { from: fmtDate(funnel.window?.from), to: fmtDate(funnel.window?.to), end: fmtNum(last), start: fmtNum(first) })}</p>
    </>
  );
}
FunnelBody.propTypes = { funnel: PropTypes.object.isRequired, pins: PropTypes.object.isRequired };

/** Pages on Google: the SEO Overview's own read. */
export function GoogleBody({ o, error, pins, flags }) {
  if (error) return <Empty alert>{error}</Empty>;
  if (!o) return null;
  if (!o.search) return <Empty>{OV.gscTile[o.searchConsole] ?? OV.gscTile.waiting}</Empty>;
  const g = googleView(o);
  const { clicks, prevClicks, impressions } = o.search;
  const pct = countPct(clicks, prevClicks); // BL #2569 LOW-3: the SEO room's own rule (count-compare.mjs), a % only when both periods have enough
  return (
    <>
      <p className="kline">
        <b>{fmtNum(clicks)}</b><span className="ink">{DESK.google.visits}</span>
        {pct ? <span className={pct > 0 ? 'up' : 'down'}><Tri up={pct > 0} />{Math.abs(pct)}%</span> : null}
        <span>{fill(DESK.google.before, { before: fmtNum(prevClicks), shown: fmtNum(impressions) })}</span>
      </p>
      <h3>{DESK.google.updown}</h3>
      {g.rows.length === 0 ? <Empty>{OV.noMovers}</Empty> : (
        <ul className="rows">
          {g.rows.map((r) => (
            <li key={r.t} data-t={r.t} className={flags[r.t] ? 'flag' : undefined}>
              <span className="pg">{r.path}</span>
              <span className="mv">{fmtNum(r.before)} → {fmtNum(r.now)}</span>
              <span className={`chg ${r.dir}${pins[r.chgT] ? ' has-pin' : ''}`} data-t={r.chgT}><Tri up={r.dir === 'up'} />{fmtNum(Math.abs(r.change))}<Pin n={pins[r.chgT]} /></span>
            </li>
          ))}
        </ul>
      )}
      {g.snippets.length ? (
        <>
          <h3>{DESK.google.snippet}</h3>
          <ul className="rows">
            {g.snippets.map((q) => (
              <li key={q.t} data-t={q.t}>
                <span className="pg q">“{q.query}”</span>
                <span className="mv">{fill(DESK.google.snippetRow, { position: q.position, views: fmtNum(q.views) })}</span>
                <span className="chg flat">{fill(DESK.google.clicks, { n: fmtNum(q.clicks) })}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <p className="pnote"><span className="ev">{EVIDENCE.indexedConsole}</span>{DESK.google.note}</p>
    </>
  );
}
GoogleBody.propTypes = { o: PropTypes.object, error: PropTypes.string, pins: PropTypes.object.isRequired, flags: PropTypes.object.isRequired };

/** The recorded visits that stopped where most stop: Funnels' own "Who stopped here?", newest first. */
export function VisitsBody({ visits, selected, onWatch }) {
  if (visits == null) return <div className="replay-empty"><Empty>{DESK.visits.before}</Empty></div>;
  if (visits.length === 0) return <div className="replay-empty"><Empty>{DESK.visits.none}</Empty></div>;
  const rows = visitsView(visits);
  const on = rows.find((r) => r.t === selected) ?? rows[0];
  return (
    <>
      <ul className="visits">
        {rows.map((r) => (
          <li key={r.t} data-t={r.t} className={r.t === selected ? 'on' : undefined}>
            <time>{rowTime(r.startedAt)}</time>
            <b>{r.entryPath} → {r.exitPath}</b>
            <span className="flags">{rowMarks(r).filter((m) => m.sev !== 'win').map((m) => <span key={m.label} className={`flagc${m.sev === 'broken' ? ' err' : ''}`} title={m.title ?? undefined}>{m.label}</span>)}</span>
            <small>{rowFacts(r)}</small>
          </li>
        ))}
      </ul>
      <div className="replay">
        <div className="rside">
          <p className="rt">{on.exitPath}</p>
          <p><button className="btn sm" type="button" onClick={() => onWatch(on.id)}>{SHELL.watchVisits}</button></p>
        </div>
      </div>
    </>
  );
}
VisitsBody.propTypes = { visits: PropTypes.array, selected: PropTypes.string, onWatch: PropTypes.func.isRequired };

/** Where visits came from: Traffic's own rows for the desk's days. */
export function TrafficBody({ traffic }) {
  if (traffic.state === 'failed') return <Empty alert>{DESK.cant.traffic}</Empty>;
  if (traffic.state === 'refused') return <Empty>{tooSlowLine(traffic.window?.from, traffic.window?.to)}</Empty>; // BL #2569 LOW-2: QA-012, as Traffic says it
  if (traffic.state !== 'ready') return null;
  const rows = trafficView(traffic.rows);
  const top = rows[0]?.visits ?? 0;
  return (
    <>
      <ul className="src">
        {rows.map((r) => (
          <li key={r.t} data-t={r.t}>
            <b>{r.name}</b><span>{fmtNum(r.visits)} <small>{r.share}</small></span>
            <span className="bar"><i style={{ width: `${top ? (r.visits / top) * 100 : 0}%` }} /></span>
          </li>
        ))}
      </ul>
      <p className="pnote"><span className="ev">{EVIDENCE.measured}</span>{fill(DESK.traffic.note, { from: fmtDate(traffic.window?.from), to: fmtDate(traffic.window?.to), n: fmtNum(traffic.total) })}</p>
    </>
  );
}
TrafficBody.propTypes = { traffic: PropTypes.object.isRequired };

/** Site audit (CVL-916): the live read of the site while one runs, its line when reading / stopped / waiting, else the last count. */
export function AuditBody({ ws, flow, latest, line, onDone }) {
  if (latest?.status === 'posted' && latest.taskId) return <CrawlLive ws={ws} runId={latest.taskId} onDone={onDone} compact />;
  if (line) return <Empty alert={line.state === 'stopped'}>{line.text}</Empty>;
  const crawl = (flow?.steps ?? []).find((s) => s.step === 'crawl');
  const done = crawl?.status === 'done' && Number.isFinite(crawl.counts?.pages);
  if (!done) return <Empty>{DESK.audit.none}</Empty>;
  const n = crawl.counts.pages;
  return (
    <>
      <Empty>{fill(DESK.audit.last, { n: `${fmtNum(n)} ${n === 1 ? DESK.units.page : DESK.units.pages}` })}</Empty>
      {crawl.finishedAt ? <p className="pnote"><span className="ev">{EVIDENCE.indexedScan}</span>{fmtDate(crawl.finishedAt)}</p> : null}
    </>
  );
}
AuditBody.propTypes = { ws: PropTypes.string.isRequired, flow: PropTypes.object, latest: PropTypes.object, line: PropTypes.object, onDone: PropTypes.func };
