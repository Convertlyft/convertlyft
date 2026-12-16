import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Skeleton from '@mui/material/Skeleton';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import Copyright from '../internals/components/Copyright';
import EmptyState from '../internals/components/EmptyState';
import { SEVERITIES } from '../internals/severity';
import { LIVE_POLL_MS, liveLabel, newestAt, peopleNow } from '../internals/liveStaleness';
import { siteClock } from '../internals/liveFormat';
import { capVisits, groupVisits, holdOrder } from '../internals/liveVisits';
import {
  botLine,
  cappedCaption,
  headerCaption,
  listCaption,
  morePeopleLine,
  nextRead,
  quietNote,
  windowPhrase,
} from '../internals/livePage';
import LiveCards from './live/LiveCards';
import LiveSkeleton from './live/LiveSkeleton';
import LiveVisits from './live/LiveVisits';
import { useLiveJson } from '../internals/useLiveJson';
import { ROOMS } from '../../../../../packages/db/src/owner-words';

// LIVE (redesign, audit 2026-09-30, 02-now/live): who is on the site right now,
// the latest visits as they land, and where today's visits came from.
//
// Two reads every 10 seconds — /events-recent (the visits; bots never arrive)
// and /live (today's figures) — through the shared cache (useLiveJson; the
// sidebar badge reads the same /events-recent), cached server-side, and a 304
// when nothing changed (L4). Pause stops both and keeps what is on screen. The header says when the page last read,
// not a status word: green belongs to "People on the site now" alone, and only
// while the read is fresh and someone was active in the last 5 minutes — the
// same rule liveLabel() calls "streaming" and the sidebar badge counts.

const REASSURE = 'Nothing is lost and nothing you did caused it — this usually clears by itself.';

export default function LiveGrid({ ws, wsName, workspaces, onNavigate }) {
  const [read, setRead] = React.useState(null); // { events, bots, lastBot, live, at, ids, fresh }
  const [paused, setPaused] = React.useState(false);
  const [pausedAt, setPausedAt] = React.useState(null);
  const [filter, setFilter] = React.useState(null);
  const [openId, setOpenId] = React.useState(null);
  const [hovering, setHovering] = React.useState(false);
  const [held, setHeld] = React.useState(null); // the order on screen when the hold began
  const [, setTick] = React.useState(0); // re-render for the relative times
  const shown = React.useRef({ ids: [], known: new Map() });

  React.useEffect(() => {
    setRead(null);
    setPaused(false);
    setPausedAt(null);
    setFilter(null);
    setOpenId(null);
    setHeld(null);
  }, [ws]);

  // Pause stops the reads entirely (no url, nothing read); the page keeps what it last showed.
  // useLiveJson pauses them while the tab is hidden too (C2).
  const recentQ = useLiveJson(paused ? null : `/events-recent?ws=${ws}`, { every: LIVE_POLL_MS });
  const liveQ = useLiveJson(paused ? null : `/live?ws=${ws}`, { every: LIVE_POLL_MS });
  const error = recentQ.error || liveQ.error;
  const recent = recentQ.data;
  const live = liveQ.data;
  // Dated by the older of the two reads: what is on screen is at least that fresh.
  const readAt = Math.min(recentQ.at, liveQ.at);
  React.useEffect(() => {
    // A failing read freezes the screen and its time, so "Not updating since" stays put.
    if (!recent || !live || error) return;
    setRead((old) => nextRead(old, { recent, live, at: readAt }));
  }, [recent, live, readAt, error]);

  // Keep "12s ago" honest between polls (and while paused).
  React.useEffect(() => {
    // C2: nothing to redraw in a hidden tab (the reads above pause there too: useLiveJson never polls
    // in the background); the first tick after it is shown again catches the clock up.
    const t = setInterval(() => {
      if (!document.hidden) setTick((n) => n + 1);
    }, 1_000);
    return () => clearInterval(t);
  }, []);

  // While the pointer is over the list or a visit is open, the list holds still.
  const holding = hovering || openId !== null;
  React.useEffect(() => {
    setHeld((h) => (holding ? h ?? shown.current.ids : null));
  }, [holding]);

  const now = Date.now();
  const name = workspaces?.find((w) => w.id === ws)?.name ?? wsName ?? '';
  const events = read?.events ?? [];
  const newest = newestAt(events);
  // A failing read is "not updating", a paused one "paused": never green.
  const status = liveLabel({ newestAt: newest, paused, failing: error });
  const green = status === 'streaming';
  const caption = headerCaption({ status, readAt: read?.at ?? null, pausedAt });
  const neverSent = Boolean(read) && events.length === 0 && !read.lastBot;

  const visits = groupVisits(events, now);
  const here = peopleNow(events, now);
  const { shown: ordered, waiting } = holdOrder(held, visits, shown.current.known);
  const { rows, morePeople, capped } = capVisits(ordered, here);
  React.useEffect(() => {
    shown.current = { ids: rows.map((v) => v.id), known: new Map(rows.map((v) => [v.id, v])) };
  });

  const quiet = read ? quietNote({ events, lastBot: read.lastBot, now }) : null;
  const foot = [morePeople > 0 ? morePeopleLine(morePeople) : null, botLine(read?.bots)].filter(Boolean);
  const retry = () => {
    setPaused(false);
    setPausedAt(null);
    recentQ.retry();
    liveQ.retry();
  };
  const togglePause = () => {
    setPausedAt(paused ? null : Date.now());
    setPaused((p) => !p);
  };

  return (
    <Box sx={{ width: '100%', maxWidth: { sm: '100%', md: '1700px' }, display: 'grid', gap: 2 }}>
      <Box>
        <Stack
          direction={{ xs: 'column', sm: 'row' }}
          sx={{ alignItems: { sm: 'center' }, justifyContent: 'space-between', gap: { xs: 0.5, sm: '8px 16px' }, flexWrap: 'wrap' }}
        >
          <Typography component="h2" variant="h6">
            {ROOMS.live.heading} — {name}
          </Typography>
          {/* On a phone the caption may take two lines; Pause stays level with its first (L4 Finish-Gate). */}
          <Stack direction="row" sx={{ alignItems: { xs: 'flex-start', sm: 'center' }, justifyContent: { xs: 'space-between', sm: 'flex-end' }, gap: 1.5 }}>
            <Typography variant="caption" sx={{ flex: { xs: 1, sm: 'none' }, minWidth: 0, pt: { xs: '5px', sm: 0 }, color: caption?.warn ? SEVERITIES.warn.ink : 'text.secondary' }}>
              {caption?.text ?? (!read && !error ? <Skeleton width={170} /> : null)}
            </Typography>
            {!neverSent && (
              <Button size="small" variant="outlined" disabled={!read && !error} onClick={togglePause} sx={{ flexShrink: 0 }}>
                {paused ? 'Resume' : 'Pause'}
              </Button>
            )}
          </Stack>
        </Stack>
        {!neverSent && (
          <Typography variant="caption" component="p" sx={{ mt: 0.5, color: 'text.secondary' }}>
            Who is on {name} right now and what the latest visitors did. Bots and internal traffic are not counted.
          </Typography>
        )}
      </Box>

      {error && (
        <Alert severity="warning" icon={false} role="alert">
          We can&rsquo;t reach your live data right now.{' '}
          {read ? `What you see is from ${siteClock(read.at)} and is not updating. ` : ''}
          {REASSURE}
          <Box>
            <Button size="small" variant="outlined" onClick={retry} sx={{ mt: 1 }}>
              Try again
            </Button>
          </Box>
        </Alert>
      )}

      {!read && !error && <LiveSkeleton />}

      {neverSent && (
        <EmptyState action={<Button variant="contained" onClick={() => onNavigate('install')}>Go to Install</Button>}>
          <Box component="span" sx={{ display: 'block', mb: 0.5, fontWeight: 600, color: 'text.primary' }}>
            Nothing has arrived from this site yet
          </Box>
          Once the tracker is on your site, each visit shows here as it happens.
        </EmptyState>
      )}

      {read && !neverSent && (
        <>
          <LiveCards here={here} newestMs={newest ? Date.parse(newest) : null} now={now} live={read.live} green={green} />
          {quiet && (
            <Alert severity={quiet.tone === 'warn' ? 'warning' : 'info'} icon={false} role="status">
              {quiet.text}
              {quiet.install && (
                <Box>
                  <Button size="small" variant="outlined" onClick={() => onNavigate('install')} sx={{ mt: 1 }}>
                    Check the install
                  </Button>
                </Box>
              )}
            </Alert>
          )}
          <LiveVisits
            rows={rows}
            caption={capped ? cappedCaption(here, rows.length) : listCaption(events, now)}
            emptyLimit={events.length ? windowPhrase(events.length) : null}
            foot={foot}
            filter={filter}
            onFilter={setFilter}
            waiting={waiting.length}
            onShowWaiting={() => setHeld(visits.map((v) => v.id))}
            onHold={setHovering}
            openId={openId}
            onToggle={(id) => setOpenId((o) => (o === id ? null : id))}
            fresh={read.fresh}
            dots={green && rows.some((v) => !v.here)}
            now={now}
            ws={ws}
            onNavigate={onNavigate}
          />
        </>
      )}
      <Copyright sx={{ my: 2 }} />
    </Box>
  );
}

LiveGrid.propTypes = {
  onNavigate: PropTypes.func.isRequired,
  workspaces: PropTypes.arrayOf(PropTypes.shape({ id: PropTypes.string, name: PropTypes.string })),
  ws: PropTypes.string,
  wsName: PropTypes.string,
};
