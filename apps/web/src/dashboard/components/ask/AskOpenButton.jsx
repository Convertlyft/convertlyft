import * as React from 'react';
import Button from '@mui/material/Button';
import useMediaQuery from '@mui/material/useMediaQuery';
import AutoAwesomeRoundedIcon from '@mui/icons-material/AutoAwesomeRounded';
import { WORK } from '../../../../../../packages/db/src/owner-words';
import { LOOK_C } from '../../../shared-theme/lookC';
import { askPaneStore, useAskPaneOpen } from '../../internals/askPaneStore';
import { paneVisible } from '../../internals/askPane';

// CVL-661 Ask S10 (G12): THE ASK BUTTON IN THE TOP BAR, on every page, next to Search (screens.html). Computers only:
// on phones the one entry is the chip above the bottom bar (AskPane.jsx), so this carries `data-ask-open` only where it
// shows. It is in the main bundle, tiny, and nothing when Ask is off (askSwitch.js), or where the pane cannot show: the
// full view (#/ask) IS the conversation (G19), and a press there would open nothing now and the pane on the next page
// by itself (#1916 review; R2-5, R2-7).
export default function AskOpenButton({ page, on }) {
  const open = useAskPaneOpen();
  // The shell's own split: the top bar (Header) shows from md up; below it the phone bar and the chip do.
  const shown = useMediaQuery((t) => t.breakpoints.up('md'), { noSsr: true });
  // Owner decision 1: `on` is the shell's own answer (a runtime here: the Admin switch for this site, or a VITE_ASK
  // build), so the button shows exactly where the pane it opens is mounted.
  if (!on || !paneVisible(page)) return null;
  return (
    <Button
      {...(shown ? { 'data-ask-open': '' } : {})}
      aria-expanded={open}
      aria-controls="ask-pane"
      variant={open ? 'contained' : 'outlined'}
      startIcon={<AutoAwesomeRoundedIcon aria-hidden />}
      // R2-5: it reacts on the first press, every press; the pane is already built (G17), so nothing waits.
      onClick={() => askPaneStore.toggle()}
      sx={{ minHeight: LOOK_C.tap, minWidth: LOOK_C.tap, borderRadius: LOOK_C.radius.control, fontWeight: 600, flexShrink: 0 }}
    >
      {WORK.ask}
    </Button>
  );
}
