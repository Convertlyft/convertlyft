import * as React from 'react';
import PropTypes from 'prop-types';
import { createPortal } from 'react-dom';
import Box from '@mui/material/Box';
import { clearToasts, useToasts } from '../internals/undoToasts';
import List from './UndoToastList';

/**
 * L8: the toasts optimistic edits raise, mounted once from SideMenu, which fetches this file (and the
 * list) right after the first paint, outside the dashboard's entry chunk. It keeps the two live regions
 * on the page at all times (a region added together with its first message is often not read out):
 * done toasts are polite, refusals assertive. Rendered into the body: SideMenu is hidden on phones,
 * and a fixed box inside a hidden parent would never show.
 *
 * CVL-482: the room the stack takes at the foot of the screen (its height plus its gap to the edge, 0 with no
 * toast) is published as --undo-toasts-h on the page, so a full-screen sheet (the brief on a phone) can end above
 * it and no toast covers the sheet's buttons.
 */
const TOASTS_H = '--undo-toasts-h';

export default function UndoToasts({ ws }) {
  const toasts = useToasts();
  // No toast outlives its workspace: an Undo from the last one would write there.
  React.useEffect(() => () => clearToasts(), [ws]);
  const box = React.useRef(null);
  React.useLayoutEffect(() => {
    const el = box.current;
    if (!el) return undefined;
    const root = document.documentElement.style;
    const measure = () => {
      const h = toasts.length ? el.offsetHeight + (parseFloat(getComputedStyle(el).bottom) || 0) * 2 : 0;
      root.setProperty(TOASTS_H, `${Math.round(h)}px`);
    };
    measure();
    // A toast's text wraps differently when the screen turns.
    window.addEventListener('resize', measure);
    return () => { window.removeEventListener('resize', measure); root.setProperty(TOASTS_H, '0px'); };
  }, [toasts]);
  if (typeof document === 'undefined') return null;
  const region = (tone) => <List toasts={toasts.filter((t) => (t.tone === 'refused') === (tone === 'refused'))} />;
  return createPortal(
    <Box
      ref={box}
      data-undo-toasts=""
      sx={{
        position: 'fixed', right: { xs: 8, sm: 24 }, left: { xs: 8, sm: 'auto' }, bottom: { xs: 8, sm: 24 }, width: { sm: 400 },
        zIndex: (t) => t.zIndex.snackbar, display: 'flex', flexDirection: 'column', gap: 1, pointerEvents: 'none', '& > *': { pointerEvents: 'auto' },
      }}
    >
      <Box aria-live="polite" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>{region('done')}</Box>
      <Box aria-live="assertive" sx={{ display: 'flex', flexDirection: 'column', gap: 1 }}>{region('refused')}</Box>
    </Box>,
    document.body,
  );
}

UndoToasts.propTypes = { ws: PropTypes.string };
