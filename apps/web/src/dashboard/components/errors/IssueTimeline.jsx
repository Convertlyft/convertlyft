import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { OWNER_SOURCE, TIMELINE_TITLE } from '../../internals/errorsDetailCopy';
import { activityRows, instantIn } from '../../internals/errorsDetailWords';

// What happened to one error, in time order (Task 19; spec §9.2, GitHub's timeline; error-detail redesign,
// change 15). The rows are `issue_activity` as the server read it, each turned into one sentence; a row
// with nothing to tell the owner — a failed model call, a kind this page does not know — is left out rather
// than shown as a code. A model call is shown by what it DID: only an accepted one reads as an estimate, and
// it says so. It lists changes to the error only: when it was last seen is the rail's Seen block. Times
// are in the workspace's own zone, like the rail's.

export default function IssueTimeline({ activity, issue, timezone }) {
  const rows = activityRows(activity, issue);
  return (
    <Box component="section" data-section="timeline">
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 700, mb: 1 }}>
        {TIMELINE_TITLE}
      </Typography>
      <Stack component="ol" spacing={0} sx={{ p: 0, m: 0, listStyle: 'none', borderLeft: '2px solid', borderColor: 'divider', ml: 0.75 }}>
        {rows.map((r) => (
          <Stack component="li" key={r.key} direction={{ xs: 'column', sm: 'row' }} spacing={{ xs: 0, sm: 2 }} sx={{ pl: 2, py: 0.75, position: 'relative' }}>
            <Box
              aria-hidden="true"
              sx={{ position: 'absolute', left: -6, top: 12, width: 10, height: 10, borderRadius: '50%', bgcolor: 'background.paper', border: '2px solid', borderColor: 'text.secondary' }}
            />
            <Typography variant="body2" sx={{ flex: '1 1 auto' }}>
              {r.text}
              {r.estimate && (
                <Typography component="span" variant="caption" sx={{ color: 'text.secondary', ml: 1 }}>
                  {OWNER_SOURCE.estimate}
                </Typography>
              )}
            </Typography>
            <Typography variant="caption" component="time" dateTime={r.at} sx={{ color: 'text.secondary', whiteSpace: 'nowrap', flex: 'none' }}>
              {instantIn(r.at, timezone)}
            </Typography>
          </Stack>
        ))}
      </Stack>
    </Box>
  );
}

IssueTimeline.propTypes = {
  activity: PropTypes.array,
  issue: PropTypes.object,
  timezone: PropTypes.string,
};
