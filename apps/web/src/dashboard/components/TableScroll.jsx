import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';

// THE ONE CONTAINER FOR A TABLE THAT CAN BE WIDER THAN WHERE IT SITS (app audit
// 2026-09-30, modules 3-4). Cards are `overflow: hidden`, so a table wider than
// its card was simply cut off: at 390 px the number columns — Analytics' Rate,
// Friction's Count, Paths' Moves — were gone with no way to reach them. Where
// there was no card (Sessions, Replays) the table pushed the whole content area
// sideways instead. Here the table scrolls sideways INSIDE this box, and the
// page never does.
//
// A shadow on an edge says there is more that way: it shows only while there is
// something hidden on that side, so a table that fits looks exactly as before.
// The shadow sits OVER the table rather than behind it, so it reads the same on
// a card, on the page background and over the header row's own fill.
//
// Keyboard: the box is a named region (`label`), and it joins the tab order only
// while it actually scrolls — a stop that can do nothing is just in the way.
// Arrow keys scroll a focused scroll box natively.

const EDGE = 24;

function useOverflowEdges(ref) {
  const [edges, setEdges] = React.useState({ start: false, end: false });
  const measure = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    const next = { start: el.scrollLeft > 1, end: el.scrollLeft < max - 1 };
    setEdges((e) => (e.start === next.start && e.end === next.end ? e : next));
  }, [ref]);
  // CVL-733: also after every commit, before paint. Measured only after paint (the effect below, then the
  // ResizeObserver), a table could paint wider than its box while the box was not yet focusable; axe on a slow runner
  // caught that frame (scrollable-region-focusable, rooms.spec › replays [phone-390]). Mounting and rows landing are
  // commits; the observer still covers a window that narrows.
  React.useLayoutEffect(measure);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const update = measure;
    update();
    el.addEventListener('scroll', update, { passive: true });
    // The box narrows with the window, and the table widens when its rows land.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    return () => {
      el.removeEventListener('scroll', update);
      ro?.disconnect();
    };
  }, [ref, measure]);
  return edges;
}

const shadow = (side, on) => (theme) => ({
  position: 'absolute',
  top: 0,
  bottom: 0,
  [side]: 0,
  width: EDGE,
  pointerEvents: 'none',
  opacity: on ? 1 : 0,
  transition: 'opacity 150ms',
  '@media (prefers-reduced-motion: reduce)': { transition: 'none' },
  background: `linear-gradient(to ${side === 'left' ? 'right' : 'left'}, rgba(0, 0, 0, 0.14), rgba(0, 0, 0, 0))`,
  // Dark paper is already near black, so here the shadow mostly fades the light
  // text at the edge, and it needs far more weight to show at all.
  ...theme.applyStyles('dark', {
    background: `linear-gradient(to ${side === 'left' ? 'right' : 'left'}, rgba(0, 0, 0, 0.85), rgba(0, 0, 0, 0))`,
  }),
});

export default function TableScroll({ label, children }) {
  const ref = React.useRef(null);
  const edges = useOverflowEdges(ref);
  const scrolls = edges.start || edges.end;
  return (
    <Box sx={{ position: 'relative' }}>
      <Box
        ref={ref}
        role="region"
        aria-label={label}
        tabIndex={scrolls ? 0 : undefined}
        sx={{
          overflowX: 'auto',
          '&:focus-visible': { outline: '2px solid', outlineColor: 'primary.main', outlineOffset: '-2px' },
        }}
      >
        {children}
      </Box>
      {/* data-scroll-cue: the browser tests find the cue by it (CVL-482 3.5). */}
      <Box aria-hidden data-scroll-cue="left" sx={shadow('left', edges.start)} />
      <Box aria-hidden data-scroll-cue="right" sx={shadow('right', edges.end)} />
    </Box>
  );
}

TableScroll.propTypes = {
  children: PropTypes.node,
  /** What the table is, for a screen reader: "Conversion rate by entry channel". */
  label: PropTypes.string.isRequired,
};
