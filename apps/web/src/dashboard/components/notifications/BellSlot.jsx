import { memo } from 'react';
import PropTypes from 'prop-types';
import useMediaQuery from '@mui/material/useMediaQuery';
import NotificationBell from './NotificationBell';

/**
 * #7 — ONE bell, so ONE minute-poll. The desktop header and the phone bar are both in the page (CSS
 * hides the one not in use), so each holds a slot and only the slot for the current width mounts the
 * bell: the header from `md` up, the phone bar below it — the same breakpoint their own `display`
 * rules switch on.
 */
function BellSlot({ placement, ws = null }) {
  const desktop = useMediaQuery((t) => t.breakpoints.up('md'));
  const mine = placement === 'header' ? desktop : !desktop;
  return mine ? <NotificationBell ws={ws} /> : null;
}

BellSlot.propTypes = { placement: PropTypes.oneOf(['header', 'navbar']).isRequired, ws: PropTypes.string };

// L10: a room switch leaves this alone — its props are stable (memoised data, useCallback handlers).
export default memo(BellSlot);
