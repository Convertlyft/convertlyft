// One connect-service read through the shared in-memory cache (C8's client,
// liveCache.js), for reads whose every status is an answer the page draws:
// `connectCall` never throws, it resolves to { status, body }.
//
// L11 (docs/design/SPEED-SCALE-BUILD.md): Home's tiles and Analytics' Google
// card read with a bare `connectCall` in an effect, so every visit reset them
// (Home flashed its default three tiles, Google's card went back to "Waiting
// for Google…") until the read came back, 200–900 ms later. Through the shared
// cache a revisit paints the kept answer on its first render and reads again
// behind it once it is past `freshMs`.
//
// What is kept: an answer (200), and a 409, which is the connect service's
// "not connected / pick a location" state — a real answer, not a failure.
// A network failure (0), a sign-in or role refusal (401/403) and a server
// error (5xx) are stale at once, and a mount never paints one it did not read
// itself: it shows the waiting state while it reads again.
//
// A kept answer goes out of date when the connection itself changes:
//  - a 409 is read again when the window regains focus (the person may have
//    just finished Google's sign-in in the tab it opened);
//  - Channels forgets a provider's kept answers after a pick, a disconnect or
//    a settled connect (`forgetProviderReads`), so the next visit reads again.
import * as React from 'react';
import { useQuery } from '@tanstack/react-query';
import { connectCall } from './connect-call';
import { LIVE_API_VERSION, liveQueryClient } from './liveCache';

export const connectKey = (path) => ['connect', LIVE_API_VERSION, path];

export const isKeptAnswer = (res) => Boolean(res) && (res.status === 200 || res.status === 409);

/** `{ res, retry }` — `res` is the last `{ status, body }` (null until the first answer).
 *  `retry()` drops the kept answer and reads again, so the page shows its waiting state meanwhile. */
export function useConnectRead(path, { freshMs }) {
  // An answer older than this mount is only shown when it is a kept one.
  const [mountedAt] = React.useState(() => Date.now());
  const q = useQuery(
    {
      queryKey: connectKey(path),
      queryFn: () => connectCall(path),
      enabled: Boolean(path),
      staleTime: (query) => (isKeptAnswer(query.state.data) ? freshMs : 0),
      // 'always': a kept 409 is fresh, and only a stale query is re-read on focus otherwise.
      refetchOnWindowFocus: (query) => (query.state.data?.status === 409 ? 'always' : false),
    },
    liveQueryClient,
  );
  const res = q.data ?? null;
  const shown = res && (isKeptAnswer(res) || q.dataUpdatedAt >= mountedAt) ? res : null;
  const retry = () => (path ? liveQueryClient.resetQueries({ queryKey: connectKey(path), exact: true }) : undefined);
  return { res: path ? shown : null, retry };
}

/** Replace the kept answer for `path` (a save that already knows the new value). */
export function setConnectAnswer(path, res) {
  liveQueryClient.setQueryData(connectKey(path), res);
}

/** Drop every kept answer under `/connect/<provider>/` — its connection just changed. */
export function forgetProviderReads(provider) {
  const prefix = `/connect/${provider}/`;
  return liveQueryClient.removeQueries({
    predicate: (query) => query.queryKey[0] === 'connect' && String(query.queryKey[2] ?? '').startsWith(prefix),
  });
}
