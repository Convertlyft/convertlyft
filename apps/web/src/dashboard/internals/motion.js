import { keyframes } from '@emotion/react';

/**
 * The one mount transition in this app.
 *
 * WHY A KEYFRAME AND NOT @react-spring/web, WHICH IS ALREADY INSTALLED. A
 * spring engine earns its place when motion has to be interrupted, chained or
 * driven by a gesture — Home's old page tree used it for exactly that. For a
 * fade-and-rise on mount it is a worse trade, and MEASURED here rather than
 * assumed: `useSpring` renders its `from` values into the initial markup, so a
 * server or static render of a stat card ships `style="opacity:0"` and depends
 * on a layout effect to ever become visible. A CSS animation with
 * `animation-fill-mode: both` starts on the compositor at first paint with no
 * JavaScript in the path at all — same 240ms, one fewer way for a card to end
 * up invisible.
 *
 * Reduced motion is handled in CSS for the same reason: a media query applies
 * before first paint, where a `matchMedia` hook needs a render to notice.
 *
 * DELIBERATELY ONE TRANSITION, WITH NO DELAY PARAMETER. A staggered cascade
 * across a grid of tiles reads as the page performing rather than the page
 * arriving, and it makes every number land at a different moment — which is
 * precisely wrong for a screen whose whole job is to be compared across.
 */
const riseIn = keyframes({
  from: { opacity: 0, transform: 'translateY(6px)' },
  to: { opacity: 1, transform: 'translateY(0)' },
});

/** Spread into `sx` on an element that should fade up as it arrives. */
export const RISE_IN = {
  animation: `${riseIn} 240ms cubic-bezier(0.2, 0.8, 0.2, 1) both`,
  '@media (prefers-reduced-motion: reduce)': { animation: 'none' },
};
