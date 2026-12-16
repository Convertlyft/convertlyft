import * as React from 'react';
import PropTypes from 'prop-types';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import { CONNECT_BASE } from '../../internals/channels-logic';
import { connectCall } from '../../internals/connect-call';
import { useLiveJson } from '../../internals/useLiveJson';
import { siteClock } from '../../internals/reportZone';
import { KEEP_OUT_DISMISSED, keepOutBanner } from '../../internals/keepOut';
import { KEEP_OUT as W } from '../../../../../../packages/db/src/owner-words';

const stored = (key) => { try { return localStorage.getItem(key) === '1'; } catch { return false; } };
const store = (key) => { try { localStorage.setItem(key, '1'); } catch { /* blocked: asks again next time */ } };

/**
 * CVL-388 "keep your own visits out" (internals/keepOut.js). Asks once per browser; one tap mints the signed
 * device-mark link and opens it on the site in a new tab (the tab is opened inside the tap, so no popup blocker
 * eats it). Whether it took is ingest's answer (lastSeenAt), read again when the owner comes back to this tab.
 */
export default function KeepOutBanner({ ws, mayMark }) {
  const [dismissed, setDismissed] = React.useState(() => stored(KEEP_OUT_DISMISSED(ws)));
  const [minted, setMinted] = React.useState(null);
  const [failed, setFailed] = React.useState(false);
  const [version, setVersion] = React.useState(0);
  const url = `${CONNECT_BASE}/connect/errors/device-marks?ws=${ws}`;
  const { data } = useLiveJson(mayMark ? url : null, { reread: version });
  React.useEffect(() => {
    if (!minted) return undefined;
    const again = () => setVersion((v) => v + 1);
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
  }, [minted]);

  const shown = keepOutBanner({ marks: Array.isArray(data?.marks) ? data.marks : [], mayMark, dismissed, minted });
  if (!shown) return null;

  const notNow = () => { store(KEEP_OUT_DISMISSED(ws)); setDismissed(true); };
  const mark = async () => {
    const tab = window.open('', '_blank');
    if (tab) tab.opener = null;
    const res = await connectCall('/connect/errors/device-marks', { method: 'POST', body: { ws, label: '' } });
    if (res.status === 200 && res.body?.link && res.body?.mark?.id) {
      if (tab) tab.location.href = res.body.link;
      else window.open(res.body.link, '_blank', 'noopener');
      store(KEEP_OUT_DISMISSED(ws));
      setDismissed(true);
      setMinted(res.body.mark.id);
      setVersion((v) => v + 1);
      return;
    }
    tab?.close();
    setFailed(true);
  };
  const undo = async () => {
    await connectCall(`/connect/errors/device-marks?ws=${ws}&id=${shown.id}`, { method: 'DELETE' });
    setMinted(null);
    setVersion((v) => v + 1);
  };

  return (
    <Card variant="outlined" component="section" role="status" aria-label={W.title}>
      <CardContent>
        {shown.kind === 'ask' ? (
          <>
            <Typography component="h2" variant="subtitle1" sx={{ fontWeight: 600 }}>{W.ask}</Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5, maxWidth: 560 }}>{W.why}</Typography>
            {failed ? <Typography variant="body2" role="alert" sx={{ mt: 1 }}>{W.failed}</Typography> : null}
            <Stack direction="row" sx={{ gap: 1, mt: 1.5, flexWrap: 'wrap' }}>
              <Button variant="contained" size="small" onClick={mark}>{W.markThis}</Button>
              <Button color="inherit" size="small" onClick={notNow}>{W.notNow}</Button>
            </Stack>
          </>
        ) : shown.kind === 'waiting' ? (
          <Typography variant="body2">{W.waiting}</Typography>
        ) : (
          <Stack direction="row" sx={{ gap: 1, alignItems: 'center', flexWrap: 'wrap' }}>
            <Typography variant="body2">{`${W.kept} · ${W.lastSeen} ${siteClock(shown.lastSeen)}`}</Typography>
            <Button size="small" onClick={undo}>{W.undo}</Button>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
}
KeepOutBanner.propTypes = { ws: PropTypes.string.isRequired, mayMark: PropTypes.bool };
