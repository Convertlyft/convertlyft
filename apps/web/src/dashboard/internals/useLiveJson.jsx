import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Typography from '@mui/material/Typography';
import SurfaceSkeleton, { SKELETON_SHAPES } from './components/Skeletons';
import { useQuery } from '@tanstack/react-query';
import { freshnessFor, keptFor, liveKey, liveQueryClient, neverCached, readJson, refetchOnFocus } from './liveCache';

// One live-server JSON read, through the shared in-memory cache (liveCache.js,
// C8). Refetches when the url changes; a non-2xx status or an {error} body
// lands in `error`. Pass a falsy url to skip fetching (data stays null).
//
// Readers of the same url share one request and one answer. A url read
// before shows that answer on the first render, with no skeleton, and reads
// again behind it once it is past its freshness (liveCache.js `freshnessFor`)
// or when the window regains focus; the new answer swaps in place. A failed
// re-read keeps the numbers on screen and is not reported as an error,
// except a 401/403, which always is (the page offers sign-in).
// Sign-in, billing and account urls are never shared or kept.
//
// `every` (ms) keeps re-reading on that interval, keeping the last answer on
// screen between reads — the sidebar's Live badge polls this way, on Live's
// own cadence. A failed poll IS reported (the badge goes dark). C2: no polls
// while the tab is hidden (refetchIntervalInBackground: false), and one read
// the moment it is visible again. Without it, one read per url, as before.
//
// `retry()` reads again — from scratch when there is nothing on screen, which
// is what a page's "Try again" calls. `status` is the failed read's HTTP
// status (0 when nothing answered), so a page can say "signed out" for a 401
// instead of "try again". `at` is when the answer on screen was last read
// (a 304 counts: the server said it is still the same).
//
// `reread` (C27): a token a page changes after a save (or a "Try again"). A
// change reads the same url again and keeps the answer on screen until the new
// one lands; the url stays stable, so the cache keeps the answer for the next
// visit. A `?v=` on the url did the same job but made a new key each time, which
// the cache drops as soon as the room closes (liveCache.js `keptFor`).
let mounts = 0;

/** C27: replace the kept answer for `url` (a save that already knows the new value), so the screen shows it at
 *  once and keeps it if the read after the save fails. `update` gets the kept answer (or undefined). */
export function setLiveAnswer(url, update) {
  if (url && !neverCached(url)) liveQueryClient.setQueryData(liveKey(url), update);
}

/** @param {string | null | undefined} url @param {{ every?: number, reread?: string }} [options] */
export function useLiveJson(url, { every = 0, reread = undefined } = {}) {
  const own = React.useRef(0);
  if (!own.current) own.current = ++mounts;
  const shared = Boolean(url) && !neverCached(url);
  const queryKey = shared ? liveKey(url) : ['live-uncached', url, own.current];
  const keyText = JSON.stringify(queryKey);
  const polled = every > 0;
  const q = useQuery(
    {
      queryKey,
      // L14: TanStack aborts the read when its last reader leaves (a room or range switch).
      queryFn: ({ signal }) => readJson(url, signal),
      enabled: Boolean(url),
      staleTime: shared ? freshnessFor(url) : 0,
      gcTime: shared ? keptFor(url) : 0,
      refetchInterval: polled ? every : false,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: polled ? 'always' : Boolean(url) && refetchOnFocus(url),
    },
    liveQueryClient,
  );
  const hasData = q.data !== undefined;
  const { refetch } = q;
  const seen = React.useRef(reread);
  React.useEffect(() => {
    if (seen.current === reread) return;
    seen.current = reread;
    liveQueryClient.invalidateQueries({ queryKey: JSON.parse(keyText), exact: true });
  }, [reread, keyText]);
  const retry = React.useCallback(() => {
    if (hasData) refetch();
    else liveQueryClient.resetQueries({ queryKey: JSON.parse(keyText), exact: true });
  }, [hasData, refetch, keyText]);
  // A signed-out answer is always reported, numbers on screen or not: the
  // page's sign-in prompt (ErrorsGrid, IssueDetail) hangs on the 401/403.
  const failedStatus = q.isError ? (q.error?.status ?? 0) : 0;
  const signedOut = failedStatus === 401 || failedStatus === 403;
  const error = Boolean(url) && q.isError && (polled || !hasData || signedOut);
  // CVL-582 S17c: a refusal over an archived month, with its sentence (readJson); null otherwise.
  const archived = error ? (q.error?.archived ?? null) : null;
  return { data: hasData ? q.data : null, error, retry, status: error ? failedStatus : 0, at: q.dataUpdatedAt, archived };
}

// The shared "server down" line and loading placeholder every page shows.
// `what` is the subject phrase, e.g. "sessions need" or "analytics needs".
//
// `shape` names the layout the surface is about to render, so the placeholder
// reserves the right boxes instead of centring a spinner in dead space. It is
// OPTIONAL on purpose: a caller that names nothing gets the page shape, which
// is what most surfaces here are, so no page is left worse than it was.
//
// The ERROR branch gets no skeleton and must stay that way: "we can't reach
// your live data" is a fact about the world, not a delay, and a skeleton there
// would tell the reader to keep waiting for something that is not coming.
//
// `onRetry`, when a page passes one, puts a "Try again" button under the error
// sentence, so the way out is on the page rather than in the reload button.
export function LiveState({ error, loading, what, shape, onRetry }) {
  // AN OWNER IS NEVER TOLD TO RUN A COMMAND. This line used to end "In this
  // preview, start it with npm run live and refresh" — an instruction the
  // person reading it cannot follow, about a machine they do not have, naming
  // our own script. What replaces it says the same true thing without either.
  // apps/web/tests/no-shell-instructions.test.ts holds the rule.
  if (error) {
    return (
      <Box sx={{ my: 4 }}>
        <Typography variant="body2" sx={{ color: 'text.secondary' }}>
          We can&rsquo;t reach your live data right now, and {what} it. Nothing is lost and
          nothing you did caused it — this clears by itself, so try again in a moment.
        </Typography>
        {onRetry && (
          <Button size="small" variant="outlined" onClick={onRetry} sx={{ mt: 1.5 }}>
            Try again
          </Button>
        )}
      </Box>
    );
  }
  if (loading) {
    return (
      <Box sx={{ width: '100%', my: 2 }}>
        <SurfaceSkeleton shape={shape} />
      </Box>
    );
  }
  return null;
}

LiveState.propTypes = {
  error: PropTypes.bool,
  loading: PropTypes.bool,
  onRetry: PropTypes.func,
  shape: PropTypes.oneOf(SKELETON_SHAPES),
  what: PropTypes.string.isRequired,
};
