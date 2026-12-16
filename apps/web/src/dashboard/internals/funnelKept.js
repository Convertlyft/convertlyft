// C27 (docs/design/SPEED-SCALE-BUILD.md) — WHAT THE FUNNELS ROOM KEEPS FOR A REVISIT.
//
// L2's harness on prod (2026-10-15): Home → Funnels showed a skeleton on every warm switch, 1,296 ms p75.
// The list, the suggestions, the sent keys and the count were read with bare calls that started at
// "loading" on every mount. Each answer is now kept in the shared in-memory client (liveCache.js: per
// page, gone on a reload and on sign-out, every key carries its site), so a revisit paints them on its
// first render and the room reads them again behind what it shows.
import * as React from 'react';
import { LIVE_API_VERSION, liveQueryClient } from './liveCache';
import { listFunnelsCall, outcomeOf, suggestFunnelsCall } from './funnelApi';
import { funnelUrl } from './funnelReads';
import { stepName } from './eventNames';
import { editorSteps, funnelWithSteps, funnelsPageMode, measurableSteps, stepsFrom, suggestionView } from './funnelStore';
import { funnelTabs } from './funnelPage';
import { hasFunnelDraft, subscribeFunnelDraft, takeFunnelDraft } from './funnelHandoff';

export const kept = (key) => liveQueryClient.getQueryData(key);
// Nothing observes these keys, and setQueryData does not restart the client's 5-minute removal timer, so each write
// restarts it here: a kept answer lives 5 minutes from its last write, not its first (prod re-measure 2026-10-16).
export const keep = (key, value) => {
  liveQueryClient.setQueryData(key, value);
  liveQueryClient.getQueryCache().find({ queryKey: key, exact: true })?.scheduleGc();
};

export const listKey = (ws) => ['funnels', LIVE_API_VERSION, 'list', ws];
export const suggestKey = (ws) => ['funnels', LIVE_API_VERSION, 'suggest', ws];
export const keysKey = (ws, from, to) => ['funnels', LIVE_API_VERSION, 'keys', ws, from, to];

/** The kept count for exactly these steps, window, device and prior window. */
export const countKey = (ws, from, to, steps, device, prior) =>
  ['funnels', LIVE_API_VERSION, 'count', funnelUrl(ws, from, to, steps, device), prior ? `${prior.from}..${prior.to}` : null];

export const LOADING_SUGGESTIONS = { state: 'loading', funnels: [], reason: null };

export const sameSteps = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * What a revisit paints on its first render: the kept list, suggestions and keys, and — when the room
 * would open a saved funnel — that funnel's steps and their kept count. Nothing kept: the first visit's
 * empty state, exactly as before.
 */
export function funnelSeed({ ws, from, to, funnelId, device, prior }) {
  const list = kept(listKey(ws));
  const view = kept(suggestKey(ws)) ?? LOADING_SUGGESTIONS;
  const keys = kept(keysKey(ws, from, to)) ?? null;
  if (!list || funnelsPageMode(list, view, 'ready') !== 'measured') return { list, view, keys, steps: [], name: '', count: null };
  const tabs = funnelTabs(list, keys?.ever ?? null);
  const id = tabs.some((t) => t.id === funnelId) ? funnelId : tabs[0]?.id;
  const open = list.find((f) => f.id === id) ?? null;
  const steps = editorSteps(open);
  const count = kept(countKey(ws, from, to, measurableSteps(steps), device, prior)) ?? null;
  return { list, view, keys, steps, name: open?.name ?? '', count };
}

/**
 * The saved funnels and the suggestions, read in parallel on every mount and on a site switch, starting
 * from what is kept. Suggestions start as 'loading', never as "we could not check", while their call is
 * still on its way. `reload()` reads the list again (after a save, a delete, Try again).
 */
export function useFunnelList(ws, seed) {
  const [funnels, setFunnels] = React.useState(() => seed.list ?? []);
  const [listState, setListState] = React.useState(seed.list ? 'ready' : 'loading'); // 'loading' | 'ready' | 'failed'
  const [loadOutcome, setLoadOutcome] = React.useState(null);
  const [suggestions, setSuggestions] = React.useState(seed.view);
  const wsRef = React.useRef(ws);
  wsRef.current = ws;

  const reload = React.useCallback(async () => {
    const res = await listFunnelsCall(ws);
    const outcome = outcomeOf(res);
    if (outcome === 'ok') keep(listKey(ws), res.body?.funnels ?? []);
    if (wsRef.current !== ws) return null; // the page moved to another site while this read was out
    if (outcome !== 'ok') {
      setLoadOutcome(outcome);
      setFunnels([]);
      setListState('failed');
      return null;
    }
    setLoadOutcome(null);
    setFunnels(res.body?.funnels ?? []);
    setListState('ready');
    return res.body?.funnels ?? [];
  }, [ws]);

  React.useEffect(() => {
    let cancelled = false;
    const list = kept(listKey(ws)); // a kept list stays on screen while this reads again
    if (list) setFunnels(list);
    setListState(list ? 'ready' : 'loading');
    setSuggestions(kept(suggestKey(ws)) ?? LOADING_SUGGESTIONS);
    reload();
    suggestFunnelsCall(ws).then((res) => {
      const ok = outcomeOf(res) === 'ok';
      const view = suggestionView(ok ? res.body : null);
      if (ok) keep(suggestKey(ws), view);
      if (!cancelled) setSuggestions(view);
    });
    return () => {
      cancelled = true;
    };
  }, [ws, reload]);

  return { funnels, listState, setListState, loadOutcome, suggestions, reload };
}

/** CVL-388 S9-4: ?steps=<from>><to> (a to-do about one step). The saved funnel holding that pair, which the
 *  page opens; with none, once the list is in, `draft` is called once with those two steps (a new funnel). */
/** The cursor goes to the form's Name, where the check starts, once it shows the handed-over name (Ask Lead's review).
 *  ponytail: a few frames at most; the field draws within one or two. */
function focusName(name, frames = 10) {
  requestAnimationFrame(() => {
    const el = document.getElementById('funnel-name');
    if (el && el.value === name) el.focus();
    else if (frames > 0) focusName(name, frames - 1);
  });
}

export function useStepsLink(params, funnels, listState, draft, openable = () => true, fallback = null, ws = null) {
  const asked = stepsFrom(params?.steps);
  const holding = asked && !params?.funnel ? funnelWithSteps(funnels, asked) : null;
  const drafted = React.useRef('');
  React.useEffect(() => {
    if (!asked || holding || listState !== 'ready' || drafted.current === params.steps) return;
    drafted.current = params.steps;
    draft(asked.map((event) => ({ event, path: '' })));
  }, [params?.steps, holding, listState]); // eslint-disable-line react-hooks/exhaustive-deps
  // CVL-770 5a: a funnel Ask drafted, handed over in memory by the pane's "Create this funnel" (funnelHandoff.js), opens
  // Make your own filled in, its steps and its name, once the list has loaded. The owner checks it and presses Save.
  // Filled ONE COMMIT AFTER the list is ready: in the commit it lands, the open funnel is chosen too, and FunnelsGrid's
  // "the open funnel seeds the editor" runs after this hook and would win (seen: "Main funnel" in the form).
  const [handed, setHanded] = React.useState(0);
  const [due, setDue] = React.useState(0);
  React.useEffect(() => subscribeFunnelDraft(() => setHanded((n) => n + 1)), []);
  React.useEffect(() => { if (listState === 'ready' && hasFunnelDraft(ws)) setDue((n) => n + 1); }, [listState, handed, ws]); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    const d = due ? takeFunnelDraft(ws) : null;
    if (!d) return;
    draft(editorSteps({ steps: d.steps }), d.name);
    focusName(d.name);
  }, [due]); // eslint-disable-line react-hooks/exhaustive-deps
  // QA-086: the step the to-do is about, said above the chart (the chart's own banner names its biggest drop,
  // which can be another step).
  const askedLine = asked ? `What to do sent you here for the ${stepName({ event: asked[0] }).text} → ${stepName({ event: asked[1] }).text} step.` : null;
  // The funnel to open: the one the URL names, else the one holding the pair, else the page's own first choice.
  const openId = openable(params?.funnel) ? params.funnel : holding && openable(holding.id) ? holding.id : fallback;
  return { holding, askedLine, openId };
}
