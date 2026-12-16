import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Chip from '@mui/material/Chip';
import Typography from '@mui/material/Typography';
import { SEVERITIES, tinted } from '../../internals/severity';
import { channelWords, deviceWords, stillSee, visitTitle } from '../../internals/replay-view';
import { countryName } from '../../internals/homeFormat';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

/**
 * Nothing to play (Replays redesign, brief change 10). Every way a recording can
 * be missing gets its own true sentence and one next step — the words come from
 * replay-view.js `missingCopy`. A visit that was not recorded still has its
 * steps, so the card says who the visit was and the problems they logged; there
 * is no stage and no false "stored, but nothing in it could be read".
 */
const full = (n) => Number(n).toLocaleString('en-US');

export default function ReplayMissing({ copy, sessionId, steps, onNavigate, onRetry }) {
  const session = steps?.session ?? null;
  const events = steps?.events ?? [];
  const views = events.filter((e) => e.key === 'pageview');
  const title = session ? visitTitle(session.started_at, [session.entry_path, views[views.length - 1]?.path]) : null;
  const facts = session
    ? [deviceWords(session).words, session.country ? countryName(session.country) : null, channelWords(session), views.length ? `${full(views.length)} page ${views.length === 1 ? 'view' : 'views'}` : null].filter(Boolean).join(' · ')
    : null;
  const still = session ? stillSee(events) : null;
  const warn = copy.tone === 'warn';
  const actions = {
    settings: <Button key="settings" size="small" variant="contained" onClick={() => onNavigate?.('settings')}>Open Settings</Button>,
    steps: (
      <Button key="steps" size="small" variant={copy.actions.includes('settings') ? 'outlined' : 'contained'} onClick={() => onNavigate?.('sessions', { session: sessionId })}>
        Read this visit’s steps in {ROOMS.sessions.menu}
      </Button>
    ),
    retry: <Button key="retry" size="small" variant="outlined" onClick={onRetry}>Try again</Button>,
  };
  return (
    <Card variant="outlined" component="section" aria-label="This visit">
      <CardContent>
        {title && <Typography component="h3" variant="subtitle2" sx={{ overflowWrap: 'anywhere' }}>{title}</Typography>}
        {facts && <Typography variant="caption" sx={{ display: 'block', mt: 0.25, color: 'text.secondary' }}>{facts}</Typography>}
        <Box
          role={warn ? 'alert' : undefined}
          sx={{
            mt: title ? 2 : 0,
            p: 2,
            pt: 1.75,
            borderRadius: '6px',
            border: '1px solid',
            borderColor: warn ? SEVERITIES.warn.line : 'divider',
            borderLeft: '4px solid',
            borderLeftColor: warn ? SEVERITIES.warn.ink : 'divider',
            bgcolor: warn ? SEVERITIES.warn.wash : 'background.default',
          }}
        >
          {copy.chip && <Chip size="small" label={copy.chip} sx={{ mb: 1, ...tinted('warn') }} />}
          {copy.title && (
            <Typography component="p" sx={{ fontWeight: 600, fontSize: 15, mb: 0.5, color: warn ? SEVERITIES.warn.ink : 'text.primary' }}>
              {copy.title}
            </Typography>
          )}
          <Typography variant="body2" sx={{ maxWidth: '92ch' }}>{copy.body}</Typography>
          {copy.actions.length > 0 && (
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1.5, '& .MuiButton-root': { width: { xs: '100%', sm: 'auto' }, minHeight: { xs: 44, sm: 0 } } }}>
              {copy.actions.map((a) => actions[a])}
            </Box>
          )}
        </Box>
        {still && still.chips.length > 0 && (
          <Box sx={{ mt: 2.5 }}>
            <Typography component="h4" variant="subtitle2">What we can still see</Typography>
            <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1, mt: 1 }}>
              {still.chips.map((c) => <Chip key={c} size="small" label={c} sx={tinted('warn')} />)}
            </Box>
            {[still.where, still.gloss].filter(Boolean).map((line) => (
              <Typography key={line} variant="caption" sx={{ display: 'block', mt: 1, color: 'text.secondary' }}>{line}</Typography>
            ))}
          </Box>
        )}
      </CardContent>
    </Card>
  );
}

ReplayMissing.propTypes = {
  copy: PropTypes.object.isRequired,
  onNavigate: PropTypes.func,
  onRetry: PropTypes.func,
  sessionId: PropTypes.string,
  steps: PropTypes.object,
};
