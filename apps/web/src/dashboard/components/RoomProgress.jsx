import * as React from 'react';
import PropTypes from 'prop-types';
import LinearProgress from '@mui/material/LinearProgress';

// C4 (master plan 7.4): THE ROOM IS ON ITS WAY. While the next room's chunk
// loads, the previous room stays on screen (a transition) and, only once the
// wait passes 150 ms, a 2 px bar runs along the very top of the window. A
// fast switch shows nothing at all, so there is no flash.
const SHOW_AFTER_MS = 150;
const HEIGHT = 2;

export default function RoomProgress({ pending }) {
  const [shown, setShown] = React.useState(false);
  React.useEffect(() => {
    if (!pending) {
      setShown(false);
      return undefined;
    }
    const t = setTimeout(() => setShown(true), SHOW_AFTER_MS);
    return () => clearTimeout(t);
  }, [pending]);
  if (!pending || !shown) return null;
  return (
    <LinearProgress
      data-room-progress=""
      data-height={String(HEIGHT)}
      aria-label="Opening the page"
      sx={{ position: 'fixed', top: 0, left: 0, right: 0, height: HEIGHT, zIndex: (t) => t.zIndex.appBar + 1 }}
    />
  );
}

RoomProgress.propTypes = { pending: PropTypes.bool };
