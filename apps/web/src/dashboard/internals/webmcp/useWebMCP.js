import * as React from 'react';
import { beginChunkLoad } from '../../../shell/chunk-intent';

// CVL-693: the adapter and the tool table (rooms → consent → packages/tools web-tools) are their own chunk,
// fetched only where `document.modelContext` exists, so the dashboard's first load does not carry them. A
// failed fetch is a background one (chunk-intent.js), never a reload: the tab just stays `unavailable`.
const loadTools = () => {
  const end = beginChunkLoad('prefetch');
  return Promise.all([import('./adapter'), import('./rooms')]).finally(end);
};

/**
 * REGISTER THIS TAB'S TOOLS, AND UNREGISTER THEM WHEN THE ROOM CHANGES.
 *
 * ONE `AbortSignal` PER RENDER OF THE ROOM, which is the whole lifecycle: the
 * effect's cleanup aborts it, `registerTool` drops every descriptor that was
 * registered with it, and the next room registers its own. Without that a tab
 * that had visited five rooms would be advertising five rooms' tools, four of
 * which describe a screen nobody is looking at.
 *
 * IT COSTS A BROWSER WITHOUT WEBMCP NOTHING. `registerTools` returns
 * `unavailable` and throws nothing; the outcome is kept only so the Developer
 * room can say which of the three states this tab is in, and so "registered"
 * looks different from "this browser has no WebMCP" — a distinction a person
 * debugging their own integration needs and a spinner cannot make.
 */
export function useWebMCP(deps) {
  const [outcome, setOutcome] = React.useState('unavailable');

  // The room's own dependency identity. Re-registering on every keystroke of a
  // date range would be churn nobody can observe; re-registering when the ROOM
  // changes is the thing that has to happen.
  const { page, ws } = deps;

  React.useEffect(() => {
    // No binding, nothing to fetch: `registerTools` would answer `unavailable` too.
    if (typeof document === 'undefined' || !('modelContext' in document)) return undefined;
    const controller = new AbortController();
    loadTools().then(([{ registerTools }, { toolsForRoom }]) => {
      if (controller.signal.aborted) return;
      let tools;
      try {
        tools = toolsForRoom(deps);
      } catch (cause) {
        // A miscategorised tool throws at build time (see `consent.js`). It must
        // not take the dashboard down with it in production — the room's numbers
        // are the product, and its WebMCP surface is not. In development it still
        // throws, from the render, as it did before the tools were their own chunk.
        if (import.meta.env?.DEV) setOutcome(() => { throw cause; });
        else setOutcome('unavailable');
        return;
      }
      setOutcome(
        registerTools(document, tools, controller.signal, import.meta.env?.VITE_WEBMCP_TRIAL_TOKEN),
      );
    }, () => {});
    return () => controller.abort();
    // `deps` is rebuilt every render by the shell; the ROOM is what decides
    // whether the tool table should be replaced. The executors close over the
    // latest `deps` through `toolsForRoom` at registration time, which is the
    // moment that matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page, ws]);

  return outcome;
}
