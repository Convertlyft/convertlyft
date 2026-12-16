import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Skeleton from '@mui/material/Skeleton';
import Snackbar from '@mui/material/Snackbar';
import Typography from '@mui/material/Typography';
import Copyable from '../Copyable';
import TokenCreateRow from './TokenCreateRow';
import TokenList from './TokenList';
import RevokeDialog from './RevokeDialog';
import { curlFor, exampleFor } from '../../internals/api-access-logic';
import { apiOrigin } from '../../internals/api-reference';
import { liveCaption, shortDate } from '../../internals/developer-tokens';

// SECTION 1, "Tokens" (Developer redesign, app audit 2026-09-30): the heading
// with its live count, one sentence on what a token is, the show-once alert
// after a create, the create row, and the list directly under it.
//
// A LIST THAT COULD NOT BE READ IS NEVER "NONE". The quiet empty line is
// reserved for a confirmed 200 {tokens: []}; anything else says we cannot tell,
// with Try again done in place. And while the manifest is missing, the create
// row is replaced by why creating is off, because a form with no scopes to
// offer is a form that cannot work.

const quiet = { color: 'text.secondary' };

function Retry({ onClick }) {
  return (
    <Button size="small" color="inherit" onClick={onClick}>
      Try again
    </Button>
  );
}

Retry.propTypes = { onClick: PropTypes.func };

/** The one-time plaintext. Shown once, never fetched again, and the alert says so in the same breath. */
function MadeToken({ made, manifest, onDone }) {
  const route = exampleFor(manifest, made.row?.scopes ?? []);
  const first = route ? curlFor(apiOrigin(manifest), route, 'YOUR_TOKEN') : null;
  return (
    <Alert
      severity="warning"
      role="status"
      sx={{ mt: 2, '& .MuiAlert-message': { minWidth: 0, flex: 1 } }}
      action={
        <Button size="small" color="inherit" onClick={onDone} sx={{ whiteSpace: 'nowrap' }}>
          I have saved it
        </Button>
      }
    >
      <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>
        Copy this now — it is not shown again.
      </Typography>
      <Typography variant="caption" sx={{ display: 'block' }}>
        We store a one-way hash of it, so nobody here can read it back to you. If you lose it, revoke it and create another.
      </Typography>
      {made.row?.expires_at && (
        <Typography variant="caption" sx={{ display: 'block' }}>
          It stops working on {shortDate(made.row.expires_at)}.
        </Typography>
      )}
      <Box sx={{ mt: 1 }}>
        <Copyable text={made.token} label="Copy token" />
      </Box>
      {first && (
        <>
          <Typography variant="caption" sx={{ display: 'block', mt: 1, mb: 0.5 }}>
            A first call it can make:
          </Typography>
          <Copyable text={first} />
        </>
      )}
    </Alert>
  );
}

MadeToken.propTypes = { made: PropTypes.object, manifest: PropTypes.object, onDone: PropTypes.func };

export default function TokensCard({
  manifest,
  manifestState,
  onRetryManifest,
  read,
  onRetryTokens,
  wsName,
  pinned,
  revokedNow,
  notice,
  onCreate,
  onRevoke,
}) {
  const headingId = React.useId();
  const [made, setMade] = React.useState(null);
  const [asking, setAsking] = React.useState(null);
  const [snack, setSnack] = React.useState('');
  const caption = liveCaption(read);

  const create = async (input) => {
    const result = await onCreate(input);
    if (result.ok) setMade({ token: result.token, row: result.row });
    return result;
  };

  let list;
  if (!read) {
    list = (
      <Box sx={{ mt: 2.5 }} aria-hidden>
        <Skeleton variant="rounded" height={40} sx={{ mb: 1 }} />
        <Skeleton variant="rounded" height={52} />
      </Box>
    );
  } else if (read.state === 'failed') {
    list = (
      <Alert severity="info" sx={{ mt: 2.5 }} action={<Retry onClick={onRetryTokens} />}>
        We could not read this workspace’s tokens, so we cannot say whether any exist. Nothing was changed.
      </Alert>
    );
  } else if (read.tokens.length === 0) {
    list = (
      <Box sx={{ mt: 2.5, border: 1, borderColor: 'divider', borderRadius: 1, px: 2, py: 1.75 }}>
        <Typography variant="body2" sx={quiet}>
          No personal access tokens yet. AI apps you connected by signing in are listed under AI apps.
        </Typography>
      </Box>
    );
  } else {
    list = (
      <TokenList
        tokens={read.tokens}
        writes={manifest?.scopes?.writes ?? []}
        pinned={pinned}
        revokedNow={revokedNow}
        onAskRevoke={setAsking}
      />
    );
  }

  return (
    <Card variant="outlined" component="section" aria-labelledby={headingId} sx={{ p: { xs: 0.5, sm: 1 } }}>
      <CardContent>
        <Box sx={{ display: 'flex', alignItems: 'baseline', flexWrap: 'wrap', columnGap: 1.25 }}>
          <Typography component="h3" variant="subtitle2" id={headingId}>
            Tokens
          </Typography>
          {caption && (
            <Typography variant="caption" sx={quiet}>
              {caption}
            </Typography>
          )}
        </Box>
        <Typography variant="body2" sx={{ ...quiet, mt: 0.5, maxWidth: '72ch' }}>
          A token can do what you tick and nothing else. Anyone who holds it can do the same until it expires or you revoke it.
        </Typography>

        {made && <MadeToken made={made} manifest={manifest} onDone={() => setMade(null)} />}

        {manifestState === 'ready' && <TokenCreateRow manifest={manifest} onCreate={create} />}
        {/* CVL-614 review: as tall as the form it stands in for (395 / 199 / 181 / 105px, measured 10-30; the 20px margin
            above is the Skeleton's own), so the room does not jump ~330px on a phone when the manifest lands. */}
        {manifestState === 'loading' && <Skeleton variant="rounded" sx={{ mt: 2.5, height: { xs: 395, sm: 199, md: 181, lg: 105 } }} aria-hidden />}
        {manifestState === 'unavailable' && (
          <Alert severity="info" sx={{ mt: 2.5 }} action={<Retry onClick={onRetryManifest} />}>
            We cannot show what a token may do until the API server answers, so creating one is off for now.
          </Alert>
        )}

        {notice && (
          <Alert severity="info" role="status" sx={{ mt: 2 }}>
            {notice}
          </Alert>
        )}

        {list}
      </CardContent>

      <RevokeDialog
        row={asking}
        onClose={() => setAsking(null)}
        onConfirm={onRevoke}
        onSettled={(outcome) => {
          setAsking(null);
          if (outcome.kind === 'revoked') setSnack(outcome.message);
        }}
      />
      <Snackbar
        open={Boolean(snack)}
        message={snack}
        autoHideDuration={6000}
        onClose={() => setSnack('')}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      />
    </Card>
  );
}

TokensCard.propTypes = {
  manifest: PropTypes.object,
  manifestState: PropTypes.oneOf(['loading', 'ready', 'unavailable']).isRequired,
  onRetryManifest: PropTypes.func.isRequired,
  read: PropTypes.object,
  onRetryTokens: PropTypes.func.isRequired,
  wsName: PropTypes.string,
  pinned: PropTypes.array.isRequired,
  revokedNow: PropTypes.array.isRequired,
  notice: PropTypes.string,
  onCreate: PropTypes.func.isRequired,
  onRevoke: PropTypes.func.isRequired,
};

