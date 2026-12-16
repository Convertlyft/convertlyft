import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import { SEVERITIES } from '../internals/severity';
import { connectCall } from '../internals/connect-call';
import { signOut } from '../internals/auth';
import { headerCaption, lineFirst, pageVerdict, refusal } from '../internals/install-page';
import { otherWays, pushOutcome } from '../internals/install-ways';
import { useInstallVerify } from '../internals/useInstallVerify';
import { useConnectRead } from '../internals/useConnectRead';
import InstallLine from './install/InstallLine';
import InstallRefused from './install/InstallRefused';
import InstallStatus from './install/InstallStatus';
import InstallWays, { InstallLead } from './install/InstallWays';
import SetupConnectAi from './setup/SetupConnectAi';

/** C26: a revisit inside this long sends no read; after it, the kept answer shows while it reads again. */
const INSTALL_FRESH_MS = 60_000;

// INSTALL — the make-or-break minute, redesigned (app audit 2026-09-30,
// 01-first-day/install). It puts the site's one line on the owner's site, then
// says from the events that ACTUALLY ARRIVED (/install-verify), not from a
// test, whether it is sending — on load, with nothing to press.
//
// THE ORDER OF THE OTHER WAYS IS THE SERVER'S. `detect` reads the site and says
// which way works for THIS site; re-deciding it here is how the page would
// start disagreeing with the reading it just showed.
//
// NOTHING HERE CLAIMS AN INSTALL WORKS FROM THE CHECK. The check proves the
// line is on the homepage with this key and that we accept the key; its test
// is dropped on purpose. Arrivals are the verdict, and the check's result is a
// footnote under it.

/** One clock for every "ago" on the page, moving on by itself. */
function useNow(every = 30_000) {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(t);
  }, [every]);
  return now;
}

export default function InstallGrid({ ws, wsName, onNavigate }) {
  const [check, setCheck] = React.useState(null);
  const [checkRefused, setCheckRefused] = React.useState(false);
  const [checkFailed, setCheckFailed] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [serviceDown, setServiceDown] = React.useState(false);
  const [push, setPush] = React.useState(null);
  const [pushing, setPushing] = React.useState(false);
  const [attempt, setAttempt] = React.useState(0);
  const verify = useInstallVerify(ws);
  // C26: the line to paste and the site check read through the shared cache, so a revisit paints what it
  // already had and reads again behind it. Detect is kept apart from tag: it reads the customer's own homepage
  // and can take seconds, and the line to paste must not wait on it.
  const tagRead = useConnectRead(ws ? `/connect/install/tag?ws=${ws}` : null, { freshMs: INSTALL_FRESH_MS });
  const detectRead = useConnectRead(ws ? `/connect/install/detect?ws=${ws}` : null, { freshMs: INSTALL_FRESH_MS });
  const tagRes = tagRead.res;
  const detectRes = detectRead.res;
  const now = useNow();

  React.useEffect(() => {
    setCheck(null);
    setCheckRefused(false);
    setCheckFailed(false);
    setServiceDown(false);
    setPush(null);
  }, [ws, attempt]);

  const runCheck = async () => {
    setBusy(true);
    setCheckRefused(false);
    setCheckFailed(false);
    const res = await connectCall('/connect/install/check', { method: 'POST', body: { ws } });
    setBusy(false);
    if (res.status === 200) setCheck(res.body);
    else if (res.status === 401 || res.status === 403) setCheckRefused(true);
    else if (res.status === 0) setServiceDown(true);
    else setCheckFailed(true);
  };

  // The same call the Connections page makes, run here so the owner never has
  // to find a second button with a second name for one action.
  const runPush = async () => {
    setPushing(true);
    setPush(null);
    const res = await connectCall('/connect/github/push', { method: 'POST', body: { ws } });
    setPushing(false);
    if (res.status === 0) setServiceDown(true);
    else setPush(pushOutcome(res.status, res.body));
  };

  const tag = tagRes?.status === 200 ? tagRes.body : null;
  const detect = detectRes?.status === 200 ? detectRes.body : null;
  const refused = refusal(tagRes?.status ?? null, wsName);
  const verdict = pageVerdict({ verify: verify.data, verifyError: verify.error, detect });
  const caption = headerCaption(verdict);
  const { lead } = otherWays(detect);
  const ctx = { tag, detect, push, pushing, onPush: runPush, onNavigate };

  const status = (
    <InstallStatus
      key="status"
      tag={tag}
      detect={detect}
      detectDone={detectRes !== null}
      verify={verify.data}
      verifyError={verify.error}
      check={check}
      checkRefused={checkRefused}
      checkFailed={checkFailed}
      busy={busy}
      now={now}
      onCheck={runCheck}
      onNavigate={onNavigate}
    />
  );
  const line = <InstallLine key="line" tag={tag} detect={detect} verdict={verdict} pending={tagRes === null} wsName={wsName} />;
  const leadCard = lead ? <InstallLead key={`lead-${ws}`} id={lead} {...ctx} /> : null;

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Box sx={{ mb: 2 }}>
        <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>
          Install — {wsName}
        </Typography>
        {!refused && caption.text && (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>
            {caption.text}
            {caption.setupLink && (
              <>
                {' '}
                <Link component="button" type="button" variant="caption" onClick={() => onNavigate?.('setup')}>
                  Go through setup one step at a time
                </Link>
                .
              </>
            )}
          </Typography>
        )}
      </Box>

      {(serviceDown || tagRes?.status === 0) && (
        <Card variant="outlined" sx={{ mb: 2, borderColor: SEVERITIES.warn.ink }}>
          <CardContent>
            <Typography variant="body2" sx={{ color: SEVERITIES.warn.ink }}>
              The connect service isn&apos;t answering, so we cannot read your site or check the tag
              right now. The line to paste is unchanged either way.
            </Typography>
          </CardContent>
        </Card>
      )}

      {refused ? (
        <InstallRefused
          refusal={refused}
          onSignIn={() => signOut().finally(() => window.location.reload())}
          onRetry={() => {
            tagRead.retry();
            detectRead.retry();
            setAttempt((n) => n + 1);
          }}
        />
      ) : (
        <Stack spacing={2}>
          {lineFirst(verdict) ? [leadCard, line, status] : [status, leadCard, line]}
          <InstallWays key={`ways-${ws}`} verdict={verdict} {...ctx} />
          <SetupConnectAi ws={ws} siteName={wsName} quiet={verdict !== 'sending'} />
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>
            The line records what people do on your pages. It never reads what they type into forms.
          </Typography>
        </Stack>
      )}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

InstallGrid.propTypes = {
  onNavigate: PropTypes.func,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
