import * as React from 'react';
import PropTypes from 'prop-types';
import Menu from '@mui/material/Menu';
import MenuItem from '@mui/material/MenuItem';
import { DESK } from '../../../../../../packages/db/src/owner-words';

// CVL-942 — "AI at work", the worksheet tabs (owner, 16 Nov: tabs of desks, like sheets in a spreadsheet). A tab
// opens on a press or the arrow keys (Home and End too); F2 or a double press renames it, as a spreadsheet does;
// Close takes it off with Undo beside it. A tab the AI works in, out of view, carries the working dot.
// Owner, 17 Nov: Rename in sight. The open tab's ▾ opens its menu (Rename, Close worksheet), as Google Sheets' does;
// a right press on any tab, or Shift+F10 on it, opens it with the same menu.
const PLUS = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5.5v13M5.5 12h13" /></svg>;
const CARET = <svg className="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="m7.5 10 4.5 4.5 4.5-4.5" /></svg>;

export default function DeskSheets({ sheets, working = [], onSelect, onAdd, onRename, onClose }) {
  const [editing, setEditing] = React.useState(null);
  const cancelled = React.useRef(false);
  const list = React.useRef(null);
  // The menu keeps its tab while it slides shut; a Rename picked in it starts once it has (the menu hands focus back
  // to where it was opened as it closes, which would end a rename begun any sooner).
  const [menu, setMenu] = React.useState({ id: null, el: null, open: false });
  const renameNext = React.useRef(null);
  const openMenu = (id, el) => setMenu({ id, el, open: true });
  const shut = () => setMenu((m) => ({ ...m, open: false }));
  // A tab that was there when the room opened does not arrive again; one added since slides in.
  const first = React.useRef(new Set(sheets.sheets.map((x) => x.id)));
  // An Escape cancels that one rename; the next starts clean (React fires no blur when the field unmounts).
  const edit = (id) => { cancelled.current = false; setEditing(id); };
  // a11y-1: after a rename (kept or given up) or a close, focus goes to a tab, never to the page.
  const refocus = React.useRef(null);
  React.useEffect(() => { if (!refocus.current) return; const id = refocus.current === 'active' ? sheets.active : refocus.current; refocus.current = null; tabOf(id)?.focus(); });
  const tabOf = (id) => list.current?.querySelector(`[data-sheet="${CSS.escape(id)}"]`) ?? null;
  React.useEffect(() => { const t = tabOf(sheets.active); (t?.closest('.tab') ?? t)?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); }, [sheets.active]);
  // More tabs than room: the row scrolls, and its edges fade, so a tab cut at the edge reads as "more this way".
  const [over, setOver] = React.useState(false);
  React.useEffect(() => {
    const el = list.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const check = () => setOver(el.scrollWidth > el.clientWidth + 1);
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sheets.sheets.length]);

  const onKey = (id) => (e) => {
    if (e.key === 'F2') { e.preventDefault(); edit(id); return; }
    if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); onSelect(id); openMenu(id, e.currentTarget); return; }
    const ids = sheets.sheets.map((x) => x.id);
    const at = ids.indexOf(id);
    const to = ids[{ ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: ids.length - 1 }[e.key]];
    if (!to) return;
    e.preventDefault();
    tabOf(to)?.focus();
    onSelect(to);
  };
  const done = (id, value) => {
    refocus.current = id;
    setEditing(null);
    if (!cancelled.current) onRename(id, value);
    cancelled.current = false;
  };

  return (
    <div className="sheets">
      <div className={`tabs${over ? ' over' : ''}`} role="tablist" aria-label={DESK.sheet.list} ref={list}>
        {sheets.sheets.map((x) => {
          const on = x.id === sheets.active;
          return (
            <div key={x.id} role="presentation" className={`tab${on ? ' on' : ''}${first.current.has(x.id) ? '' : ' new'}`}>
              {editing === x.id ? (
                <input
                  className="tab-name" aria-label={DESK.sheet.rename} defaultValue={x.name} maxLength={40} autoFocus // eslint-disable-line jsx-a11y/no-autofocus
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') { e.preventDefault(); done(x.id, e.currentTarget.value); }
                    if (e.key === 'Escape') { e.preventDefault(); cancelled.current = true; refocus.current = x.id; setEditing(null); }
                  }}
                  onBlur={(e) => { if (!cancelled.current) done(x.id, e.currentTarget.value); else cancelled.current = false; }}
                />
              ) : (
                <button
                  type="button" role="tab" id={`sheet-${x.id}`} data-sheet={x.id} aria-selected={on} aria-controls="desk-sheet" tabIndex={on ? 0 : -1}
                  onClick={() => onSelect(x.id)} onDoubleClick={() => edit(x.id)} onKeyDown={onKey(x.id)}
                  onContextMenu={(e) => { e.preventDefault(); onSelect(x.id); openMenu(x.id, e.currentTarget); }}
                >
                  {working.includes(x.id) && !on ? <span className="dot live" aria-hidden="true" /> : null}{x.name}
                </button>
              )}
              {on && editing !== x.id ? (
                <button
                  type="button" className="tab-more" aria-label={`${DESK.sheet.options}: ${x.name}`} aria-haspopup="menu"
                  aria-expanded={menu.open && menu.id === x.id} onClick={(e) => openMenu(x.id, e.currentTarget)}
                >{CARET}</button>
              ) : null}
            </div>
          );
        })}
      </div>
      <Menu
        // a11y2-2: the menu does not put focus back itself (its ▾ goes with a closed worksheet, and focus fell to the
        // page); once it has gone, focus is on the field being renamed, on a tab, or back on its ▾.
        anchorEl={menu.el} open={menu.open && Boolean(menu.el)} onClose={shut} disableRestoreFocus
        slotProps={{ transition: { onExited: () => {
          const id = renameNext.current;
          renameNext.current = null;
          if (id) { edit(id); return; }
          if (!list.current?.parentElement?.contains(document.activeElement)) (menu.el?.isConnected ? menu.el : tabOf(sheets.active))?.focus();
        } } }}
      >
        <MenuItem onClick={() => { renameNext.current = menu.id; shut(); }}>{DESK.sheet.rename}</MenuItem>
        {sheets.sheets.length > 1 ? <MenuItem onClick={() => { refocus.current = 'active'; shut(); onClose(menu.id); }}>{DESK.sheet.close}</MenuItem> : null}
      </Menu>
      <button type="button" className="btn tab-add" aria-label={DESK.sheet.add} title={DESK.sheet.add} onClick={onAdd}>{PLUS}</button>
    </div>
  );
}

DeskSheets.propTypes = {
  sheets: PropTypes.shape({ active: PropTypes.string, sheets: PropTypes.array }).isRequired,
  working: PropTypes.arrayOf(PropTypes.string),
  onSelect: PropTypes.func.isRequired,
  onAdd: PropTypes.func.isRequired,
  onRename: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
