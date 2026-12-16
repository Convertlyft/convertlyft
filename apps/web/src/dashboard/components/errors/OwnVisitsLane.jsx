import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import { IssueRow } from './IssueList';
import { OWN_VISITS_HEAD, OWN_VISITS_LIMIT, OWN_VISITS_LINK } from '../../internals/errorsCopy';

// The owner's own visits (Task 18; spec §9.4, Q10). Errors seen only on a device the owner marked, or
// on a preview host, never create, count or change an issue — the payload carries them apart
// (`ownVisits`, the 'own:' rows of Ruling R1). They are shown so the owner's own testing is not lost,
// with the limit said out loud: a device nobody marked counts as a visitor.

export default function OwnVisitsLane({ visits, onNavigate }) {
  if (!visits || visits.length === 0) return null;
  return (
    <Box component="section" data-lane="own" sx={{ mb: 3 }}>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700 }}>
        {OWN_VISITS_HEAD}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>
        {OWN_VISITS_LIMIT}{' '}
        <Link component="button" variant="body2" onClick={() => onNavigate('settings', { section: 'kept-out' })}>
          {OWN_VISITS_LINK}
        </Link>
      </Typography>
      <Box component="ul" sx={{ p: 0, m: 0, mt: 1 }}>
        {visits.map((v) => (
          <IssueRow key={v.fingerprint} it={v} />
        ))}
      </Box>
    </Box>
  );
}

OwnVisitsLane.propTypes = {
  onNavigate: PropTypes.func.isRequired,
  visits: PropTypes.array,
};
