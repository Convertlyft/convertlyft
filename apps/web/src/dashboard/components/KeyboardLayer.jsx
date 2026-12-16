import * as React from 'react';
import PropTypes from 'prop-types';

/**
 * L9 (docs/design/SPEED-SCALE-BUILD.md; master plan 7.9): the dashboard's keyboard layer
 * (internals/keyboard.js) — g-jumps, j / k in lists and the ? sheet. Mounted once, from SideMenu
 * (signed-in, on every room). Neither the key handler nor the sheet rides in the dashboard's entry
 * chunk (its budget is close to full): the handler is fetched right after the first paint, the sheet
 * the first time ? is pressed.
 */
const ShortcutSheet = React.lazy(() => import('./ShortcutSheet'));
// The palette's "Keyboard shortcuts" (components/Search.jsx) opens the sheet even with shortcuts off.
const OPEN_SHEET_EVENT = 'cvl:keyboard-shortcuts'; // internals/keyboard.js OPEN_SHEET_EVENT (a test holds them equal)

export default function KeyboardLayer({ onNavigate }) {
  const [open, setOpen] = React.useState(false);
  const [asked, setAsked] = React.useState(false);
  const navigate = React.useRef(onNavigate);
  navigate.current = onNavigate;
  React.useEffect(() => {
    const show = () => {
      setAsked(true);
      setOpen(true);
    };
    window.addEventListener(OPEN_SHEET_EVENT, show);
    return () => window.removeEventListener(OPEN_SHEET_EVENT, show);
  }, []);
  React.useEffect(() => {
    let kb = null;
    let gone = false;
    import('../internals/keyboard').then(({ createKeyboard }) => {
      if (gone) return;
      kb = createKeyboard({
        win: window,
        navigate: (page, params) => navigate.current?.(page, params),
        openSheet: () => {
          setAsked(true);
          setOpen(true);
        },
      });
      kb.start();
    }).catch(() => {
      // the shortcuts did not load: the page works without them
    });
    return () => {
      gone = true;
      kb?.stop();
    };
  }, []);
  if (!asked) return null;
  return (
    <React.Suspense fallback={null}>
      <ShortcutSheet open={open} onClose={() => setOpen(false)} />
    </React.Suspense>
  );
}

KeyboardLayer.propTypes = { onNavigate: PropTypes.func.isRequired };
