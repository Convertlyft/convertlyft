import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { useReducedMotion } from '../internals/reduced-motion';
import { loadFailure } from '../internals/funnelPage';

// WHILE THE LIST IS ON ITS WAY, AND WHEN IT DID NOT COME (Funnels redesign).
//
// The placeholder is the funnel card's own shape — three tab pills, the steps
// line, the headline and three step rows — marked busy, with no live editor
// under it: an editor and a "Create funnel" button stayed live beneath the old
// failure line. A skeleton stands in for contents in flight only; the failure is
// a sentence (Skeletons.jsx), saying whose fault it is not and what to press.

export default function FunnelSkeleton() {
  const animation = useReducedMotion() ? false : 'wave';
  const row = (k) => (
    <Stack key={k} direction="row" spacing={2} sx={{ alignItems: 'center', py: 1.25 }}>
      <Skeleton animation={animation} variant="circular" width={22} height={22} />
      <Skeleton animation={animation} variant="text" sx={{ flex: 1 }} />
      <Skeleton animation={animation} variant="rounded" height={10} sx={{ flex: 1 }} />
      <Skeleton animation={animation} variant="text" width="9%" />
    </Stack>
  );
  return (
    <Card role="status" variant="outlined" aria-busy="true" aria-label="Loading your funnels" sx={{ p: 0 }}>
      <Stack direction="row" spacing={1.5} sx={{ px: 2.5, py: 1.75, borderBottom: 1, borderColor: 'divider', overflow: 'hidden' }}>
        {[0, 1, 2].map((k) => (
          <Skeleton key={k} animation={animation} variant="rounded" width={160} height={24} sx={{ flexShrink: 0, borderRadius: 3 }} />
        ))}
      </Stack>
      <Box sx={{ p: { xs: 2, sm: 2.5 } }}>
        <Skeleton animation={animation} variant="text" width="60%" />
        <Skeleton animation={animation} variant="rounded" width={120} height={40} sx={{ mt: 2 }} />
        <Skeleton animation={animation} variant="text" width="70%" />
        <Box sx={{ mt: 2 }}>{[0, 1, 2].map(row)}</Box>
      </Box>
    </Card>
  );
}

/** The list would not load: one card, one sentence, one way out. */
export function FunnelLoadError({ outcome, onRetry, onSignIn }) {
  const f = loadFailure(outcome);
  return (
    <Card variant="outlined" role="alert" sx={{ p: { xs: 2, sm: 2.5 } }}>
      <Typography variant="body1">{f.text}</Typography>
      {f.action === 'signin' ? (
        <Button size="small" variant="outlined" onClick={onSignIn} sx={{ mt: 1.5 }}>
          Sign in again
        </Button>
      ) : (
        <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.5 }}>
          Try again
        </Button>
      )}
    </Card>
  );
}

FunnelLoadError.propTypes = {
  onRetry: PropTypes.func,
  onSignIn: PropTypes.func,
  outcome: PropTypes.string,
};
