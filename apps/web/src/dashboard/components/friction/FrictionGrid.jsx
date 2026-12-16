import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Grid from '@mui/material/Grid';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../../internals/components/Copyright';
import { useLiveJson } from '../../internals/useLiveJson';
import { useReducedMotion } from '../../internals/reduced-motion';
import { windowReady } from '../../internals/data/calendar';
import { PREVIEW_ROWS, headLine, kindOf, nothingArrived, rangeText, reach, rowsFor } from '../../internals/frictionPage';
import FrictionReach from './FrictionReach';
import FrictionList from './FrictionList';
import FrictionTrend from './FrictionTrend';
import OutboundCard from './OutboundCard';
import TooSlowCard from '../TooSlowCard';
import { tooSlowLine } from '../../internals/analyticsModel';
import { ROOMS } from '../../../../../../packages/db/src/owner-words';

/**
 * FRICTION, REDESIGNED (app audit 2026-09-30, 03-fix/friction). One job: the pages
 * where people clicked something that did nothing, or clicked one spot again and
 * again, most visits hit first, and a way to watch one of those visits at the
 * moment it happened. One read, GET /friction (friction-sql.mjs), made once the
 * site's first day is known; every number and sentence comes from
 * internals/frictionPage.js. No colour here means good or bad: nothing on this
 * page is proven broken.
 */

function Loading() {
  const animation = useReducedMotion() ? false : 'wave';
  const bar = (width, height = 16, sx = {}) => <Skeleton animation={animation} variant="rounded" width={width} height={height} sx={sx} />;
  return (
    <Box role="status" aria-busy="true" aria-label="Loading stuck spots" sx={{ mt: 2 }}>
      {bar('60%', 22)}
      {bar('80%', 16, { mt: 1.25 })}
      <Grid container spacing={2} sx={{ mt: 2 }}>
        {[0, 1].map((i) => (
          <Grid key={i} size={{ xs: 12, md: 6 }}>
            <Skeleton animation={animation} variant="rounded" height={88} />
          </Grid>
        ))}
      </Grid>
      <Card variant="outlined" sx={{ mt: 2, p: 2 }}>
        {bar(220, 14)}
        {Array.from({ length: 6 }, (_, i) => (
          <Stack key={i} direction="row" spacing={2} sx={{ alignItems: 'center', py: 1.5, borderTop: 1, borderColor: 'divider', mt: i ? 0 : 1.5 }}>
            <Box sx={{ flex: 1 }}>
              {bar('50%', 14)}
              {bar('30%', 12, { mt: 1 })}
            </Box>
            <Box sx={{ width: { xs: 0, md: 320 }, display: { xs: 'none', md: 'block' } }}>{bar('25%', 14)}</Box>
            {bar(32, 20)}
            {bar(88, 30)}
          </Stack>
        ))}
      </Card>
    </Box>
  );
}

/**
 * Everything below the title, from the payload alone, so it renders the same in
 * a test (renderToStaticMarkup) as in the browser. `error` with `data` is a
 * refresh that failed: what we had stays on screen with one line above it.
 */
export function FrictionView({ ws, wsName, from, to, data, error, onRetry, kind, onKind, want, onMore, onNavigate }) {
  let body;
  if (!data && error) {
    body = (
      <Card variant="outlined" sx={{ mt: 2, p: 2 }}>
        <Typography variant="body2">We couldn’t load stuck spots for this period just now. Nothing you did caused it.</Typography>
        <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.5 }}>
          Try again
        </Button>
      </Card>
    );
  } else if (!data) {
    body = <Loading />;
  } else if (data.refused) {
    // CVL-582 S17c GATE 8 (review #1836 r3 HIGH 2): a range over an archived month brings its own sentence; any other
    // refusal (too big to count in time) says the time sentence (review #2052). Neither is "nothing has reached us".
    body = <TooSlowCard line={data.refused === 'archived' ? data.line : tooSlowLine(from, to)} read={data} sx={{ mt: 2 }} />;
  } else if (nothingArrived(data)) {
    // PR #358, kept: no data is not an all-clear.
    body = (
      <Stack spacing={1} sx={{ alignItems: 'flex-start', mt: 2 }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          Nothing has reached us from this site in this range, so there are no clicks to check.
        </Typography>
        {onNavigate && (
          <Button size="small" variant="outlined" onClick={() => onNavigate('install')}>
            Check the install
          </Button>
        )}
      </Stack>
    );
  } else {
    const r = reach(data, rangeText(from, to));
    body = (
      <>
        {error && (
          <Alert
            severity="info"
            variant="outlined"
            sx={{ mt: 2, alignItems: 'center' }}
            action={<Button size="small" onClick={onRetry}>Try again</Button>}
          >
            Couldn’t refresh. Showing what we had at {data.at}.
          </Alert>
        )}
        <FrictionReach data={data} reach={r} kind={kind} onKind={onKind} />
        {!r.clean && <FrictionList ws={ws} list={data.list} kind={kind} onKind={onKind} want={want} onMore={onMore} />}
        <FrictionTrend daily={data.daily} from={from} to={to} />
        {/* Carried until Analytics shows outbound clicks (brief remove[7]). */}
        <OutboundCard outbound={data.outbound ?? []} />
      </>
    );
  }
  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.25, overflowWrap: 'anywhere' }}>
        {ROOMS.friction.heading} — {wsName}
      </Typography>
      <Typography variant="body2" component="p" sx={{ color: 'text.secondary', m: 0 }}>
        {ROOMS.friction.subtitle}
      </Typography>
      <Typography variant="caption" component="p" sx={{ color: 'text.secondary', m: 0 }}>
        {headLine({ from, to, data })}
      </Typography>
      {body}
    </Box>
  );
}

FrictionView.propTypes = {
  data: PropTypes.object,
  error: PropTypes.bool,
  from: PropTypes.string,
  kind: PropTypes.oneOf(['dead_click', 'rageclick']),
  onKind: PropTypes.func,
  onMore: PropTypes.func,
  onNavigate: PropTypes.func,
  onRetry: PropTypes.func,
  to: PropTypes.string,
  want: PropTypes.number,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};

export default function FrictionGrid({ ws, wsName, cal, rangeKey, custom, params, onNavigate, rosterStatus }) {
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  // One read, once the window is the site's own (calendar.js windowReady):
  // the first open used to read a stand-in window first, then the real one.
  const ready = windowReady(cal, rosterStatus);
  const kind = kindOf(params?.event);
  const base = `${ws}|${from}|${to}`;
  const [want, setWant] = React.useState(PREVIEW_ROWS);
  React.useEffect(() => setWant(PREVIEW_ROWS), [base, kind]);
  const rows = rowsFor(want);
  const url = ready
    ? `/friction?ws=${ws}&from=${from}&to=${to}${kind ? `&event=${kind}` : ''}${rows > rowsFor(0) ? `&limit=${rows}` : ''}`
    : null;
  const { data, error, retry } = useLiveJson(url);
  // A filter or "Show more" reads again; what we had for the same window stays on
  // screen meanwhile instead of dropping back to the placeholder.
  const [kept, setKept] = React.useState(null);
  React.useEffect(() => {
    if (data) setKept({ base, data });
  }, [data, base]);
  const shown = data ?? (kept?.base === base ? kept.data : null);
  const onKind = (next) => onNavigate?.('friction', { ...(params ?? {}), event: next ?? undefined });
  return (
    <>
      <FrictionView
        ws={ws}
        wsName={wsName}
        from={from}
        to={to}
        data={shown}
        error={error}
        onRetry={retry}
        kind={kind}
        onKind={onKind}
        want={want}
        onMore={setWant}
        onNavigate={onNavigate}
      />
      <Copyright sx={{ my: 4 }} />
    </>
  );
}

FrictionGrid.propTypes = {
  cal: PropTypes.object.isRequired,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onNavigate: PropTypes.func,
  params: PropTypes.object,
  rangeKey: PropTypes.string,
  rosterStatus: PropTypes.string,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
