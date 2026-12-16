import * as React from 'react';
import PropTypes from 'prop-types';
import { DESK } from '../../../../../../packages/db/src/owner-words';
import { Mark } from './DeskPanes';
import { Answer } from './DeskSide';

// Owner, 17 Nov: "each pane should have its own chat" (the owner's pick: an ask box in each pane). The box sits at the
// pane's foot: the pane's own thread, then the box. The question goes to Convertlyft with the pane it was asked in
// (useDeskAsk.js); the answer comes back here, not to What they did, which only lists that it was asked.
const SEND = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 19V5.5M6 11l6-6 6 6" /></svg>;

export default function DeskPaneAsk({ title, items, onSend, onClose = () => {} }) {
  const [typed, setTyped] = React.useState('');
  const list = React.useRef(null);
  const box = React.useRef(null);
  // Focus without scrolling the page to the box (persona review ui-11: autoFocus scrolled the desk).
  React.useEffect(() => { box.current?.focus({ preventScroll: true }); }, []);
  React.useEffect(() => { const el = list.current; if (el) el.scrollTop = el.scrollHeight; }, [items.length]);
  const label = DESK.pane.ask.replace('{title}', title);
  const submit = (e) => { e.preventDefault(); const t = typed.trim(); if (!t) return; setTyped(''); onSend(t); };
  return (
    <div className="pask">
      {items.length ? (
        <ol className="pthread" ref={list} aria-label={label} aria-live="polite">
          {items.map((x) => (x.kind === 'q'
            ? <li key={x.key} className="it q">{x.text}</li>
            : x.kind === 'note'
              ? <li key={x.key} className="it note">{x.text}</li>
              : <li key={x.key} className="it a"><Mark /><div><Answer text={x.text} />{x.label ? <small className="ev">{x.label}</small> : null}</div></li>))}
        </ol>
      ) : null}
      <form className="box" onSubmit={submit}>
        <textarea
          ref={box} rows={1} value={typed} placeholder={label} aria-label={label}
          onChange={(e) => setTyped(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) submit(e); if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}
        />
        <button className="send" type="submit" aria-label={DESK.ask.send} disabled={!typed.trim()}>{SEND}</button>
      </form>
    </div>
  );
}
DeskPaneAsk.propTypes = { title: PropTypes.string.isRequired, items: PropTypes.array.isRequired, onSend: PropTypes.func.isRequired, onClose: PropTypes.func };
