import * as React from 'react';
import PropTypes from 'prop-types';
import { WHAT_COUNTS_EVENT } from '../../internals/whatCountsOpen';

// Mounted once (RoomSwitch.jsx, beside the room), on every room and on phones. Draws nothing until internals/whatCountsOpen.js
// openWhatCounts() is called; the panel is fetched the first time, so the dashboard's entry chunk carries only this.
const WhatCountsPanel = React.lazy(() => import('./WhatCountsPanel'));

export default function WhatCountsHost({ ws }) {
  const [open, setOpen] = React.useState(false);
  const [asked, setAsked] = React.useState(false);
  React.useEffect(() => {
    const show = () => {
      setAsked(true);
      setOpen(true);
    };
    window.addEventListener(WHAT_COUNTS_EVENT, show);
    return () => window.removeEventListener(WHAT_COUNTS_EVENT, show);
  }, []);
  React.useEffect(() => setOpen(false), [ws]);
  if (!asked || !ws) return null;
  return (
    <React.Suspense fallback={null}>
      <WhatCountsPanel ws={ws} open={open} onClose={() => setOpen(false)} />
    </React.Suspense>
  );
}

WhatCountsHost.propTypes = { ws: PropTypes.string };
