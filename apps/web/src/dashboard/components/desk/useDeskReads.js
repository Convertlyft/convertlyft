// CVL-924 — "AI at work", the reads behind its panes. Each is the owning room's own read through that room's own
// helpers, so a pane here shows what that room shows for the same days:
//   the main funnel     → Funnels   (GET /connect/funnels, then GET /funnel; internals/funnel*.js)
//   where visits came from → Traffic (GET /analytics; internals/analyticsModel.js, sourcesModel.js)
//   the site's AI apps  → AI apps   (GET /api/tokens; internals/connect-your-ai.js)
// and, at the press of "What should I fix first?", Funnels' own "Who stopped here?" (GET /funnel-stopped).
// The desk has no date picker: it reads the Funnels room's default days, and Traffic's pane reads the same days so the
// two panes count the same visits.
import * as React from 'react';
import { windowReady } from '../../internals/data/calendar';
import { defaultRangeOf } from '../../internals/route';
import { listFunnelsCall, outcomeOf } from '../../internals/funnelApi';
import { editorSteps, measurableSteps } from '../../internals/funnelStore';
import { funnelUrl, funnelWindow } from '../../internals/funnelReads';
import { isMainFunnel, stepRows } from '../../internals/funnelPage';
import { stoppedUrl } from '../../internals/stoppedVisits';
import { channelRows, isRefused, share } from '../../internals/analyticsModel';
import { toSources } from '../../internals/sourcesModel';
import { groupApps } from '../../internals/connect-your-ai';
import { tokenListRead } from '../../internals/developer-tokens';
import { connectCall } from '../../internals/connect-call';
import { readJson } from '../../internals/liveCache';
import { useLiveJson } from '../../internals/useLiveJson';

/** The desk's days: the Funnels room's default range, at most the days a funnel may be counted over. */
export function deskWindow(cal) {
  if (!cal?.windowOf) return null;
  const picked = cal.windowOf(defaultRangeOf('funnels'), null);
  const { start, end } = funnelWindow(picked.start, picked.end);
  return { from: cal.dateOfIndex(start), to: cal.dateOfIndex(end) };
}

/** The site's main funnel and its counts for the desk's days: { steps (stepRows' rows), payload, state }. */
export function useMainFunnel({ ws, cal, rosterStatus, on }) {
  const [list, setList] = React.useState(null); // null: asking; [] : none or the read failed (state says which)
  const [listState, setListState] = React.useState('loading');
  React.useEffect(() => {
    if (!on || !ws) return undefined;
    let live = true;
    listFunnelsCall(ws).then((res) => {
      if (!live) return;
      const ok = outcomeOf(res) === 'ok';
      setList(ok ? res.body?.funnels ?? [] : []);
      setListState(ok ? 'ready' : 'failed');
    });
    return () => { live = false; };
  }, [ws, on]);
  const main = list?.find(isMainFunnel) ?? null;
  const rows = React.useMemo(() => (main ? measurableSteps(editorSteps(main)) : []), [main]);
  const w = deskWindow(cal);
  const ready = on && w && windowReady(cal, rosterStatus) && rows.length >= 2;
  const count = useLiveJson(ready ? funnelUrl(ws, w.from, w.to, rows) : null);
  const counts = count.data && !count.data.refused ? count.data.steps : null;
  const steps = React.useMemo(() => (counts ? stepRows(counts, rows, count.data.medianSeconds) : []), [counts, rows, count.data]);
  const state = listState === 'failed' || count.error ? 'failed'
    : listState === 'loading' || (ready && !count.data) ? 'loading'
      : !main || rows.length < 2 ? 'none'
        : count.data?.refused ? 'refused' : 'ready';
  return { state, steps, rows, window: w, refused: count.data?.refused ?? null, retry: count.retry };
}

/** The recorded visits that did step `at` (1-based) and not the next, for the desk's days: Funnels' "Who stopped here?". */
export async function readStopped(ws, w, rows, at) {
  try {
    const body = await readJson(stoppedUrl(ws, w.from, w.to, { at, rows, device: 'all' }));
    return Array.isArray(body?.sessions) ? body.sessions.filter((s) => s.hasReplay !== false) : null;
  } catch {
    return null;
  }
}

/** Where visits came from, for the desk's days: Traffic's own rows, highest first, each with its share. */
export function useTraffic({ ws, cal, rosterStatus, on }) {
  const w = deskWindow(cal);
  const url = on && w && windowReady(cal, rosterStatus) ? `/analytics?ws=${ws}&from=${w.from}&to=${w.to}` : null;
  const { data, error, retry } = useLiveJson(url);
  const total = data && !isRefused(data) ? data.sessions ?? 0 : 0;
  const rows = React.useMemo(() => (data && !isRefused(data)
    ? channelRows(toSources(data.channels ?? [])).filter((r) => r.visits > 0).map((r) => ({ ...r, share: share(r.visits, total) }))
    : []), [data, total]);
  const state = error ? 'failed' : !data ? 'loading' : isRefused(data) ? 'refused' : 'ready';
  return { state, rows, total, window: w, retry };
}

/** The AI apps connected to this site, each with when it was last used (the AI apps room's own read). */
export function useAiApps({ ws, on }) {
  const [apps, setApps] = React.useState(null);
  React.useEffect(() => {
    if (!on || !ws) return undefined;
    let live = true;
    connectCall(`/api/tokens?ws=${ws}`).then((res) => {
      if (!live) return;
      const read = tokenListRead(res);
      setApps(read.state === 'ready' ? groupApps(read.tokens) : []);
    });
    return () => { live = false; };
  }, [ws, on]);
  return apps ?? [];
}
