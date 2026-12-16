import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import EmptyState from '../../internals/components/EmptyState';
import { TimelineSkeleton } from '../../internals/components/Skeletons';

// The Sessions page's whole-page states (redesign, app audit 2026-09-30): the
// loading shapes of the page it is about to draw, the error and empty cards
// with their next step, and the no-match card that says which filter to drop.

/** What the loaded page draws, as grey boxes: scope line, views, filters, rows, the pane. */
export function SessionsSkeleton({ wide, phone }) {
  const row = (i) => (
    <Box key={i} sx={{ px: 1.5, py: 1, borderTop: i ? '1px solid' : 0, borderColor: 'divider' }}>
      <Stack direction="row" spacing={2}>
        <Skeleton width={96} />
        <Skeleton width="60%" />
      </Stack>
      <Skeleton width="40%" />
    </Box>
  );
  return (
    <Box aria-busy="true" sx={{ width: '100%' }}>
      <Skeleton width="40%" sx={{ mb: 2 }} />
      {phone ? (
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 1, mb: 2 }}>
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} variant="rounded" height={56} />)}
        </Box>
      ) : (
        <Stack direction="row" spacing={2} sx={{ mb: 2 }}>
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} variant="rounded" width={120} height={32} />)}
        </Stack>
      )}
      <Stack direction="row" spacing={1} sx={{ mb: 2 }}>
        {(phone ? [96, 200] : [160, 160, 160, 160]).map((w, i) => <Skeleton key={i} variant="rounded" width={w} height={36} />)}
      </Stack>
      <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-start' }}>
        <Card variant="outlined" sx={{ p: 0, width: wide ? 500 : '100%', flexShrink: 0 }}>
          {Array.from({ length: 8 }, (_, i) => row(i))}
        </Card>
        {wide && (
          <Card variant="outlined" sx={{ p: 2.5, flexGrow: 1 }}>
            <Skeleton width="50%" sx={{ mb: 2 }} />
            <TimelineSkeleton rows={8} />
          </Card>
        )}
      </Stack>
    </Box>
  );
}

SessionsSkeleton.propTypes = { phone: PropTypes.bool, wide: PropTypes.bool };

/** /sessions failed: say so plainly, and the way out. */
export function SessionsError({ onRetry }) {
  return (
    <Card variant="outlined" sx={{ p: 2.5, width: '100%' }}>
      <Typography variant="body1">
        We couldn’t load your visits just now. Nothing you did caused it, and nothing was changed.
      </Typography>
      <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.5 }}>
        Try again
      </Button>
    </Card>
  );
}

SessionsError.propTypes = { onRetry: PropTypes.func.isRequired };

/** No visits: never installed (the roster says none ever arrived), or none in this range. */
export function SessionsEmpty({ neverArrived, range, onInstall }) {
  if (neverArrived) {
    return (
      <EmptyState action={<Button variant="contained" size="small" onClick={onInstall}>Set up tracking</Button>}>
        <Typography component="span" variant="subtitle1" sx={{ display: 'block', color: 'text.primary', mb: 0.5 }}>
          No visits yet
        </Typography>
        Visits show here once your site sends its first page view. Paste the small piece of code on your site to start.
      </EmptyState>
    );
  }
  return <EmptyState>No visits between {range}.</EmptyState>;
}

SessionsEmpty.propTypes = { neverArrived: PropTypes.bool, onInstall: PropTypes.func.isRequired, range: PropTypes.string };

/** Nothing matches: which filter to drop and how many visits that shows, or clear them all. */
export function SessionsNoMatch({ advice, onRemove, onClear }) {
  return (
    <EmptyState
      action={
        <Stack direction="row" spacing={1.5} sx={{ flexWrap: 'wrap', rowGap: 1, justifyContent: 'center' }}>
          {advice.remove && (
            <Button variant="contained" size="small" onClick={() => onRemove(advice.remove.patch)}>
              {advice.remove.label}
            </Button>
          )}
          <Button color="inherit" size="small" onClick={onClear}>Clear filters</Button>
        </Stack>
      }
    >
      <Typography component="span" variant="subtitle1" sx={{ display: 'block', color: 'text.primary', mb: 0.5 }}>
        {advice.title}
      </Typography>
      {advice.body}
    </EmptyState>
  );
}

SessionsNoMatch.propTypes = {
  advice: PropTypes.shape({ body: PropTypes.string, remove: PropTypes.object, title: PropTypes.string }).isRequired,
  onClear: PropTypes.func.isRequired,
  onRemove: PropTypes.func.isRequired,
};
