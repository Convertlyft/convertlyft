import * as React from 'react';
import PropTypes from 'prop-types';
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../../internals/components/Copyright';
import { StageSkeleton } from '../../internals/components/Skeletons';
import { useLiveJson } from '../../internals/useLiveJson';
import { buildTimeline, parseChunks } from '../../internals/replay-frames';
import { playerEmptyLine } from '../../internals/replay-room';
import { isRecRecording, recHasPage } from '../../internals/rec-player-view';
import { playSigned } from '../../internals/rec-signed';
import { findingContext, missingCopy } from '../../internals/replay-view';
import ReplayContext from './ReplayContext';
import ReplayMissing from './ReplayMissing';
import ReplayPlayer from './ReplayPlayer';
import RecPlayer from './RecPlayer';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

/**
 * REPLAYS, REDESIGNED (app audit 2026-09-30, 04-understand/replays, critic round
 * 2 passed). The page has one job: play back one recorded visit from the moment
 * a finding, a visit or a Friction row points at, so the owner can see for
 * themselves whether the problem is real. So with `?session=` it is the player
 * and nothing else — no list of strangers' visits under it, no date picker
 * (Dashboard.jsx makes it dateless), no /replays read. Opened from a finding
 * (`?finding=`), the finding sits above it with its other recordings.
 *
 * Reads: /replay (the recording; its status decides a bad link from a failed
 * load), /session (the visit's steps: the problems, the words, who it was),
 * /flags (whether recording is on, for the missing and outline sentences) and,
 * with a finding, /insights (What to do's own read). Nothing new on the server.
 */

/** In-app moves since the app loaded: Back returns through history only when there is some of ours. */
let moves = 0;
if (typeof window !== 'undefined') window.addEventListener('hashchange', () => { moves += 1; });

export function ReplaysFooter({ onNavigate }) {
  return (
    <Box sx={{ display: 'flex', flexDirection: { xs: 'column', sm: 'row' }, alignItems: { xs: 'stretch', sm: 'center' }, justifyContent: 'space-between', gap: 1.5, py: 0.5 }}>
      <Typography variant="body2" sx={{ color: 'text.secondary' }}>
        Looking for another visit? Sessions lists every visit and marks the ones with a replay.
      </Typography>
      <Button size="small" variant="outlined" onClick={() => onNavigate?.('sessions')} sx={{ flexShrink: 0, minHeight: { xs: 44, sm: 0 } }}>
        Open Sessions
      </Button>
    </Box>
  );
}
ReplaysFooter.propTypes = { onNavigate: PropTypes.func };

/** /replay with its status: 400 is a bad link, anything else not 200 a failed load (0 = no answer). */
function useRecording(ws, sessionId, attempt) {
  const [rec, setRec] = React.useState({ status: null, body: null });
  React.useEffect(() => {
    let cancelled = false;
    setRec({ status: null, body: null });
    (async () => {
      try {
        const path = `/replay?ws=${ws}&id=${encodeURIComponent(sessionId)}`;
        // CVL-582 S18: links when the server has them for this site; the bytes, as before, when not or when they fail.
        let res = await fetch(`${path}&links=1`);
        let body = res.ok ? await res.json() : null;
        if (body?.signed) {
          try {
            body = await playSigned(body, { ws });
          } catch {
            res = await fetch(path);
            body = res.ok ? await res.json() : null;
          }
        }
        if (!cancelled) setRec({ status: body?.error ? 502 : res.status, body });
      } catch {
        if (!cancelled) setRec({ status: 0, body: null });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [ws, sessionId, attempt]);
  return rec;
}

export default function ReplayRoom({ ws, wsName, params, onNavigate }) {
  const sessionId = params.session;
  const { at, finding } = params;
  const [attempt, setAttempt] = React.useState(0);
  const rec = useRecording(ws, sessionId, attempt);
  const steps = useLiveJson(`/session?ws=${ws}&id=${encodeURIComponent(sessionId)}`);
  const flags = useLiveJson(`/flags?ws=${ws}`);
  const insights = useLiveJson(finding ? `/insights?ws=${ws}` : null);
  const ctx = finding ? findingContext(insights.data, finding, sessionId) : null;
  const timeline = React.useMemo(() => {
    if (!rec.body) return null;
    return buildTimeline(parseChunks((rec.body.chunks ?? []).map((payload, seq) => ({ seq, payload }))));
  }, [rec.body]);

  // A recording opened from low on another page starts at the top of this one.
  React.useEffect(() => {
    document.querySelector('main')?.scrollTo?.({ top: 0 });
  }, [sessionId]);

  const back = () => {
    if (finding) onNavigate?.('insights', { focus: finding });
    else if (moves > 0) window.history.back();
    else onNavigate?.('sessions');
  };
  const settled = (r) => r.data != null || r.error;

  let body;
  if (rec.status == null) body = <StageSkeleton height={470} />;
  else if (rec.status !== 200) {
    body = <ReplayMissing copy={missingCopy({ status: rec.status })} sessionId={sessionId} onRetry={() => setAttempt((n) => n + 1)} onNavigate={onNavigate} />;
  } else if (isRecRecording(rec.body) && recHasPage(rec.body.uploads)) {
    // E6: a /rec.js recording plays in the new, sandboxed player; old recordings keep the old one.
    body = <RecPlayer ws={ws} sessionId={sessionId} uploads={rec.body.uploads} at={at} assetToken={rec.body.assetToken ?? undefined} missingStylesheets={rec.body.meta?.missing_stylesheets ?? 0} />;
  } else if (!timeline?.events.length) {
    // CVL-473: a /rec.js recording whose uploads hold no page says so, not a blank stage at 0:00.
    if (rec.body?.meta || isRecRecording(rec.body)) {
      body = (
        <Card variant="outlined"><CardContent><Typography variant="body2" sx={{ color: 'text.secondary' }}>{playerEmptyLine(rec.body)}</Typography></CardContent></Card>
      );
    } else if (!settled(steps) || !settled(flags)) body = <StageSkeleton height={240} />;
    else {
      const copy = missingCopy({ status: 200, flags: flags.data, session: steps.data?.session, wsName });
      body = <ReplayMissing copy={copy} sessionId={sessionId} steps={steps.data} onNavigate={onNavigate} />;
    }
  } else {
    body = (
      <ReplayPlayer
        sessionId={sessionId}
        timeline={timeline}
        meta={rec.body.meta}
        chunksRead={(rec.body.chunks ?? []).length}
        steps={steps}
        flags={flags.data}
        at={at}
        onNavigate={onNavigate}
      />
    );
  }

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6">{ROOMS.sessions.menu} — {wsName}</Typography>
      <Button size="small" color="inherit" startIcon={<ChevronLeftRoundedIcon />} onClick={back} sx={{ ml: -0.75, mt: 0.25, mb: 2 }}>
        {finding ? 'Back to What to do' : 'Back'}
      </Button>
      <Stack spacing={2}>
        {ctx && <ReplayContext ctx={ctx} onStep={(id) => onNavigate?.('replays', { session: id, ...(at ? { at } : {}), finding })} />}
        {body}
        <ReplaysFooter onNavigate={onNavigate} />
      </Stack>
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

ReplayRoom.propTypes = {
  onNavigate: PropTypes.func,
  params: PropTypes.object.isRequired,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
