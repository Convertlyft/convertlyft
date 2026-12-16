import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Typography from '@mui/material/Typography';
import CancelRoundedIcon from '@mui/icons-material/CancelRounded';
import PauseRoundedIcon from '@mui/icons-material/PauseRounded';
import { SEVERITIES } from '../../internals/severity';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';
import { headerCaption, statusClauses } from '../../internals/destinations-view';

const CLAUSE_ICON = { broken: CancelRoundedIcon, warn: PauseRoundedIcon };

/**
 * The header: the title, then one status sentence the data proves (the worst place
 * first, each coloured clause led by its icon, never colour alone), then what can
 * send a message and the limit. With no data (loading, cannot read) only the title.
 */
export default function DestinationsHeader({ wsName, data, lastTest }) {
  const clauses = data ? statusClauses(data.destinations, wsName, data.rules, lastTest) : [];
  const caption = data ? headerCaption(data.rules) : null;
  return (
    <Box component="header" sx={{ mb: 2 }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>
        {ROOMS.destinations.heading} — {wsName}
      </Typography>
      {clauses.map((c) => {
        const Icon = CLAUSE_ICON[c.tone];
        return (
          <Typography
            key={c.text}
            variant="body1"
            sx={{ display: 'flex', gap: 0.75, alignItems: 'flex-start', color: c.tone ? SEVERITIES[c.tone].ink : 'text.primary' }}
          >
            {Icon && <Icon aria-hidden sx={{ fontSize: 16, mt: '4px', flex: 'none' }} />}
            <span>{c.text}</span>
          </Typography>
        );
      })}
      {caption && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          {caption}
        </Typography>
      )}
      {data && data.can_change === false && (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          You can see these but not change them. Ask the owner of {wsName || 'this site'}.
        </Typography>
      )}
    </Box>
  );
}

DestinationsHeader.propTypes = {
  data: PropTypes.object,
  lastTest: PropTypes.object,
  wsName: PropTypes.string,
};
