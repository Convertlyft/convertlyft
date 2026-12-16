import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Divider from '@mui/material/Divider';
import IconButton from '@mui/material/IconButton';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import ToggleButton from '@mui/material/ToggleButton';
import ToggleButtonGroup from '@mui/material/ToggleButtonGroup';
import Typography from '@mui/material/Typography';
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import ChevronRightRoundedIcon from '@mui/icons-material/ChevronRightRounded';
import PlayArrowRoundedIcon from '@mui/icons-material/PlayArrowRounded';
import { fullNumber } from '../../internals/homeFormat';
import { SEVERITIES } from '../../internals/severity';
import { TimelineSkeleton } from '../../internals/components/Skeletons';
import { visitFacts, visitGroups, visitOutcome, visitSpan } from '../../internals/visitSteps';
import VisitSteps from './VisitSteps';

// THE VISIT PANE (Sessions redesign, brief changes 4–5): beside the list on a
// computer, a full-screen sheet on a phone. It opens at the top — the span, the
// facts, what the visit reached and its problems with "Jump to it", then Watch
// replay — and steps through the list with ‹ 12 of 50 ›. Watch replay reads
// /session's own hasReplay, so a visit opened from any link keeps it (fix batch
// m3–4, PR8, kept).

// C26: the last few visits opened, kept for this page's life, so going back to Sessions paints the open visit at
// once and reads it again behind it. Capped: a /session answer carries the whole visit.
const KEPT_VISITS = 5;
const lastVisits = new Map();
const keepVisit = (key, value) => {
  lastVisits.delete(key);
  lastVisits.set(key, value);
  while (lastVisits.size > KEPT_VISITS) lastVisits.delete(lastVisits.keys().next().value);
};

/** One /session read per visit; `retry` reads it again. status: loading | ok | missing | failed. */
function useVisit(ws, id) {
  const [state, setState] = React.useState(() => lastVisits.get(`${ws}|${id}`) ?? { id: null, status: 'loading', data: null });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!id) return undefined;
    let cancelled = false;
    const kept = lastVisits.get(`${ws}|${id}`);
    setState(kept ?? { id, status: 'loading', data: null });
    (async () => {
      let status = 'failed';
      let data = null;
      try {
        const res = await fetch(`/session?ws=${ws}&id=${encodeURIComponent(id)}`);
        // A link that is not a visit id at all is a 400: the same "not found" as an unknown id.
        if (res.status === 400) status = 'missing';
        else if (res.ok) {
          data = await res.json();
          status = data && !data.error ? (data.session ? 'ok' : 'missing') : 'failed';
        }
      } catch {
        status = 'failed';
      }
      if (status === 'ok') keepVisit(`${ws}|${id}`, { id, status, data });
      if (!cancelled) setState({ id, status, data });
    })();
    return () => {
      cancelled = true;
    };
  }, [ws, id, attempt]);
  const retry = React.useCallback(() => setAttempt((n) => n + 1), []);
  return { ...(state.id === id ? state : { status: 'loading', data: null }), retry };
}

function Outcome({ dot, strong, text, action, onAction }) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'baseline', flexWrap: 'wrap' }}>
      {dot && <Box aria-hidden sx={{ width: 8, height: 8, borderRadius: '50%', bgcolor: dot, flexShrink: 0, alignSelf: 'center' }} />}
      {strong && <Typography variant="body2" sx={{ fontWeight: 600 }}>{strong}</Typography>}
      {text && <Typography variant="body2">{text}</Typography>}
      {action && <Button size="small" onClick={onAction} sx={{ py: 0 }}>{action}</Button>}
    </Stack>
  );
}

Outcome.propTypes = { action: PropTypes.string, dot: PropTypes.string, onAction: PropTypes.func, strong: PropTypes.string, text: PropTypes.string };

export function Stepper({ position, onPrev, onNext }) {
  if (!position) return null;
  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: 'center', flexShrink: 0 }}>
      <IconButton size="small" aria-label="Previous visit" disabled={position.index === 0} onClick={onPrev}><ChevronLeftRoundedIcon fontSize="small" /></IconButton>
      <Typography variant="body2" sx={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>
        {fullNumber(position.index + 1)} of {fullNumber(position.total)}
      </Typography>
      <IconButton size="small" aria-label="Next visit" disabled={!position.hasNext} onClick={onNext}><ChevronRightRoundedIcon fontSize="small" /></IconButton>
    </Stack>
  );
}

Stepper.propTypes = { onNext: PropTypes.func, onPrev: PropTypes.func, position: PropTypes.object };

export default function VisitPane({ ws, sessionId, saleKeys, site, position, onPrev, onNext, onWatch, onNewest, narrow, showStepper = true }) {
  const { status, data, retry } = useVisit(ws, sessionId);
  const [mode, setMode] = React.useState('key');
  const [flash, setFlash] = React.useState(null);
  // A new visit opens at the top, never mid-timeline (brief change 5): the page
  // keys this pane by the visit, so its scroll and its toggle start fresh.
  const top = React.useRef(null);
  React.useEffect(() => {
    if (flash == null) return undefined;
    const t = setTimeout(() => setFlash(null), 2000);
    return () => clearTimeout(t);
  }, [flash]);

  const jump = (index) => {
    setFlash(index);
    requestAnimationFrame(() => {
      top.current?.parentElement?.querySelector(`[data-step="${index}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };

  const head = (
    <Stack direction="row" spacing={1} sx={{ alignItems: 'center', justifyContent: 'space-between' }}>
      <Typography variant="subtitle1" component="h3" sx={{ fontWeight: 600 }}>
        {status === 'ok' ? visitSpan(data.session) : <Skeleton width={180} />}
      </Typography>
      {showStepper && <Stepper position={position} onPrev={onPrev} onNext={onNext} />}
    </Stack>
  );

  let body;
  if (status === 'loading') {
    body = (
      <Box aria-busy="true" sx={{ mt: 1 }}>
        <Skeleton width="70%" />
        <Box sx={{ mt: 2 }}><TimelineSkeleton rows={8} /></Box>
      </Box>
    );
  } else if (status === 'missing') {
    body = (
      <Stack spacing={1.5} sx={{ mt: 1, alignItems: 'flex-start' }}>
        <Typography variant="subtitle1" component="h3">We can’t find this visit</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          There is no visit with this link on {site}. It may belong to one of your other sites.
        </Typography>
        <Button variant="outlined" size="small" onClick={onNewest}>Show the newest visit</Button>
      </Stack>
    );
  } else if (status === 'failed') {
    body = (
      <Stack spacing={1.5} sx={{ mt: 1, alignItems: 'flex-start' }}>
        <Typography variant="body2">We couldn’t load this visit just now. Nothing you did caused it.</Typography>
        <Button variant="outlined" size="small" onClick={retry}>Try again</Button>
      </Stack>
    );
  } else {
    const s = data.session;
    const events = data.events ?? [];
    const out = visitOutcome(events, { converted: Boolean(s.converted), saleKeys });
    const groups = visitGroups(events, { mode, saleKeys, startedAt: s.started_at });
    body = (
      <>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }}>{visitFacts(s)}</Typography>
        <Stack spacing={1} sx={{ my: 2 }}>
          {s.converted && <Outcome dot={SEVERITIES.win.ink} strong="Sale or lead" text={out.sale?.text} />}
          {out.dead && (
            <Outcome dot={SEVERITIES.warn.ink} strong={out.dead.n === 1 ? '1 click did nothing' : `${out.dead.n} clicks did nothing`} action={out.dead.n === 1 ? 'Jump to it' : 'Jump to the first'} onAction={() => jump(out.dead.index)} />
          )}
          {out.errors && (
            <Outcome dot={SEVERITIES.broken.ink} strong={out.errors.n === 1 ? '1 page error' : `${out.errors.n} page errors`} action={out.errors.n === 1 ? 'Jump to it' : 'Jump to the first'} onAction={() => jump(out.errors.index)} />
          )}
          {out.furthest && <Typography variant="body2">{out.furthest}</Typography>}
        </Stack>
        {/* From /session itself, so a visit opened from a link keeps it (fix batch m3–4, PR8). */}
        {data?.hasReplay ? (
          <Button variant="contained" size="small" startIcon={<PlayArrowRoundedIcon />} onClick={() => onWatch(sessionId)} fullWidth={narrow}>
            Watch replay
          </Button>
        ) : (
          <Typography variant="caption" sx={{ color: 'text.secondary' }}>No replay for this visit.</Typography>
        )}
        <Divider sx={{ my: 2 }} />
        <ToggleButtonGroup size="small" exclusive value={mode} onChange={(_, v) => v && setMode(v)} aria-label="Which steps to show" sx={{ mb: 2 }}>
          <ToggleButton value="key">Key steps</ToggleButton>
          <ToggleButton value="all">Everything recorded ({events.length})</ToggleButton>
        </ToggleButtonGroup>
        {events.length === 0 ? (
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>No steps were recorded for this visit.</Typography>
        ) : (
          <>
            <VisitSteps groups={groups} flash={flash} narrow={narrow} />
            <Typography variant="caption" component="p" sx={{ color: 'text.secondary', mt: 2 }}>
              Last step at {events[events.length - 1].t}.
            </Typography>
          </>
        )}
      </>
    );
  }
  return (
    <Box aria-label="The open visit" component="section">
      <Box ref={top} />
      {(status === 'ok' || status === 'loading') && head}
      {body}
    </Box>
  );
}

VisitPane.propTypes = {
  narrow: PropTypes.bool,
  onNewest: PropTypes.func.isRequired,
  onNext: PropTypes.func,
  onPrev: PropTypes.func,
  onWatch: PropTypes.func.isRequired,
  position: PropTypes.object,
  saleKeys: PropTypes.arrayOf(PropTypes.string).isRequired,
  sessionId: PropTypes.string.isRequired,
  showStepper: PropTypes.bool,
  site: PropTypes.string,
  ws: PropTypes.string.isRequired,
};
