import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import EmptyState from '../internals/components/EmptyState';
import { LiveState } from '../internals/useLiveJson';
import { useDigests, useEmailPrefs } from '../internals/useDigests';
import { limitNotice } from '../internals/digestsPage';
import { MONDAY_REPORT_AT } from '../../../../../packages/db/src/email-prefs';
import DigestsHeader from './digests/DigestsHeader';
import DigestDayList from './digests/DigestDayList';
import DigestsSkeleton from './digests/DigestsSkeleton';

/**
 * Digests, redesigned (app audit 2026-09-30, 06-follow-up/digests): day by day, exactly what the
 * morning email told the owner and whether it reached anyone, so they can open the one thing worth
 * fixing. Off the global date range: the newest 30 stored days, then "Show older days".
 *
 * The sentences are the email's own (packages/db/src/digest-email-copy.ts), composed at read time from
 * the stored, structured finding — the row stays evidence, never prose.
 */
export default function DigestsGrid({ ws, wsName }) {
  const { digests, more, lastSent, error, retry, loadOlder, loadingOlder, olderFailed } = useDigests(ws);
  const pref = useEmailPrefs(ws);
  const notice = digests ? limitNotice(digests) : null;

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <DigestsHeader ws={ws} wsName={wsName} lastSent={error ? null : lastSent} pref={pref} />
      <LiveState error={Boolean(error)} loading={false} what="these emails need" onRetry={retry} />
      {!digests && !error && <DigestsSkeleton />}
      {digests && digests.length === 0 && (
        <Box sx={{ my: 4 }}>
          <EmptyState>
            Nothing here yet. Each day on your site shows up here the morning after, from its
            first full day. Your first Monday report comes on a Monday at {MONDAY_REPORT_AT}.
          </EmptyState>
        </Box>
      )}
      {digests && digests.length > 0 && (
        <Stack spacing={2}>
          {notice && (
            <Alert severity="info" role="note" sx={{ maxWidth: 900 }}>
              {notice}
            </Alert>
          )}
          <DigestDayList key={ws} digests={digests} ws={ws} site={wsName} />
          {more && (
            <Box sx={{ mt: '8px !important' }}>
              <Button variant="text" size="small" onClick={loadOlder} disabled={loadingOlder}>
                Show older days
              </Button>
            </Box>
          )}
          {olderFailed && (
            <Typography variant="caption" sx={{ color: 'text.secondary' }}>
              We could not read the older days just now. Nothing is lost — try again in a moment.
            </Typography>
          )}
        </Stack>
      )}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

DigestsGrid.propTypes = {
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
