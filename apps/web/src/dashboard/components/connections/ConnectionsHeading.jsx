import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Typography from '@mui/material/Typography';
import { SEVERITIES } from '../../internals/severity';
import { COPY } from '../../internals/connectionsPage';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

/**
 * A: the heading — the title every page uses, the verdict counted from the rows
 * (red only for reconnecting, amber only for not finished), one lede, and the
 * page's one alert slot: the service is down, or GitHub returned an error the
 * site cannot be known for.
 */

const TONE_INK = { broken: SEVERITIES.broken.ink, warn: SEVERITIES.warn.ink };

export default function ConnectionsHeading({ site, verdict, down, topLine, onRetry, retrying }) {
  return (
    <Box>
      <Typography component="h2" variant="h6" sx={{ overflowWrap: 'anywhere' }}>
        {ROOMS.connections.heading} — {site}
      </Typography>
      {verdict && (
        <Typography variant="body1" sx={{ mt: 0.5, typography: { xs: 'body2', sm: 'body1' } }}>
          {verdict.map((part, i) =>
            part.tone ? (
              <Box component="span" key={i} sx={{ color: TONE_INK[part.tone], fontWeight: 500 }}>
                {part.text}
              </Box>
            ) : (
              <React.Fragment key={i}>{part.text}</React.Fragment>
            ),
          )}
        </Typography>
      )}
      <Typography variant="caption" sx={{ display: 'block', mt: 0.5, color: 'text.secondary' }}>
        {COPY.lede}
      </Typography>
      {down && (
        <Alert
          severity="warning"
          sx={{ mt: 2, alignItems: { xs: 'flex-start', sm: 'center' }, '& .MuiAlert-action': { pt: 0, mr: 0 } }}
          action={
            <Button variant="outlined" size="small" onClick={onRetry} disabled={retrying} sx={{ whiteSpace: 'nowrap' }}>
              {retrying ? 'Checking…' : 'Try again'}
            </Button>
          }
        >
          <Typography variant="body2" sx={{ fontWeight: 600 }}>
            {COPY.downTitle}
          </Typography>
          <Typography variant="body2" sx={{ mt: 0.25 }}>
            {COPY.downBody}
          </Typography>
        </Alert>
      )}
      {topLine && (
        <Alert severity="warning" sx={{ mt: 2 }}>
          {topLine}
        </Alert>
      )}
    </Box>
  );
}

ConnectionsHeading.propTypes = {
  down: PropTypes.bool,
  onRetry: PropTypes.func.isRequired,
  retrying: PropTypes.bool,
  site: PropTypes.string.isRequired,
  topLine: PropTypes.string,
  verdict: PropTypes.arrayOf(PropTypes.shape({ text: PropTypes.string, tone: PropTypes.string })),
};

/** Loading: a verdict-sized bar, a Linked card with three rows and an Add card with one. Never beside an error. */
export function ConnectionsLoading() {
  const card = (n) => (
    <Card variant="outlined" sx={{ p: 0 }}>
      {Array.from({ length: n }, (_, i) => (
        <Box key={i} sx={{ display: 'flex', alignItems: 'center', gap: 1.5, px: 2, py: 2, borderTop: i ? 1 : 0, borderColor: 'divider' }}>
          <Skeleton variant="circular" width={24} height={24} />
          <Skeleton variant="text" sx={{ flex: 1 }} height={24} />
        </Box>
      ))}
    </Card>
  );
  return (
    <Box aria-busy="true">
      <Skeleton variant="rounded" sx={{ mt: 1, maxWidth: 420 }} height={24} />
      <Typography variant="caption" sx={{ display: 'block', mt: 1, color: 'text.secondary' }}>
        {COPY.loading}
      </Typography>
      <Box sx={{ mt: 3 }}>{card(3)}</Box>
      <Box sx={{ mt: 4 }}>{card(1)}</Box>
    </Box>
  );
}
