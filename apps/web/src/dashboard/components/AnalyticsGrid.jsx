import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import HealthSection from './HealthSection';
import HealthSkeleton from './HealthSkeleton';
import Copyright from '../internals/components/Copyright';
import { useLiveJson, LiveState } from '../internals/useLiveJson';
import { priorWindow } from '../internals/analyticsInsights';
import { isRefused, STALE_WORDS, tooSlowLine } from '../internals/analyticsModel';
import TooSlowCard from './TooSlowCard';
import { healthCaption } from '../internals/healthPage';
import { windowReady } from '../internals/data/calendar';
import { connectCall } from '../internals/connect-call';
import { todosChanged } from '../internals/todoCount';
import { todoTitle } from '../internals/todoView';
import { ROOMS } from '../../../../../packages/db/src/owner-words';

const TITLES = { analytics: ROOMS.analytics.heading, friction: ROOMS.friction.heading, health: ROOMS.health.heading };

export default function AnalyticsGrid({
  ws,
  wsName,
  cal,
  rangeKey,
  custom,
  onNavigate,
  onRangeChange,
  compare = false,
  variant = 'analytics',
  rosterStatus,
  workspaces = [],
  /** Site health: the page a link opened it on (a slow-page to-do's Show me), its row open and in view. */
  focusPath = null,
}) {
  const { start, end } = cal.windowOf(rangeKey, custom);
  const from = cal.dateOfIndex(start);
  const to = cal.dateOfIndex(end);
  // Nothing is read until the window is the site's own: a read of the stand-in
  // calendar was thrown away when the first day arrived, so every load read
  // /analytics and Search Console twice (calendar.js windowReady).
  const ready = windowReady(cal, rosterStatus);
  const { data: read, error, retry } = useLiveJson(ready ? `/analytics?ws=${ws}&from=${from}&to=${to}` : null);
  // QA-012: a read refused for time is said as such, never drawn as data or as "couldn't load".
  const refused = isRefused(read);
  const data = refused ? null : read;

  // Compare mode: ONE extra fetch for the same-length window immediately
  // before this one — a falsy url skips the fetch entirely when compare is
  // off or no full prior window exists.
  const pw = ready && compare && variant !== 'friction' ? priorWindow(start, end) : null;
  const priorUrl = pw
    ? `/analytics?ws=${ws}&from=${cal.dateOfIndex(pw.start)}&to=${cal.dateOfIndex(pw.end)}`
    : null;
  const { data: priorData, error: priorError } = useLiveJson(priorUrl);
  // An empty prior window compares against nothing — render no deltas at all.
  const prior =
    priorData && ((priorData.sessions ?? 0) > 0 || (priorData.vitals?.nLcp ?? 0) > 0)
      ? priorData
      : null;
  const priorLabel = pw ? `${cal.labels[pw.start]} – ${cal.labels[pw.end]}` : null;

  // Site health's "Add a to-do" puts the finding's sentence in What to do as the
  // owner's own to-do (CVL-388 S9-3: the Tasks board folded in there). `added`
  // is what this visit added, so the button reads as done in both places.
  const [added, setAdded] = React.useState([]);
  React.useEffect(() => setAdded([]), [ws]);
  // S9-4 (#984 PRE-PASS F4): and what an earlier visit added, still in What to do, by its title — so after a
  // reload the button reads as done instead of offering the same add again.
  const [addedBefore, setAddedBefore] = React.useState([]);
  React.useEffect(() => {
    let live = true;
    setAddedBefore([]);
    if (ws) void connectCall(`/connect/todos?ws=${ws}&tab=to_do&area=added_health`).then((res) => {
      if (live && res.status === 200) setAddedBefore((res.body?.todos ?? []).map((t) => t.title));
    });
    return () => { live = false; };
  }, [ws]);
  const onAddTodo = async (item) => {
    // The item's own id makes a second add (after a reload) the same to-do, not a copy.
    const res = await connectCall('/connect/todos/add', { method: 'POST', body: { ws, title: todoTitle(item.text), key: String(item.id).startsWith('health:') ? String(item.id) : `health:${item.id}` } });
    if (res.status !== 200) return false;
    setAdded((ids) => [...ids, item.id]);
    todosChanged();
    return true;
  };

  const rangeLabel =
    rangeKey === 'custom' && custom
      ? `${cal.labels[start]} – ${cal.labels[end]}`
      : (cal.ranges.find((r) => r.key === rangeKey) ?? cal.ranges[cal.ranges.length - 1]).label;

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' } }}>
      <Typography component="h2" variant="h6" sx={{ mb: 0.5 }}>
        {TITLES[variant]} — {wsName}
      </Typography>
      {variant === 'health' ? (
        // Site health, redesigned: real dates, the time zone, how it is measured
        // and when it was read — once there is a read to describe.
        data && (
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>
            {healthCaption({ from, to, at: data.at, stale: data.stale === true })}
          </Typography>
        )
      ) : (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mb: 2 }}>
          {rangeLabel} · real data from the convertlyft store
          {data?.at ? ` as of ${data.at}` : ''}{data?.stale ? ` (${STALE_WORDS})` : ''}. Internal traffic excluded.
        </Typography>
      )}
      {/* Site health names what failed in plain words, keeps its way out (fix
          batch modules 3-4) and waits in the shape of its own page (redesign).
          Friction keeps exactly what it had. */}
      {refused ? (
        <TooSlowCard line={tooSlowLine(from, to)} read={read} rangeKey={rangeKey} onRangeChange={onRangeChange} sx={{ mt: 1.5, mb: 2 }} />
      ) : variant === 'health' ? (
        error ? (
          <Card variant="outlined" role="alert" sx={{ display: 'flex', flexDirection: 'column', gap: 1.75, p: { xs: 2, sm: 2.5 }, mt: 1.5, mb: 2 }}>
            <Typography variant="body2" sx={{ maxWidth: '72ch' }}>
              We couldn’t load your site’s speed just now. Nothing you did caused it.
            </Typography>
            <Button size="small" variant="outlined" onClick={retry} sx={{ alignSelf: 'flex-start', minHeight: { xs: 44, sm: 0 } }}>
              Try again
            </Button>
          </Card>
        ) : (
          !data && <Box sx={{ mt: 1.5 }}><HealthSkeleton /></Box>
        )
      ) : (
        <LiveState
          error={error}
          loading={!data}
          what="analytics needs"
          onRetry={variant === 'friction' ? undefined : retry}
        />
      )}
      {data && variant !== 'analytics' && (
        <Stack spacing={2}>
          {variant === 'health' && (
            <HealthSection
              data={data}
              focusPath={focusPath}
              prior={prior}
              priorLabel={compare ? priorLabel : null}
              // Compare mode says so when the window before could not be read
              // or had nothing in it, instead of dropping the comparison silently.
              priorFailed={Boolean(priorUrl && (priorError || isRefused(priorData) || priorData?.stale))}
              priorLoaded={Boolean(priorData)}
              onNavigate={onNavigate}
              ws={ws}
              added={[...added, ...addedBefore]}
              onAddTodo={onAddTodo}
              from={from}
              to={to}
              // The roster's all-time visit count: only it can tell "nothing
              // has ever arrived" from "a quiet range" (PR #332's rule).
              everSessions={workspaces.find((w) => w.id === ws)?.sessions ?? null}
            />
          )}
        </Stack>
      )}
      <Copyright sx={{ my: 4 }} />
    </Box>
  );
}

AnalyticsGrid.propTypes = {
  cal: PropTypes.object.isRequired,
  compare: PropTypes.bool,
  custom: PropTypes.shape({ start: PropTypes.number, end: PropTypes.number }),
  onNavigate: PropTypes.func,
  onRangeChange: PropTypes.func,
  rangeKey: PropTypes.string,
  rosterStatus: PropTypes.string,
  variant: PropTypes.oneOf(['analytics', 'friction', 'health']),
  workspaces: PropTypes.array,
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
