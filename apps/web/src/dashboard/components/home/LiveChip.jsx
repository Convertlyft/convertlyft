import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import { LOOK_C, C } from '../../../shared-theme/lookC';
import { useLiveJson } from '../../internals/useLiveJson';
import { LIVE_POLL_MS, fullNumber } from '../../internals/liveFormat';
import { formatRoute } from '../../internals/route';

/**
 * CVL-388 S10: Live folds into Home as one chip — people on the site now (real visits in the last
 * 5 minutes, bots left out: /live's `now`, the sidebar badge's own read and cadence). It opens Live.
 * A failed read shows nothing rather than a stale count.
 */
export default function LiveChip({ ws }) {
  const { data, error } = useLiveJson(ws ? `/live?ws=${ws}` : null, { every: LIVE_POLL_MS });
  if (!ws || error || data?.now == null) return null;
  const n = Number(data.now);
  return (
    <Link
      data-chip="on-site-now"
      href={formatRoute({ page: 'live', ws, params: {} }, { defaultWs: null })}
      underline="hover"
      sx={{ display: 'inline-flex', alignItems: 'center', gap: 1, minHeight: LOOK_C.tap, fontSize: LOOK_C.type.body, color: 'text.primary' }}
    >
      <Box component="span" aria-hidden="true" sx={{ width: LOOK_C.bar, height: LOOK_C.bar, borderRadius: LOOK_C.radius.pill, bgcolor: n > 0 ? C.up : 'text.disabled' }} />
      {`${fullNumber(n)} on site now`}
    </Link>
  );
}

LiveChip.propTypes = { ws: PropTypes.string };
