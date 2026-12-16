import * as React from 'react';

// THE ASK PANE OVER THE PHONE KEYBOARD (G17). Split out of AskPane.jsx at the 500-line ceiling (CVL-770, 3 Nov), as is.
//
// On a browser that shrinks only the visual viewport (iOS), the pane follows it, so the input box and Stop stay above
// the keyboard and the header stays in view. Where the layout viewport shrinks (Chrome on Android), the pane's own top
// and bottom already do.

/** While `on` (the pane shows, on a phone), `paneRef`'s box follows the visual viewport. */
export function useAskKeyboard(paneRef, on) {
  React.useEffect(() => {
    const vv = window.visualViewport;
    const el = paneRef.current;
    if (!on || !vv || !el) return undefined;
    const fit = () => {
      const covered = vv.height < window.innerHeight - 1;
      el.style.top = covered ? `${vv.offsetTop}px` : '';
      el.style.height = covered ? `${vv.height}px` : '';
      el.style.bottom = covered ? 'auto' : '';
    };
    vv.addEventListener('resize', fit);
    vv.addEventListener('scroll', fit);
    return () => {
      vv.removeEventListener('resize', fit);
      vv.removeEventListener('scroll', fit);
      el.style.top = '';
      el.style.height = '';
      el.style.bottom = '';
    };
  }, [paneRef, on]);
}
