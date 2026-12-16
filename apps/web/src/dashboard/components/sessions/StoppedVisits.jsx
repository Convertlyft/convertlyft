import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Dialog from '@mui/material/Dialog';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { useTheme } from '@mui/material/styles';
import ChevronLeftRoundedIcon from '@mui/icons-material/ChevronLeftRounded';
import { windowReady } from '../../internals/data/calendar';
import { useLiveJson } from '../../internals/useLiveJson';
import { stoppedCount, stoppedCountUrl, stoppedHeader, stoppedTitle, stoppedUrl, unreadLine } from '../../internals/stoppedVisits';
import AnswerBanner from '../../blocks/AnswerBanner';
import SessionsList from './SessionsList';
import { SessionsError, SessionsSkeleton } from './SessionsStates';
import VisitPane from './VisitPane';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

// CVL-889 S5 — VISITS OPENED ON A FUNNEL STEP'S "WHO STOPPED HERE?" (internals/stoppedVisits.js). The step pair in
// words, the count from the Funnels page's own /funnel read (or Funnels' reason it has none), and the visits from
// /funnel-stopped, newest first, 50 at a time; a day that could not be read in time is named under the count.

/** The list's pages: the first from `first`, the rest read with the page's `next` and appended, with their unread days. */
function usePages(url, first) {
  const blank = { url, rows: [], unread: [], next: undefined, loading: false, error: false };
  const [state, setState] = React.useState(blank);
  const latest = React.useRef(url);
  latest.current = url;
  const cur = state.url === url ? state : blank;
  const next = cur.next === undefined ? (first?.next ?? null) : cur.next;
  const load = async () => {
    if (!next || cur.loading) return;
    setState({ ...cur, loading: true, error: false });
    try {
      const res = await fetch(`${url}&cursor=${encodeURIComponent(next)}`);
      if (!res.ok) throw new Error(String(res.status));
      const body = await res.json();
      if (latest.current === url) {
        setState({ url, rows: [...cur.rows, ...body.sessions], unread: [...cur.unread, ...body.unread], next: body.next ?? null, loading: false, error: false });
      }
    } catch {
      if (latest.current === url) setState({ ...cur, loading: false, error: true });
    }
  };
  return { rows: cur.rows, unread: cur.unread, next, loading: cur.loading, error: cur.error, load };
}

export default function StoppedVisits({ ws, wsName, cal, rangeKey, custom, params, stop, onNavigate, rosterStatus }) {
  const theme = useTheme();
  const wide = useMediaQuery(theme.breakpoints.up('lg'), { noSsr: true });
  const phone = useMediaQuery(theme.breakpoints.down('sm'), { noSsr: true });
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  const ready = windowReady(cal, rosterStatus);
  const count = stoppedCount(useLiveJson(ready ? stoppedCountUrl(ws, from, to, stop) : null).data, stop.at);
  const url = stoppedUrl(ws, from, to, stop);
  const { data: first, error, retry } = useLiveJson(ready ? url : null);
  const more = usePages(url, first);
  const rows = first ? [...first.sessions, ...more.rows] : [];
  const unreadDays = first ? [...first.unread, ...more.unread] : [];
  const unread = unreadLine(unreadDays);
  const complete = Boolean(first) && !more.next;

  const keep = { stop: params.stop, steps: params.steps, ...(params.fdevice ? { fdevice: params.fdevice } : {}) };
  const select = (id) => onNavigate('sessions', { ...keep, ...(id ? { session: id } : {}) });
  const watch = (id) => onNavigate('replays', { session: id });
  const shown = params?.session ?? null;
  const open = shown ?? (wide && rows.length ? rows[0].id : null);
  const index = rows.findIndex((r) => r.id === open);
  const position = index >= 0 ? { index, total: count?.n ?? rows.length, hasNext: index < rows.length - 1 } : null;
  const onNext = () => index < rows.length - 1 && select(rows[index + 1].id);
  const onPrev = () => index > 0 && select(rows[index - 1].id);
  const pane = (id, narrow) => (
    <VisitPane ws={ws} sessionId={id} saleKeys={first?.saleSteps ?? []} site={wsName} position={narrow ? null : position} onPrev={onPrev} onNext={onNext}
      onWatch={watch} onNewest={() => select(null)} narrow={narrow} showStepper={!narrow} />
  );

  let body;
  if (error) body = <SessionsError onRetry={retry} />;
  else if (!first) body = <SessionsSkeleton wide={wide} phone={phone} />;
  else if (complete && rows.length === 0) body = <Typography variant="body2" sx={{ color: 'text.secondary' }}>No visit stopped at this step on these days.</Typography>;
  else {
    const list = (
      <SessionsList
        rows={rows}
        selectedId={open}
        onSelect={select}
        onReplay={watch}
        header={stoppedHeader(rows.length, complete, unreadDays.length)}
        more={more}
        complete={complete}
        moreLabel="Show more"
        withYear={from.slice(0, 4) !== to.slice(0, 4)}
        phone={phone}
      />
    );
    body = wide ? (
      <Stack direction="row" spacing={2} sx={{ alignItems: 'flex-start' }}>
        <Box sx={{ width: 500, flexShrink: 0 }}>{list}</Box>
        {open && (
          <Card key={open} variant="outlined" sx={{ flex: 1, minWidth: 0, p: 2.5, position: 'sticky', top: 16, maxHeight: 'calc(100vh - 32px)', overflow: 'auto' }}>
            {pane(open, false)}
          </Card>
        )}
      </Stack>
    ) : list;
  }

  return (
    <Stack spacing={2} sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6">{ROOMS.sessions.heading} — {wsName}</Typography>
      <AnswerBanner>{stoppedTitle(stop)}</AnswerBanner>
      <Box>
        <Typography variant="body2">{count ? count.line : 'Counting…'}</Typography>
        <Link component="button" type="button" variant="caption" onClick={() => onNavigate('sessions', {})} sx={{ minHeight: 24 }}>
          Show all visits instead
        </Link>
      </Box>
      {unread && <Alert severity="info" icon={false}>{unread}</Alert>}
      {body}
      <Dialog fullScreen open={!wide && Boolean(shown)} onClose={() => select(null)} slotProps={{ paper: { 'aria-label': 'A visit' } }}>
        <Stack direction="row" sx={{ alignItems: 'center', px: 1, py: 0.5, borderBottom: '1px solid', borderColor: 'divider' }}>
          <Button color="inherit" startIcon={<ChevronLeftRoundedIcon />} onClick={() => select(null)}>Back to the list</Button>
        </Stack>
        {shown && <Box key={shown} sx={{ p: 2, overflow: 'auto' }}>{pane(shown, true)}</Box>}
      </Dialog>
    </Stack>
  );
}

StoppedVisits.propTypes = {
  cal: PropTypes.object.isRequired,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onNavigate: PropTypes.func.isRequired,
  params: PropTypes.object.isRequired,
  rangeKey: PropTypes.string,
  rosterStatus: PropTypes.string,
  stop: PropTypes.shape({ at: PropTypes.number, rows: PropTypes.array, device: PropTypes.string }).isRequired,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
