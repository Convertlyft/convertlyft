import * as React from 'react';
import PropTypes from 'prop-types';
import { roomAction, roomEdit, sayRefusal } from '../../seo/room/api';
import { useUndoToast } from '../../seo/room/kit';
import { fmtDate, fmtVol, pathOf } from '../../seo/room/format';
import { marketLabel, parseMarketKey } from '../../seo/room/markets';
import { briefCopy, FILL_SLOT_RE, writeBrief } from '../../seo/room/briefCopy';
import { BriefDidntFinish, BriefHowWritten, BriefWaiting, itemLabel } from '../../seo/room/screens/BriefDrawer';
import { DraftEditor } from '../../seo/room/screens/Drafts';
import { makeBrief } from '../../seo/room/screens/makeBrief';
import { LiveState } from '../../internals/useLiveJson';
import { briefReasons, googleChecks, wordsReason } from '../../internals/deskBrief';
import { DESK, RESULTS, SEO_BRIEFS as BW } from '../../../../../../packages/db/src/owner-words';
import { factsLine, useBrief } from './DeskBriefCard';

const B = DESK.brief;
const fill = (s, vars) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ''));
const NAV = ['why', 'google', 'outline', 'questions', 'searches', 'fill', 'how'];
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; } };

/** A meta line of the brief, its length and best-practice checks under it (amber when off, green when it fits). */
function Line({ label, check, search = null }) {
  return (
    <div className="f">
      <span className="lbl">{label}</span>
      <p className="box">{check.text}</p>
      <p className="hint">
        <span>{fill(B.chars, { n: check.n })}</span>
        {check.fits ? <span className="ok">✓ {fill(B.fits, label === BW.metaTitle ? { min: 30, max: 60 } : { min: 120, max: 160 })}</span> : <span className="warn">{check.off}</span>}
        {search == null ? null : <span className={search ? 'ok' : 'warn'}>{search ? `✓ ${B.hasSearch}` : B.noSearch}</span>}
      </p>
    </div>
  );
}
Line.propTypes = { label: PropTypes.string.isRequired, check: PropTypes.object.isRequired, search: PropTypes.bool };

/** The written brief, laid out as a brief: why, how it shows on Google, the outline, the questions, the searches to
 *  work in, what only the owner can fill in, and how it was written. */
function Written({ ws, b, market, refresh, bodyRef }) {
  const s = b.suggestions ?? {};
  const g = googleChecks(b);
  const reasons = briefReasons(b);
  const words = wordsReason(b);
  const slots = [...new Set(JSON.stringify([s.body ?? [], s.faq ?? []]).match(FILL_SLOT_RE) ?? [])];
  const gaps = new Set((s.body ?? []).filter((x) => String(x.text ?? '').match(FILL_SLOT_RE)).map((x) => x.heading));
  const questions = (s.questions ?? []).length ? s.questions : (s.faq ?? []).map((f) => f.q);
  const decisions = b.decisions ?? {};
  const decided = (k, to) => ({ brief: (d) => ({ ...d, decisions: { ...(d.decisions ?? {}), [k]: to } }) });
  const decide = (k, to) => roomEdit(ws, {
    action: 'brief-keyword', body: { briefId: b.briefId, keywords: [k], decision: to }, patch: decided(k, to),
    message: to === 'add' ? BW.searchAdded : BW.searchSkipped, what: `${to} “${k}”`,
    back: { action: 'brief-keyword', body: { briefId: b.briefId, keywords: [k], decision: 'none' }, patch: decided(k, undefined), what: 'undo that' },
  });
  const none = <p className="note">{B.nothing}</p>;
  return (
    <div className="bb" ref={bodyRef}>
      <section className="sec" data-sec="why">
        <h3>{B.why}</h3>
        {reasons.length ? <ul className="why">{reasons.map((r) => <li key={r.text}><span>{r.text}</span><span className="chip src">{r.from}</span></li>)}</ul> : none}
      </section>
      <section className="sec" data-sec="google">
        <h3>{B.google}</h3>
        {g.title || g.meta ? (
          <div className="serp" aria-hidden="true">
            {b.page ? <div className="u">{hostOf(b.page)}<small> › {pathOf(b.page).replace(/^\//, '').split('/').filter(Boolean).join(' › ')}</small></div> : null}
            <div className="t">{g.title?.text}</div>
            <div className="d">{g.meta?.text}</div>
          </div>
        ) : null}
        {g.title ? <Line label={BW.metaTitle} check={g.title} search={g.title.hasSearch} /> : null}
        {g.meta ? <Line label={BW.metaDescription} check={g.meta} /> : null}
        {g.h1 ? <div className="f"><span className="lbl">{B.mainHeading}</span><p className="box">{g.h1}</p></div> : null}
        <p className="note">{B.practice}</p>
      </section>
      <section className="sec" data-sec="outline">
        <h3>{B.outline}</h3>
        {(s.outline ?? []).length ? (
          <ol className="ol">
            {s.outline.map((h, i) => <li key={`${i}:${h}`} className={i === 0 ? 'h1' : undefined}><span className="n">{i === 0 ? 'H1' : 'H2'}</span><span>{h}</span>{gaps.has(h) ? <span className="chip warn">{B.nav.fill}</span> : null}</li>)}
          </ol>
        ) : none}
        {words ? <p className="note">{words.text} <span className="chip src">{words.from}</span></p> : null}
      </section>
      <section className="sec" data-sec="questions">
        <h3>{B.questions}</h3>
        {questions.length ? <ol className="qs">{questions.map((q) => <li key={q}>{q}</li>)}</ol> : none}
      </section>
      <section className="sec" data-sec="searches">
        <h3>{B.searches}</h3>
        {(b.groups?.supporting ?? []).length ? (
          <ul className="kw">
            {b.groups.supporting.map((k) => (
              <li key={k.keyword}>
                <span>{k.keyword}</span><span className="v">{fmtVol(k.volume)}</span>
                {decisions[k.keyword] ? <span className="chip ok">{decisions[k.keyword] === 'add' ? B.added : B.skipped}</span> : (
                  <span className="kwa"><button type="button" className="lnk" onClick={() => void decide(k.keyword, 'add')}>{B.add}</button><button type="button" className="lnk" onClick={() => void decide(k.keyword, 'skip')}>{B.skip}</button></span>
                )}
              </li>
            ))}
          </ul>
        ) : none}
      </section>
      <section className="sec" data-sec="fill">
        <h3>{B.fill}</h3>
        {slots.length ? <ul className="fills">{slots.map((x) => <li key={x}>{x}</li>)}</ul> : <p className="note">{BW.nothingToFill}</p>}
      </section>
      <section className="sec pb room" data-sec="how">
        <BriefHowWritten ws={ws} b={b} onRemake={async () => { const r = await roomAction('make-brief', ws, { keyword: b.keyword, market, force: true }); if (!r.ok) return sayRefusal(`make the brief for “${b.keyword}” again`, r); refresh(); return true; }} />
      </section>
    </div>
  );
}
Written.propTypes = { ws: PropTypes.string.isRequired, b: PropTypes.object.isRequired, market: PropTypes.string, refresh: PropTypes.func.isRequired, bodyRef: PropTypes.object.isRequired };

/**
 * CVL-942 (owner, 18 Nov; the owner's pick "beside your work"): a content brief beside the worksheet, between it and
 * Convertlyft's panel (a full-screen sheet on a phone). × gives the room back, ⤢ opens it on the SEO page. Edit sends the
 * brief to Drafts once (the SEO room's apply-brief) and opens that draft here, under Brief and Draft, in the SEO room's
 * own editor (Save with Undo, then the claim check on the owner's words).
 */
export default function DeskBrief({ ws, brief, onClose, onFull }) {
  const { data: b, error, p, refresh } = useBrief(ws, brief);
  const [tab, setTab] = React.useState('brief');
  const [draftId, setDraftId] = React.useState(null);
  const [, toast] = useUndoToast();
  const head = React.useRef(null);
  const body = React.useRef(null);
  React.useEffect(() => { head.current?.focus(); }, []);
  React.useEffect(() => { if (b?.briefId && b.status === 'ready') roomAction('open-brief', ws, { briefId: b.briefId }); }, [ws, b?.briefId, b?.status]);
  const market = brief.market ?? (b?.market != null ? String(b.market) : null);
  const where = marketLabel(parseMarketKey(market));
  const draft = draftId ?? b?.after?.draftId ?? null;
  const edit = async () => {
    if (draft) { setDraftId(draft); setTab('draft'); return; }
    const r = await roomAction('apply-brief', ws, { briefId: b.briefId, target: 'draft', title: b.suggestions?.title });
    if (!r.ok) { sayRefusal('send the brief to Drafts', r); return; }
    if (r.body?.draftId) { setDraftId(r.body.draftId); setTab('draft'); }
    refresh();
  };
  const copy = () => writeBrief(briefCopy(b, BW, (RESULTS[b.why?.siteType] ?? RESULTS.unknown).many, itemLabel)).then(() => toast(BW.copied), () => toast(BW.copyFailed));
  const go = (id) => body.current?.querySelector(`[data-sec="${id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  const ready = p.state === 'ready';
  return (
    <aside className="bpane" data-brief-pane={brief.keyword} aria-label={BW.briefHeading} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}>
      <header className="bh">
        <span className="kick">{BW.briefHeading}</span>
        <h2 ref={head} tabIndex={-1}>“{b?.keyword || brief.keyword}”</h2>
        <p className="meta">{[(b?.page ?? brief.page) ? fill(B.forPage, { path: pathOf(b?.page ?? brief.page) }) : B.forNew, where || null, b?.generatedAt ? fill(B.made, { date: fmtDate(b.generatedAt) }) : null].filter(Boolean).join(' · ')}</p>
        {ready ? (
          <div className="acts">
            <span className="chip warn">{[BW.stageToReview, factsLine(p.facts)].filter(Boolean).join(' · ')}</span>
            <span className="bbtn">
              <button type="button" className="btn sm pri" onClick={() => void edit()}>{B.edit}</button>
              <button type="button" className="btn sm" onClick={() => void copy()}>{BW.copyBrief}</button>
            </span>
          </div>
        ) : null}
        <div className="bx">
          <button type="button" aria-label={B.full} title={B.full} onClick={onFull}>⤢</button>
          <button type="button" aria-label={B.close} title={B.close} onClick={onClose}>×</button>
        </div>
      </header>
      {ready && draft ? (
        <div className="btabs" role="tablist" aria-label={BW.briefHeading}>
          {[['brief', BW.briefTab], ['draft', BW.draftTab]].map(([v, l]) => (
            <button key={v} type="button" role="tab" aria-selected={tab === v} onClick={() => (v === 'draft' ? void edit() : setTab('brief'))}>{l}</button>
          ))}
        </div>
      ) : null}
      {ready && tab === 'brief' ? (
        <nav className="toc" aria-label={B.parts}>{NAV.map((id) => <button key={id} type="button" onClick={() => go(id)}>{B.nav[id]}</button>)}</nav>
      ) : null}
      {ready && tab === 'draft' && draft ? (
        <div className="bb pb room"><DraftEditor ws={ws} id={draft} back={() => setTab('brief')} backLabel={BW.briefTab} toast={toast} refresh={refresh} /></div>
      ) : ready ? <Written ws={ws} b={b} market={market} refresh={refresh} bodyRef={body} />
        : (
          <div className="bb pb room">
            {error ? <LiveState error loading={false} what={DESK.needs} onRetry={refresh} />
              : p.state === 'working' ? <BriefWaiting stage={['google', 'pages', 'writing'][p.n - 1]} pages={(b.topUrls ?? []).length} usualMinutes={b.usualMinutes ?? null} readTime={b.readTime ?? null} onRefresh={refresh} />
                : p.state === 'failed' ? <BriefDidntFinish ws={ws} reason={b.reason} onRetry={async () => { const r = await makeBrief(ws, { keyword: b.keyword || brief.keyword, market, page: brief.page }); refresh(); return Boolean(r); }} />
                  : p.state === 'loading' ? null
                    : <p className="note">{{ thin: BW.thin, notWritten: B.notWritten, none: B.none }[p.state]}</p>}
          </div>
        )}
    </aside>
  );
}
DeskBrief.propTypes = { ws: PropTypes.string.isRequired, brief: PropTypes.object.isRequired, onClose: PropTypes.func.isRequired, onFull: PropTypes.func.isRequired };
