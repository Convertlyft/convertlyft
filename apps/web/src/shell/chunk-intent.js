// C4 review: WHO ASKED FOR THIS CHUNK. A room chunk is fetched either because
// someone opened the room (a navigation) or because they pointed at its
// sidebar item (a prefetch, dashboard/internals/lazyRoom.js). The C3 guard
// (stale-chunk.js) reloads the tab when a chunk fails; that is right for a
// navigation and wrong for a hover, which would throw away a half-filled form
// for a page nobody opened. The guard asks here first.
let navigating = 0;
let prefetching = 0;

/** Count one chunk load of `kind` ('nav' | 'prefetch'); returns the call that ends it. */
export function beginChunkLoad(kind) {
  if (kind === 'prefetch') prefetching += 1;
  else navigating += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    if (kind === 'prefetch') prefetching -= 1;
    else navigating -= 1;
  };
}

/** True while the only chunk loads in flight are prefetches. */
export const onlyPrefetching = () => navigating === 0 && prefetching > 0;
