import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Link from '@mui/material/Link';
import Typography from '@mui/material/Typography';
import MailOutlineRoundedIcon from '@mui/icons-material/MailOutlineRounded';
import { formatRoute } from '../../internals/route';
import { scheduleParts } from '../../internals/digestsPage';
import { utcDaySpan } from '../../internals/reportZone';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';
import EmailSwitches from './EmailSwitches';

/**
 * The title, what this page is, the viewer's own email switches (S22) and when each email goes out
 * (Digests redesign, app audit 2026-09-30). The delivery line is one sentence per clause at 1440 and
 * one line per clause at 390.
 */
export default function DigestsHeader({ ws, wsName, lastSent, pref }) {
  const parts = scheduleParts(lastSent, {});

  return (
    <Box sx={{ mb: 2 }}>
      <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'flex-start' }, justifyContent: 'space-between', gap: { xs: 0.25, sm: 2 } }}>
        <Typography component="h2" variant="h6" sx={{ pt: { sm: '7px' }, overflowWrap: 'anywhere' }}>
          {ROOMS.digests.heading} — {wsName}
        </Typography>
      </Box>
      <Typography variant="body2" component="p" sx={{ color: 'text.secondary', m: 0 }}>
        {ROOMS.digests.subtitle}
      </Typography>
      <Typography variant="body2" sx={{ color: 'text.secondary', maxWidth: 900, mt: 0.5 }}>
        What we found on your site each day ({utcDaySpan()}), kept here in the words of the daily
        email. Each to-do links to the page that can explain it.
      </Typography>
      <EmailSwitches ws={ws} wsName={wsName} pref={pref} />
      <Box
        component="p"
        sx={{
          m: 0, mt: 0.75, color: 'text.secondary', typography: 'caption', display: 'flex',
          flexDirection: { xs: 'column', sm: 'row' }, flexWrap: 'wrap', alignItems: { xs: 'flex-start', sm: 'baseline' }, gap: { xs: '3px', sm: 0 },
          '& > span': { whiteSpace: { sm: 'nowrap' }, pl: { xs: '20px', sm: 0 } },
          '& > span + span::before': { content: { xs: 'none', sm: '"·"' }, mx: '7px' },
        }}
      >
        {parts.map((text, i) => (
          <span key={text}>
            {i === 0 && (
              <MailOutlineRoundedIcon sx={{ fontSize: 14, mr: '6px', verticalAlign: '-3px', ml: { xs: '-20px', sm: 0 } }} aria-hidden="true" />
            )}
            {text}
          </span>
        ))}
        <span>
          Alerts you set:{' '}
          <Link href={formatRoute({ page: 'settings', ws, params: { section: 'alerts' } }, {})} variant="caption">
            Change your alerts
          </Link>
        </span>
      </Box>
    </Box>
  );
}

DigestsHeader.propTypes = {
  lastSent: PropTypes.object,
  pref: PropTypes.object.isRequired,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
