// C4 (docs/design/SPEED-SCALE-BUILD.md): ONE ROOM, ONE CHUNK.
//
// Like React.lazy, with the differences the shell needs:
// - `preload('prefetch')` starts the import without rendering (sidebar hover,
//   focus), and every caller shares the one import;
// - once the module has arrived the room renders on the first pass, without
//   suspending. React.lazy suspends once even for a module already loaded, and
//   that one suspension is a skeleton flash on every revisit;
// - a failed import is not cached: after RoomSwitch's Retry (retryFailedRooms)
//   the room builds a fresh lazy and fetches again. Not before: React re-renders
//   once on an error, and that silent second try would hide the failure. A module that came back empty (the C3
//   guard cancelled the error and is reloading) counts as a failure too.
// Each load says who asked for it (shell/chunk-intent.js), so a failed hover
// prefetch never reloads the tab.
import * as React from 'react';
import PropTypes from 'prop-types';
import { beginChunkLoad } from '../../shell/chunk-intent';
import { reportError } from './report-error';

let retries = 0;
/** "Retry" on a room that failed: the next render of any failed room fetches again. */
export const retryFailedRooms = () => {
  retries += 1;
};

/** What a place says when its chunk did not arrive (#1872 review): LoadBoundary's callers draw these. */
export const LOAD_FAILED = {
  page: 'Couldn’t load this page.',
  notifications: 'Couldn’t load your notifications.',
  retry: 'Retry',
};

/**
 * #1872 review: a lazy chunk that did not arrive (offline, or the C3 guard declined or already spent its one
 * reload) rejects into the nearest error boundary; without one the root unmounts and the page goes blank. This
 * one hands `failed` a retry (retryFailedRooms, then clear) and draws what it returns, as RoomBoundary does for
 * rooms. A failure is never cached (above), so Retry fetches again.
 */
export class LoadBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  // React 19 only logs an error a boundary caught; a real render crash in here must still reach Sentry (#1872 round 2).
  componentDidCatch(error) {
    reportError(error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.failed(() => {
      retryFailedRooms();
      this.setState({ failed: false });
    });
  }
}

LoadBoundary.propTypes = { children: PropTypes.node, failed: PropTypes.func.isRequired };

/**
 * CVL-701: the address a retry imports after a failed load. Chromium keeps a failed dynamic import in its module map,
 * so importing the same URL again answers the cached failure without a request (whatwg/html: failed dynamic imports
 * are cached), and Retry did nothing. The browser's own error names the chunk ("Failed to fetch dynamically imported
 * module: <url>"; Firefox "error loading dynamically imported module: <url>"); the same address with ?retry=<n> is a
 * fresh entry, fetched again. Null when the error names none (Safari) or names another origin: the retry imports as
 * before. The ceiling: a shared chunk the failed one imports, if that is what failed, stays cached; and chunks that
 * statically import a recovered chunk still ask for its plain address (in a build: AttributionCard and EventMeaningsCard
 * from AnalyticsPage, FormsSection from PageTypesGrid, IssueDetail from ErrorsGrid). A reload remains for those.
 */
export function freshImportUrl(error, n, here = typeof window === 'undefined' ? undefined : window.location.href) {
  const named = /dynamically imported module:?\s+(\S+)/i.exec(String(error?.message ?? ''));
  if (!named || !here) return null;
  try {
    const url = new URL(named[1], here);
    if (url.origin !== new URL(here).origin) return null;
    url.searchParams.set('retry', String(n));
    return url.href;
  } catch {
    return null;
  }
}

/**
 * #1896 review: the page in what a fresh import gives back. In a build, a chunk that also hosts shared code has no
 * `default`: Rollup's own loader unwraps the page's namespace (`import('./ErrorsGrid-x.js').then((n) => n.E)`), and a
 * fresh import of that address gets the raw chunk. The one Module-namespace export that holds `name`; with none, or
 * more than one, the module as it is (and the load fails as before, never a guess).
 */
export function builtPage(m, name) {
  if (m?.[name] != null) return m;
  const held = Object.values(m ?? {}).filter((v) => v && v[Symbol.toStringTag] === 'Module' && v[name] != null);
  return held.length === 1 ? held[0] : m;
}

/**
 * #1896 review: Vite announces a failed chunk (vite:preloadError) only for its own string-literal imports, so a fresh
 * import's failure is announced the same way: the C3 guard (shell/stale-chunk.js) still reloads a tab opened before a
 * deploy. Cancelled (the guard is reloading), it answers nothing, as Vite's helper does; otherwise it throws on.
 */
function announced(error) {
  const e = new Event('vite:preloadError', { cancelable: true });
  e.payload = error;
  window.dispatchEvent(e);
  if (!e.defaultPrevented) throw error;
  return undefined;
}

/** `kind` is who its render-time load says asked (shell/chunk-intent.js): 'prefetch' for a load the C3 guard must
 *  never reload the tab for, such as a page whose token lives only in memory (GateScreen.jsx). `name` is the export
 *  that is the page (GateScreen's pages share one module). */
export function lazyRoom(load, { kind = 'nav', name = 'default' } = {}) {
  let mod = null;
  let pending = null;
  let failedAt = -1; // the retry count when the last import failed
  let failedUrl = null; // CVL-701: the fresh address to import instead, once a load has failed
  let tries = 0;
  const preload = (kind = 'nav') => {
    if (mod) return Promise.resolve(mod);
    const end = beginChunkLoad(kind);
    pending ??= Promise.resolve()
      .then(() => (failedUrl ? import(/* @vite-ignore */ failedUrl).then((m) => builtPage(m, name), announced) : load()))
      .then((m) => {
        if (m?.[name] == null) throw new Error('The page did not load.');
        mod = { default: m[name] };
        return mod;
      })
      .catch((e) => {
        pending = null;
        failedAt = retries;
        tries += 1;
        failedUrl = freshImportUrl(e, tries) ?? failedUrl;
        throw e;
      });
    pending.then(end, end);
    return pending;
  };
  let Lazy = React.lazy(() => preload(kind));
  function Room(props) {
    if (failedAt !== -1 && failedAt !== retries) {
      Lazy = React.lazy(() => preload(kind));
      failedAt = -1;
    }
    // CVL-734: one element type for a mount's whole life. A room first drawn through the lazy wrapper stays drawn
    // through it (resolved, it never suspends again). Its chunk landing during that render is enough: a transition
    // replays the suspended lazy in place and commits it. Drawing the module itself on the next render put a
    // different element in that place, so React unmounted the room and mounted it again, and its effects and reads
    // ran twice.
    const [viaLazy] = React.useState(() => !mod);
    return viaLazy ? React.createElement(Lazy, props) : React.createElement(mod.default, props);
  }
  Room.preload = preload;
  Room.loaded = () => mod !== null;
  return Room;
}
