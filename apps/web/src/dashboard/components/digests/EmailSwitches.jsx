import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import Switch from '@mui/material/Switch';
import Typography from '@mui/material/Typography';
import { EMAIL_KINDS } from '../../../../../../packages/db/src/email-prefs';
import Link from '@mui/material/Link';
import { formatRoute } from '../../internals/route';

/**
 * The viewer's own email switches, one per kind (CVL-388 S22, owner Q15). The rows in email_prefs are
 * these switches. Account and billing emails are not listed: they cannot be turned off here.
 */
export default function EmailSwitches({ ws, wsName, pref }) {
  const kinds = EMAIL_KINDS.filter((k) => k.shown);
  return (
    <Card variant="outlined" sx={{ p: { xs: 1.5, sm: 2 }, mt: 1.5, maxWidth: 900 }}>
      <Typography component="h3" variant="subtitle1" sx={{ fontWeight: 600, overflowWrap: 'anywhere' }}>
        Emails to you about {wsName}
      </Typography>
      {pref.failed && (
        <Typography variant="body2" role="alert" sx={{ color: 'error.main', mt: 0.5 }}>
          We could not read your email settings just now, so the switches are off until we can.
        </Typography>
      )}
      <Box component="ul" sx={{ listStyle: 'none', p: 0, m: 0, mt: 0.5 }}>
        {kinds.map((k) => {
          const id = `email-kind-${k.key}`;
          return (
            <Box
              component="li"
              key={k.key}
              sx={{ display: 'flex', alignItems: 'center', gap: 1.5, py: 0.75, borderTop: '1px solid', borderColor: 'divider', '&:first-of-type': { borderTop: 0 } }}
            >
              <Box sx={{ flex: 1, minWidth: 0 }}>
                <Typography id={id} variant="body2" sx={{ fontWeight: 600 }}>{k.name}</Typography>
                <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{k.what}</Typography>
              </Box>
              <Switch
                checked={pref.loaded && Boolean(pref.prefs[k.key])}
                disabled={!pref.loaded}
                onChange={(e) => pref.set(k.key, e.target.checked)}
                slotProps={{ input: { role: 'switch', 'aria-labelledby': id } }}
                sx={{ flex: 'none' }}
              />
            </Box>
          );
        })}
      </Box>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
        These change only your emails; the rest of the team keeps theirs.
      </Typography>
      {/* CVL-388 S23: the Telegram chat lives with the alert settings (Settings › Alerts). */}
      <Typography variant="caption" sx={{ display: 'block', mt: 0.5 }}>
        Also send urgent alerts to Telegram:{' '}
        <Link href={formatRoute({ page: 'settings', ws, params: { section: 'alerts' } }, {})}>Settings › Alerts</Link>
      </Typography>
    </Card>
  );
}

EmailSwitches.propTypes = {
  ws: PropTypes.string,
  wsName: PropTypes.string,
  pref: PropTypes.shape({
    loaded: PropTypes.bool,
    failed: PropTypes.bool,
    prefs: PropTypes.object,
    set: PropTypes.func,
  }).isRequired,
};
