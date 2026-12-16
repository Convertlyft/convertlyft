import PropTypes from 'prop-types';
import Typography from '@mui/material/Typography';
import { resultsArriving } from '../../internals/results-arriving';
import { useLiveJson } from '../../internals/useLiveJson';
import { useSiteType } from '../../internals/useSiteType';

// CVL-921 S4 (owner ruling 15 Nov): setup's check on the site's results, under "First visit". One line, from the
// read Home makes (/summary); nothing while that read is on its way, failed, or does not say.
export default function SetupResults({ ws, sx = null }) {
  const { data } = useLiveJson(ws ? `/summary?ws=${ws}` : null);
  const siteType = useSiteType(ws);
  const check = resultsArriving(data, siteType);
  if (!check) return null;
  return (
    <Typography variant="body2" sx={{ color: 'text.secondary', ...sx }}>
      {check.line}
    </Typography>
  );
}

SetupResults.propTypes = { ws: PropTypes.string, sx: PropTypes.object };
