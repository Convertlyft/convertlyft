import * as React from 'react';

const QUERY = '(prefers-reduced-motion: reduce)';

/**
 * True when the reader has asked their OS for less movement.
 *
 * Written here rather than imported: @react-spring/web ships its own
 * `useReducedMotion`, but that one's job is to flip react-spring's GLOBAL
 * `skipAnimation` flag as a side effect. The skeletons need to read the same
 * preference and are plain CSS, so a hook that only reads is the honest one to
 * share between them.
 *
 * Guarded for a DOM-less render: apps/web/tests renders these components with
 * `renderToStaticMarkup`, where `window` does not exist. No motion is the right
 * answer there anyway.
 */
export function useReducedMotion() {
  const read = () =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia(QUERY).matches
      : false;
  const [reduced, setReduced] = React.useState(read);
  React.useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mq = window.matchMedia(QUERY);
    const onChange = () => setReduced(mq.matches);
    setReduced(mq.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}
