import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { useReducedMotion } from '../../internals/reduced-motion';
import { SEVERITIES } from '../../internals/severity';
import { cannotRead } from '../../internals/destinations-view';

/**
 * While the read is out: grey rows the height of what is coming, so the page never
 * looks finished and empty (it used to show the title over the footer for ~3 s).
 * No figure is drawn.
 */
export function DestinationsSkeleton() {
  const animation = useReducedMotion() ? false : 'wave';
  return (
    <Box role="status" aria-busy="true" aria-label="Loading where to-dos go">
      <Skeleton animation={animation} variant="text" width="70%" height={26} />
      <Skeleton animation={animation} variant="text" width="55%" height={18} sx={{ mb: 2 }} />
      <Card variant="outlined">
        <CardContent>
          <Skeleton animation={animation} variant="text" width={140} height={26} sx={{ mb: 1 }} />
          {[0, 1, 2, 3].map((i) => (
            <Stack key={i} direction="row" spacing={2} sx={{ alignItems: 'center', py: 1.5, borderTop: i ? 1 : 0, borderColor: 'divider' }}>
              <Skeleton animation={animation} variant="rounded" width={32} height={32} />
              <Box sx={{ flex: 1 }}>
                <Skeleton animation={animation} variant="text" width="30%" height={20} />
                <Skeleton animation={animation} variant="text" width="60%" height={18} />
              </Box>
              <Skeleton animation={animation} variant="rounded" width={150} height={32} />
            </Stack>
          ))}
        </CardContent>
      </Card>
    </Box>
  );
}

/**
 * A page that cannot be read says why, per answer: a 403 is not being a member, a
 * 401 is being signed out, and anything else is ours — never "sign in as its owner".
 */
export function CannotRead({ status, wsName, onRetry }) {
  const copy = cannotRead(status, wsName);
  const broken = copy.tone === 'broken';
  return (
    <Box
      role={broken ? 'alert' : 'note'}
      sx={{
        display: 'flex',
        gap: 1.5,
        p: 2,
        border: 1,
        borderRadius: 1,
        borderColor: broken ? SEVERITIES.broken.line : 'divider',
      }}
    >
      <InfoOutlinedIcon fontSize="small" sx={{ color: broken ? SEVERITIES.broken.ink : 'text.secondary', mt: 0.25 }} />
      <Box>
        <Typography variant="body2">{copy.text}</Typography>
        {copy.caption && (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
            {copy.caption}
          </Typography>
        )}
        {copy.action === 'retry' && (
          <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.5 }}>
            Try again
          </Button>
        )}
        {copy.action === 'sign-in' && (
          <Button size="small" variant="outlined" onClick={() => window.location.reload()} sx={{ mt: 1.5 }}>
            Sign in again
          </Button>
        )}
      </Box>
    </Box>
  );
}

CannotRead.propTypes = {
  onRetry: PropTypes.func,
  status: PropTypes.number,
  wsName: PropTypes.string,
};
