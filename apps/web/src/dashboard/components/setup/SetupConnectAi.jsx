import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import CheckCircleRoundedIcon from '@mui/icons-material/CheckCircleRounded';
import OpenInNewRoundedIcon from '@mui/icons-material/OpenInNewRounded';
import { SETUP_WAYS as S } from '../../../../../../packages/db/src/owner-words';
import { connectCall } from '../../internals/connect-call';
import { aiConnected, readAiStepDismissed, rememberAiStepDismissed } from '../../internals/connect-ai';
import { claudeAddLink, connectLead, firstQuestion } from '../../internals/connect-your-ai';
import { SEVERITIES } from '../../internals/severity';
import Copyable from '../Copyable';

// "CONNECT YOUR AI" — what setup offers once the tag is live (front-end epic slice 6, app half; owner, 2026-11-12:
// "after the tag is set up it's better to push MCPs"). One main action: Claude's own dialog with this site's address
// filled in. Every other app, its steps and "Check connection" are the AI apps room's, one link away — not copied
// here. The decisions are in internals/connect-ai.js; this file reads /api/tokens and draws. Green only for done,
// and done only on a live connected app (voice.md: green = a real win, nothing decorative).

const browserStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

const appsHref = (ws) => `#/connected-apps?ws=${encodeURIComponent(ws ?? '')}`;

/** The card itself. `connected`: true (a live connected app), false, or null (not read). `quiet`: the page's filled
 *  button is another one (Install's Copy, until the site is sending), so this card's stays outlined. */
export function ConnectAiCard({ connected, onDismiss, quiet = false, siteName = null, sx, ws }) {
  const site = siteName || 'this site';
  return (
    <Card variant="outlined" component="section" aria-labelledby="connect-ai-h" sx={{ p: { xs: 2, sm: 3 }, ...sx }}>
      <Typography id="connect-ai-h" component="h3" variant="h6">
        Connect your AI
      </Typography>
      {connected === true ? (
        <Stack direction="row" spacing={1} sx={{ alignItems: 'center', mt: 1 }}>
          <CheckCircleRoundedIcon fontSize="small" sx={{ color: SEVERITIES.win.ink }} />
          <Typography variant="body2">
            An AI app is connected to this workspace.{' '}
            <Link href={appsHref(ws)}>See AI apps</Link>
          </Typography>
        </Stack>
      ) : (
        <>
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: 640 }}>
            {connectLead(site)}
          </Typography>
          <Stack direction="row" sx={{ gap: 1, mt: 2, flexWrap: 'wrap', alignItems: 'center', '& > .MuiButton-root': { width: { xs: '100%', sm: 'auto' } } }}>
            <Button
              variant={quiet ? 'outlined' : 'contained'}
              color={quiet ? 'inherit' : 'primary'}
              size="small"
              component="a"
              href={claudeAddLink(ws, siteName ?? '')}
              target="_blank"
              rel="noopener noreferrer"
              endIcon={<OpenInNewRoundedIcon />}
            >
              {S.addToClaude}
            </Button>
            <Button variant="outlined" size="small" color="inherit" component="a" href={appsHref(ws)}>
              {S.otherApps}
            </Button>
            <Button color="inherit" size="small" onClick={onDismiss}>
              Not now
            </Button>
          </Stack>
          <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>
            {S.addToClaudeHow}
          </Typography>
          <Typography variant="body2" sx={{ fontWeight: 600, mt: 2.5, mb: 0.75 }}>
            {S.firstQuestion}
          </Typography>
          <Copyable text={firstQuestion(site)} wrap />
        </>
      )}
    </Card>
  );
}

ConnectAiCard.propTypes = { connected: PropTypes.bool, onDismiss: PropTypes.func, quiet: PropTypes.bool, siteName: PropTypes.string, sx: PropTypes.object, ws: PropTypes.string };

/**
 * The step for one workspace: reads whether an app is connected, and again each time the tab comes back into view (the
 * owner returns from Claude), so the tick shows without a reload. "Not now" puts it away in this browser.
 * `onOpen(true)` while the card stands with its main button, so the step above keeps only one filled button.
 */
export default function SetupConnectAi({ ws, siteName = null, sx, onOpen = null, quiet = false }) {
  const [connected, setConnected] = React.useState(null);
  const [dismissed, setDismissed] = React.useState(() => readAiStepDismissed(ws, browserStorage()));
  React.useEffect(() => {
    let live = true;
    const read = () => {
      if (ws) connectCall(`/api/tokens?ws=${ws}`).then((res) => live && setConnected(aiConnected(res)));
    };
    const again = () => {
      if (document.visibilityState === 'visible') read();
    };
    setConnected(null);
    setDismissed(readAiStepDismissed(ws, browserStorage()));
    read();
    document.addEventListener('visibilitychange', again);
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', again);
    };
  }, [ws]);
  const shown = Boolean(ws) && !(dismissed && connected !== true);
  const open = shown && connected !== true;
  React.useEffect(() => {
    onOpen?.(open);
    return () => onOpen?.(false);
  }, [open, onOpen]);
  if (!shown) return null;
  const dismiss = () => {
    rememberAiStepDismissed(ws, browserStorage());
    setDismissed(true);
  };
  return <ConnectAiCard connected={connected} onDismiss={dismiss} quiet={quiet} siteName={siteName} sx={sx} ws={ws} />;
}

SetupConnectAi.propTypes = { onOpen: PropTypes.func, quiet: PropTypes.bool, siteName: PropTypes.string, sx: PropTypes.object, ws: PropTypes.string };
