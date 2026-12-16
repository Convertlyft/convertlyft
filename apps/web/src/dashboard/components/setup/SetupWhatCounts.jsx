import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import { WHAT_COUNTS } from '../../../../../../packages/db/src/owner-words';
import { useLiveJson } from '../../internals/useLiveJson';
import { choiceName, countingUrl, ruleName, withResult } from '../../internals/what-counts';
import { openWhatCounts } from '../../internals/whatCountsOpen';

// Setup's line on what counts as the site's result (owner ruling Q-S10, 15 Nov): what counts now, or that nothing
// does, and the button that opens the panel. Nothing while the read is on its way or failed: nothing is claimed.
export default function SetupWhatCounts({ ws, sx = null }) {
  const { data } = useLiveJson(countingUrl(ws));
  if (!Array.isArray(data?.counting)) return null;
  // CVL-1042: a key that counts only by a rule is said with where it counts, as Settings lists it.
  const rules = Array.isArray(data.countingRules) ? data.countingRules : [];
  const names = [...data.counting.map(choiceName), ...rules.map(ruleName)];
  const line = names.length === 0
    ? withResult(WHAT_COUNTS.nothingYet, data.siteType)
    : `${withResult(WHAT_COUNTS.countsAs, data.siteType)} ${names.join(', ')}.`;
  return (
    <Typography variant="body2" sx={{ color: 'text.secondary', ...sx }}>
      {line}{' '}
      <Button size="small" variant="text" onClick={openWhatCounts} sx={{ px: 0.5, py: 0, minWidth: 0, verticalAlign: 'baseline', fontSize: 'inherit' }}>
        {WHAT_COUNTS.open}
      </Button>
    </Typography>
  );
}

SetupWhatCounts.propTypes = { sx: PropTypes.object, ws: PropTypes.string };
