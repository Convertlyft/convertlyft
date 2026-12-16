import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import MoreHorizRoundedIcon from '@mui/icons-material/MoreHorizRounded';
import { C, LOOK_C } from '../../shared-theme/lookC';
import { SHELL } from '../../../../../packages/db/src/owner-words';

/**
 * The phone's bottom bar: the 4 most-used places plus More (which opens the full sidebar).
 * Below the md breakpoint only; a computer has the sidebar. `inline` draws it in the page
 * flow, for the sample page, instead of fixed to the bottom of the screen.
 */
export default function PhoneBar({ items, active, onNavigate, onMore, inline = false }) {
  const cell = (key, label, icon, current, onClick, badge) => (
    <ButtonBase
      key={key}
      onClick={onClick}
      aria-current={current ? 'page' : undefined}
      sx={{
        flex: 1, minHeight: LOOK_C.tap, flexDirection: 'column', gap: 0.25, py: 0.75, position: 'relative',
        whiteSpace: 'nowrap', fontSize: LOOK_C.type.small, fontWeight: current ? 650 : 500, color: current ? 'primary.main' : 'text.secondary',
        borderRadius: LOOK_C.radius.control, '&.Mui-focusVisible': { outline: `${LOOK_C.focus} solid`, outlineColor: 'primary.main' },
      }}
    >
      <Box sx={{ position: 'relative', display: 'inline-flex' }}>
        {icon}
        {badge > 0 && (
          <Box component="span" sx={{ position: 'absolute', top: '-0.4em', right: '-0.9em', minWidth: '1.5em', px: 0.5, borderRadius: LOOK_C.radius.pill, bgcolor: C.fixTag, color: C.tagInk, fontSize: LOOK_C.type.badge, fontWeight: 700, lineHeight: 1.5, textAlign: 'center' }}>
            {badge}
          </Box>
        )}
      </Box>
      {label}
    </ButtonBase>
  );
  return (
    <Box
      component="nav"
      aria-label="Places"
      data-block="phone-bar"
      sx={{
        display: inline ? 'flex' : { xs: 'flex', md: 'none' },
        ...(inline ? {} : { position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 'appBar', pb: 'env(safe-area-inset-bottom)' }),
        minHeight: LOOK_C.phoneBar, px: 0.5, bgcolor: 'background.paper',
        borderTop: `${LOOK_C.line} solid`, borderColor: 'divider',
      }}
    >
      {items.map((it) => cell(it.page, it.label, it.icon, it.page === active, () => onNavigate(it.page), it.badge))}
      {cell('more', SHELL.more, <MoreHorizRoundedIcon />, false, onMore)}
    </Box>
  );
}

PhoneBar.propTypes = {
  items: PropTypes.arrayOf(PropTypes.shape({ page: PropTypes.string.isRequired, label: PropTypes.string.isRequired, icon: PropTypes.node, badge: PropTypes.number })).isRequired,
  active: PropTypes.string,
  onNavigate: PropTypes.func.isRequired,
  onMore: PropTypes.func.isRequired,
  inline: PropTypes.bool,
};
