import * as React from 'react';
import PropTypes from 'prop-types';
import { DESK, ROOMS } from '../../../../../../packages/db/src/owner-words';
import { PANES } from '../../internals/desk';
import { ROOM_PANES } from '../../internals/deskRooms';

// CVL-916, CVL-942 — "Add a pane": the desk's own panes, then (after a hairline) the pages of the menu, each by its
// menu word (owner, 16 Nov: "Rooms become panes"). A box ticked puts its pane on this worksheet, last.
const PLUS = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13" /></svg>;

export default function DeskPaneMenu({ view, subOf, onToggle }) {
  // Persona round 2 (ux-7, pu-10, ss-3, sam-20, a11y-2): it stayed open over the panes; it now closes on Escape (focus
  // back to its button), on a press outside it, and when focus leaves it.
  const ref = React.useRef(null);
  React.useEffect(() => {
    const away = (e) => { const d = ref.current; if (d?.open && !d.contains(e.target)) d.open = false; };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);
  const onKeyDown = (e) => { if (e.key !== 'Escape' || !ref.current?.open) return; e.preventDefault(); ref.current.open = false; ref.current.querySelector('summary')?.focus(); };
  const onBlur = (e) => { if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; };
  const row = (id, title, small) => (
    <label key={id}>
      {/* the box is read now, not inside the change: a change waits a frame for its view transition */}
      <input type="checkbox" checked={view.order.includes(id) && !view.off.includes(id)} onChange={(e) => onToggle(id, e.target.checked)} />
      {title}{small ? <small>{small}</small> : null}
    </label>
  );
  return (
    <details className="pmenu" ref={ref} onKeyDown={onKeyDown} onBlur={onBlur}>
      <summary className="btn">{PLUS}{DESK.pane.add}</summary>
      <div className="pop">
        {PANES.map((p) => row(p, DESK.panes[p], subOf[p].split(' · ')[0]))}
        <hr />
        {ROOM_PANES.map((r) => row(r.id, r.title, r.page === 'seo' ? ROOMS.seo.menu : null))}
      </div>
    </details>
  );
}

DeskPaneMenu.propTypes = {
  view: PropTypes.shape({ order: PropTypes.array, off: PropTypes.array }).isRequired,
  subOf: PropTypes.object.isRequired,
  onToggle: PropTypes.func.isRequired,
};
