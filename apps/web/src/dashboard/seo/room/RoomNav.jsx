import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import List from '@mui/material/List';
import ListItem from '@mui/material/ListItem';
import ListItemButton from '@mui/material/ListItemButton';
import ListItemText from '@mui/material/ListItemText';
import { WIZARD_VIEW, navItemOf, roomRoute, roomViewOf } from './nav';
import { useRoomStore } from './store';

/**
 * SEO room rebuild (PRD §1) — the SEO section of the app's left rail. CVL-482 3.1 (owner Q7; #1257's app-11/12): the
 * room's screens are tabs across its top (Overview, Content briefs, Rankings, Site audit, nav.js PLACES), so the rail
 * keeps only the pinned "Set up SEO n/5" until the wizard is done. Phones get the same inside the app's menu drawer.
 */
export default function RoomNav({ params, onNavigate }) {
  const room = useRoomStore();
  // The SEO section sits below the app's other groups: bring the whole of it into
  // view when the room opens, so every entry is visible at 1440×900 without scrolling.
  const listRef = React.useRef(null);
  React.useEffect(() => {
    listRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, []);
  const view = navItemOf(roomViewOf(params, { wizardDone: room.wizard.done }).view);
  const go = (next) => onNavigate('seo', roomRoute(params, next));
  const row = (key, label, badge = 0) => (
    <ListItem key={key} disablePadding sx={{ display: 'block' }}>
      <ListItemButton selected={view === key} aria-current={view === key ? 'page' : undefined} onClick={() => go(key)} sx={{ py: 0, minHeight: 26 }}>
        <ListItemText primary={label} slotProps={{ primary: { variant: 'body2' } }} />
        {badge > 0 ? <Box component="span" aria-label={`${badge} new`} sx={{ fontSize: 12, px: 0.75, borderRadius: 1, bgcolor: 'action.selected' }}>{badge}</Box> : null}
      </ListItemButton>
    </ListItem>
  );
  return (
    <List ref={listRef} dense disablePadding aria-label="SEO screens">
      {!room.wizard.done ? row(WIZARD_VIEW, `Set up SEO ${Math.min(room.wizard.step, 5)}/5`) : null}
    </List>
  );
}

RoomNav.propTypes = { params: PropTypes.object, onNavigate: PropTypes.func.isRequired };
