import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { liveQueryClient } from '../internals/liveCache';
import { sameSiteDay, siteShortClock, siteStamp } from '../internals/liveFormat';
import { zoneWords } from '../internals/reportZone';
import { SEVERITIES } from '../internals/severity';

/**
 * C8, what was left (SPEED-SCALE-BUILD.md; evidence/ux.md §1): a refresh that fails behind numbers
 * already on screen kept them silently. The shared cache keeps the old answer and marks the read
 * failed; this one line, on every room, says so with the time those numbers are from, and Try again
 * reads again what failed. It stays out of the way where something else already speaks:
 *  - a polled read (Live, the sidebar badge) reports its own failure, and drops its number;
 *  - a read that never had numbers, or failed for being signed out, has the room's own state;
 *  - while the connection banner is up (`hidden`), which already says the numbers are old.
 * The status region is always on the page, so the line is read out when it appears.
 */
const failing = () => liveQueryClient.getQueryCache().getAll().filter((q) => (
  q.getObserversCount() > 0
  && q.state.status === 'error'
  && q.state.data !== undefined
  && ![401, 403].includes(q.state.error?.status)
  && !q.observers.some((o) => o.options.refetchInterval)
));

/** "05:31" today; "Oct 14, 23:58" when the numbers are from another day (a tab left open overnight). */
export const asOf = (since, now = Date.now()) => (sameSiteDay(since, now) ? siteShortClock(since) : siteStamp(since).slice(0, -3));

const QUIET = { position: 'absolute', width: '1px', height: '1px', overflow: 'hidden', clip: 'rect(0 0 0 0)', whiteSpace: 'nowrap' };

export default function RefreshTrouble({ hidden = false }) {
  const [since, setSince] = React.useState(null); // when the oldest numbers on screen were read
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => {
    // Cache events can fire while another component renders; count after it.
    const update = () => queueMicrotask(() => {
      const list = failing();
      setSince(list.length ? Math.min(...list.map((q) => q.state.dataUpdatedAt)) : null);
    });
    update();
    return liveQueryClient.getQueryCache().subscribe(update);
  }, []);
  const show = since !== null && !hidden;
  const retry = async () => {
    setBusy(true);
    await Promise.allSettled(failing().map((q) => q.fetch()));
    setBusy(false);
  };
  return (
    // The status region is always there (a screen reader announces the sentence when it appears) and holds
    // only the sentence, not the button. With nothing to say the whole line is out of the layout, so the
    // page's stack gives it no gap. While it checks, Try again stays focusable (aria-disabled, not disabled).
    <Box
      sx={show ? { width: '100%', maxWidth: { sm: '100%', md: '1700px' }, display: 'flex', flexWrap: 'wrap', alignItems: 'center',
        justifyContent: 'flex-end', columnGap: 1, mb: 1 } : QUIET}
    >
      <Typography role="status" variant="caption" sx={{ color: SEVERITIES.warn.ink }}>
        {show ? `Couldn't refresh · these numbers are from ${asOf(since)} ${zoneWords()}` : null}
      </Typography>
      {show ? (
        <Button size="small" onClick={busy ? undefined : retry} aria-disabled={busy} sx={{ minHeight: { xs: 44, md: 0 } }}>
          {busy ? 'Checking…' : 'Try again'}
        </Button>
      ) : null}
    </Box>
  );
}

RefreshTrouble.propTypes = { hidden: PropTypes.bool };
