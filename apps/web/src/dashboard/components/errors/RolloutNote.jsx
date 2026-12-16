import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { connectCall } from '../../internals/connect-call';
import { ROLLOUT_DISMISS, failureOf, rolloutNote } from '../../internals/errorsCopy';
import { SEE_WHAT_CHANGED, TODAYS_NUMBERS, rolloutDay, rolloutLine } from '../../internals/errorsList';

// The rollout note (Task 18; spec §9.5, Q11): one time, dismissible, built only from the measured
// before/after counts of the backfill run the payload carries (`rollout`, the latest run nobody has
// dismissed — apps/web/errors-sql.mjs). No numbers, no note: `rolloutNote` returns null unless the run
// recorded real counts, and then this renders nothing at all.
//
// TWO FORMS, ONE DISMISSAL (Errors list redesign, brief.json change 4). Above live numbers its frozen
// counts contradicted them, so the room shows one dated line beside its tabs ("We re-sorted every error
// on Sep 30.", `RolloutLine`), and the counts, dated, at the top of the Set aside tab (`RolloutNote`).
// Dismissing either dismisses both.
//
// DISMISSED FOR THE WORKSPACE, NOT THE BROWSER (Task 18 fix round 1). "Dismiss" writes the run's
// `dismissed_at` through POST /connect/errors/rollout-dismiss (the Tasks right, like every write in
// this room), so the note is gone for everyone once. `/errors` is cached for a minute, so after the
// server has accepted, this browser also remembers the run locally — only to cover that minute, and
// only ever for a run the server has already dismissed. A refusal brings the note back and says why.

const keyOf = (ws, ranAt) => `cvl-errors-rollout:${ws}:${ranAt}`;

/** The write "Dismiss" sends: the run the note showed, so a run that lands later is still seen. */
export const dismissRequest = (ws, ranAt) => ({
  path: '/connect/errors/rollout-dismiss',
  body: { ws, ranAt },
});

// `window.localStorage` is resolved INSIDE the try: a browser that blocks site data throws on the getter.
function readDismissed(key) {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function writeDismissed(key) {
  try {
    window.localStorage.setItem(key, '1');
  } catch {
    // A browser that refuses storage may show the note again until the next read catches up.
  }
}

/** The run's dismissal, shared by the line and the note: `{ gone, failure, dismiss }`. */
export function useRolloutDismiss(ws, rollout) {
  const [hidden, setHidden] = React.useState(null); // the key hidden while (or since) its dismissal is sent
  const [failure, setFailure] = React.useState(null);
  const key = rollout?.ranAt ? keyOf(ws, rollout.ranAt) : null;
  const gone = !key || hidden === key || readDismissed(key);
  const dismiss = async () => {
    if (!key) return;
    setHidden(key);
    setFailure(null);
    const { path, body } = dismissRequest(ws, rollout.ranAt);
    const said = failureOf(await connectCall(path, { method: 'POST', body }));
    if (said) {
      setHidden(null);
      setFailure(said);
      return;
    }
    writeDismissed(key);
  };
  return { gone, failure, dismiss };
}

/** The one line beside the tabs: the day of the re-sort, then "See what changed" and "Dismiss". */
export function RolloutLine({ rollout, timezone, mayAct, dismissal, onShowSetAside }) {
  const day = rolloutDay(rollout, timezone);
  if (!day || dismissal.gone) return null;
  const tap = { minHeight: { xs: 44, sm: 0 } };
  return (
    <Box data-rollout="line" sx={{ display: { xs: 'grid', sm: 'flex' }, gridTemplateColumns: 'auto auto 1fr', alignItems: 'center', columnGap: 0.5, pb: { sm: 0.75 }, pt: { xs: 1, sm: 0 } }}>
      <Typography variant="caption" sx={{ color: 'text.secondary', mr: 0.5, gridColumn: { xs: '1 / -1' } }}>
        {rolloutLine(day)}
      </Typography>
      <Button size="small" onClick={onShowSetAside} sx={{ ...tap, ml: { xs: -1.25, sm: 0 } }}>{SEE_WHAT_CHANGED}</Button>
      {mayAct && (
        <Button size="small" color="inherit" onClick={dismissal.dismiss} sx={{ ...tap, color: 'text.secondary', justifySelf: 'start' }}>
          {ROLLOUT_DISMISS}
        </Button>
      )}
      {dismissal.failure && (
        <Typography variant="caption" role="status" sx={{ color: 'text.secondary', gridColumn: { xs: '1 / -1' } }}>
          {dismissal.failure}
        </Typography>
      )}
    </Box>
  );
}
RolloutLine.propTypes = {
  dismissal: PropTypes.shape({ dismiss: PropTypes.func, failure: PropTypes.string, gone: PropTypes.bool }).isRequired,
  mayAct: PropTypes.bool,
  onShowSetAside: PropTypes.func.isRequired,
  rollout: PropTypes.object,
  timezone: PropTypes.string,
};

/** The dated note at the top of the Set aside tab: the run's counts, said once and dated. */
export default function RolloutNote({ rollout, timezone, ws, mayAct, dismissal = null }) {
  const own = useRolloutDismiss(ws, rollout);
  const d = dismissal ?? own;
  const note = rolloutNote(rollout, timezone);
  if (!note || d.gone) return null;
  return (
    <Box
      component="aside"
      data-rollout="note"
      sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, px: 2, py: 1.5, mt: 2, bgcolor: 'background.paper' }}
    >
      <Typography variant="body2" sx={{ fontWeight: 600 }}>
        {note.lead}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
        {note.body} {TODAYS_NUMBERS}
      </Typography>
      {mayAct && (
        <Button size="small" color="inherit" sx={{ color: 'text.secondary', mt: 0.5, ml: -1.25, minHeight: { xs: 44, sm: 0 } }} onClick={d.dismiss}>
          {ROLLOUT_DISMISS}
        </Button>
      )}
      {d.failure && (
        <Typography variant="body2" role="status" sx={{ color: 'text.secondary', mt: 1 }}>
          {d.failure}
        </Typography>
      )}
    </Box>
  );
}

RolloutNote.propTypes = {
  dismissal: PropTypes.object,
  mayAct: PropTypes.bool,
  rollout: PropTypes.object,
  timezone: PropTypes.string,
  ws: PropTypes.string,
};
