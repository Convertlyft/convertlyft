import * as React from 'react';
import PropTypes from 'prop-types';
import { DESK } from '../../../../../../packages/db/src/owner-words';
import { pointerSpot, targetIn } from './deskMotion';

/** Convertlyft's pointer: it rests on the row the job is reading, kept on it when the desk moves or resizes. */
export default function Pointer({ rootRef, cursor }) {
  const layer = React.useRef(null);
  const arrow = React.useRef(null);
  // Owner, 17 Nov ("stuff jumping around"): the pointer never scrolls the worksheet; on a pane out of view it waits.
  React.useLayoutEffect(() => {
    const place = () => {
      const el = arrow.current;
      if (!el) return;
      const spot = cursor ? pointerSpot(layer.current, targetIn(rootRef.current, cursor.target), cursor.ax, cursor.ay) : null;
      if (!spot) { el.classList.remove('on'); return; }
      el.style.transform = `translate(${spot.x}px,${spot.y}px)`;
      el.classList.toggle('flip', spot.flip);
      el.classList.add('on');
    };
    place();
    if (typeof ResizeObserver === 'undefined' || !layer.current) return undefined;
    const ro = new ResizeObserver(place);
    ro.observe(layer.current);
    return () => ro.disconnect();
  }, [cursor, rootRef]);
  return (
    <div className="cursors" ref={layer} aria-hidden="true">
      <div className="acur cv" ref={arrow}>
        <svg viewBox="0 0 20 20"><path d="M3 2.5 16.5 9l-5.7 1.8L9 16.5z" /></svg>
        <span className="ctag"><b>{DESK.who}</b><i>{cursor?.label ?? ''}</i></span>
      </div>
    </div>
  );
}
Pointer.propTypes = { rootRef: PropTypes.object.isRequired, cursor: PropTypes.object };
