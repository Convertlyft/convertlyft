'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AppShell from './components/app-shell';
import FunnelView, { type FunnelReport } from './funnel-view';
import KpiRow from './kpi-row';
import { DEFAULT_FILTERS, filterQuery, type FilterState } from './filter-bar';
import {
  attributionApplies,
  countingNote,
  DEFAULT_FUNNEL_MODE,
  effectiveMode,
  funnelModeQuery,
  WINDOW_DAY_CHOICES,
  type FunnelMode,
} from './funnel-mode';
import StreamList, {
  mergeStreamEvents,
  type StreamEvent,
  type StreamLoadState,
} from './components/stream-list';
import ShareSection from './components/share-section';
import InstallCard from './components/install-card';
import DigestPanel from './components/digest-panel';
import ChangePanel from './components/change-panel';
import { templateLabel, useWorkspace } from './use-workspace';

/**
 * Overview (CVL-67 / S4, digest panel CVL-74 / S11) — the design draft's
 * tpl-overview: the adaptive KPI header over a `.grid2` pairing of the digest
 * and the funnel. The funnel renders all six stages including Loyalty as
 * shipped (PRD A2; the draft drew five).
 *
 * Declared deviations from the draft's tpl-overview:
 *  - CARRIED OVER from the pre-S4 dashboard, not drawn in tpl-overview: the
 *    live event stream panel (PRD "Zero/empty state" requires the last-N live
 *    events inline on day one; it stays past day one because the draft has no
 *    other home for it until the Live events view ships) and the share /
 *    install panel below the fold, which is the only place a workspace owner
 *    can reach those actions this epic. Both sit BELOW the pairing: S11 put
 *    the digest back in the left slot the draft drew it in, so the stream —
 *    which had been holding that slot — moved down rather than displacing the
 *    funnel out of the drawn two-column read.
 *  - REMOVED (CVL-80 / T5): the "Invite a teammate" block that used to sit in
 *    that same panel. It handed out a link whose accept path wrote an
 *    email-only membership row, and S1's account gates grant such rows nothing
 *    — so the panel promised a teammate a seat the product could not give.
 *    Teammate seats live on Settings now, and they are real.
 *  - SUBSTITUTED: with no data at all, the funnel's `.grid2` column carries
 *    the install card instead — the draft has no first-run Overview.
 *  - ADDED (CVL-77 / T2): the change-marker panel, directly under the drawn
 *    pairing. Its own deviations from the draft's `tpl-changes` — which is
 *    marked "Coming soon" and draws a Phase-3 pull-request queue this does not
 *    build — are declared in components/change-panel.
 *  - ADDED (CVL-81 / T6): two `.seg` controls in the funnel panel's head —
 *    attribution (last/first touch) and journey (any order / in order, with a
 *    window). The draft draws `.seg` groups in a panel head (tpl-cro, tpl-perf)
 *    but none on the funnel. They live HERE, not on Paid media where the
 *    ticket first placed them, because `/api/reports/attribution` accepts
 *    neither param: the shipped controls belong to `/api/funnel-report`, and
 *    the funnel is drawn on this view. Putting them on a section that would
 *    ignore them is the silent no-op PRD A1 / panel-v2 H4 forbid, and honouring
 *    them there would be the new server logic T6 rules out. Paid media instead
 *    carries a line naming where the control is.
 *  - ADDED with them: a `.note` under the funnel saying what is being counted.
 *    The controls change what a stage number MEANS, so the drawn panel — which
 *    has no note — would otherwise show four different numbers under one
 *    unchanged label.
 *  - The digest panel's own deviations are declared in components/digest-panel.
 *
 * `?stage=<stage_key>` opens that step's drill-down on arrival: it is the
 * target of the digest's conversion rows, which are about one stage transition
 * and had nowhere honest to point before (the CRO view has no funnel panel).
 */
export default function AppPage() {
  const { workspace, loadError } = useWorkspace();
  const [filters, setFilters] = useState<FilterState>(DEFAULT_FILTERS);
  const [events, setEvents] = useState<StreamEvent[]>([]);
  const [streamLoad, setStreamLoad] = useState<StreamLoadState>('loading');
  const [liveArrived, setLiveArrived] = useState(false);
  const [report, setReport] = useState<FunnelReport | null>(null);
  const [reportVersion, setReportVersion] = useState(0);
  const [everHadData, setEverHadData] = useState(false);
  // `/app?stage=interest` — where a digest conversion row lands. Read from
  // window.location in an effect rather than useSearchParams so this page
  // needs no Suspense boundary and renders identically on the server.
  const [deepLinkStage, setDeepLinkStage] = useState<string | null>(null);
  const [mode, setMode] = useState<FunnelMode>(DEFAULT_FUNNEL_MODE);

  // Active filters serialized once — drives both the report fetch and the
  // per-stage drilldown (cache key), so they can never disagree. Memoized on
  // the filter STATE: `rangeFrom` stamps the current millisecond, so
  // recomputing per render would make this a fresh effect dependency every
  // time and the report fetch would re-fire off its own setState forever.
  const query = useMemo(() => filterQuery(filters), [filters]);
  // CVL-81 / T6: the funnel's own params ride on top. Memoized for the same
  // reason and on state only — `applied` must be one stable object per
  // (mode, filters), or `reportQuery` is fresh on every render.
  const applied = useMemo(() => effectiveMode(mode, filters), [mode, filters]);
  const reportQuery = useMemo(() => query + funnelModeQuery(applied), [query, applied]);
  // The drilldown is NOT given them: it has no attribution or ordered mode of
  // its own, so passing them would suggest a scope it does not honour.
  const modeChoosable = attributionApplies(filters);

  useEffect(() => {
    setDeepLinkStage(new URLSearchParams(window.location.search).get('stage'));
  }, []);

  // CVL-135: events that landed BEFORE this page opened come from the poll
  // backfill — the push channel only carries what happens while it's open.
  // The waiting copy is gated on this load succeeding empty, never on a
  // failed request (CVL-132 finding #5).
  const backfillInFlight = useRef(false);
  const backfillRetry = useRef<ReturnType<typeof setTimeout> | null>(null);
  const backfill = useCallback(async () => {
    if (backfillInFlight.current) return;
    backfillInFlight.current = true;
    try {
      const res = await fetch('/api/events/stream?poll=true');
      if (!res.ok) throw new Error(`poll ${res.status}`);
      const data = (await res.json()) as { events: StreamEvent[] };
      setEvents((prev) => mergeStreamEvents(data.events, prev));
      setStreamLoad('ok');
    } catch {
      setStreamLoad('error');
      // The error copy says "retrying" — make that true even when the SSE
      // stream is healthy and onerror will never fire (a lone poll failure
      // was a permanent dead end otherwise). Single slot, cleared on unmount.
      if (backfillRetry.current) clearTimeout(backfillRetry.current);
      backfillRetry.current = setTimeout(() => void backfill(), 5000);
    } finally {
      backfillInFlight.current = false;
    }
  }, []);

  useEffect(() => {
    if (!workspace) return;
    void backfill();
    // Same-origin EventSource sends the signed session cookie automatically —
    // the public write-only key is never used to read.
    const source = new EventSource('/api/events/stream');
    source.onmessage = (msg) => {
      try {
        const event = JSON.parse(msg.data as string) as StreamEvent;
        setEvents((prev) => mergeStreamEvents([event], prev));
        setLiveArrived(true);
      } catch {
        // Ignore malformed frames.
      }
    };
    // EventSource reconnects on its own; what it can't replay is the gap.
    // onerror covers "the drop just happened" (poll may still work over
    // plain HTTP); onopen covers "we're back" — events that landed between
    // the two are what the reconnect backfill closes. Mount's double-fire
    // (backfill() above + onopen) is absorbed by the in-flight guard.
    source.onerror = () => void backfill();
    source.onopen = () => void backfill();
    return () => {
      source.close();
      if (backfillRetry.current) clearTimeout(backfillRetry.current);
    };
  }, [workspace, backfill]);

  // Fetch the funnel report on load, whenever a new live event arrives, and
  // whenever the filters change.
  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    fetch(`/api/funnel-report?funnel_id=${encodeURIComponent(workspace.funnel_id)}${reportQuery}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: FunnelReport | null) => {
        if (!cancelled && data) {
          setReport(data);
          if (data.stages.some((s) => (s.visitors ?? 0) > 0)) setEverHadData(true);
        }
      })
      .catch(() => {
        // Report unavailable — the rest of the dashboard still works.
      });
    return () => {
      cancelled = true;
    };
  }, [workspace, events.length, reportVersion, reportQuery]);

  if (!workspace) {
    return (
      <main className="container">
        <p className="muted">
          {loadError
            ? 'We could not open your workspace. Please refresh the page.'
            : 'Opening your workspace…'}
        </p>
      </main>
    );
  }

  const hasData = report !== null && report.stages.some((s) => (s.visitors ?? 0) > 0);
  // Once the workspace has ever had data, the funnel stays the hero — a
  // filter that matches nothing shows the empty-filter guidance, not the
  // onboarding flow.
  const showFunnel = report !== null && (hasData || everHadData);
  const stageKeys = report?.stages.map((s) => s.stage_key) ?? [];

  return (
    <AppShell
      title="Overview"
      current="/app"
      workspace={workspace}
      filters={filters}
      onFiltersChange={setFilters}
    >
      <KpiRow filters={filters} />

      <div className="grid2">
        <DigestPanel />

        {showFunnel && report ? (
          <div className="panel">
            <div className="panel-h">
              <h2>Funnel</h2>
              <span className="sub">{templateLabel(workspace.template)}</span>
              <div
                className="seg"
                role="group"
                aria-label="Attribution"
                title={
                  modeChoosable
                    ? undefined
                    : 'Pick a source or campaign first — with no filter, both credit the same visits.'
                }
              >
                <button
                  type="button"
                  disabled={!modeChoosable}
                  aria-pressed={applied.attribution === 'last'}
                  onClick={() => setMode((m) => ({ ...m, attribution: 'last' }))}
                >
                  Last touch
                </button>
                <button
                  type="button"
                  disabled={!modeChoosable}
                  aria-pressed={applied.attribution === 'first'}
                  onClick={() => setMode((m) => ({ ...m, attribution: 'first' }))}
                >
                  First touch
                </button>
              </div>
              <div className="seg" role="group" aria-label="Journey">
                <button
                  type="button"
                  aria-pressed={!applied.ordered}
                  onClick={() => setMode((m) => ({ ...m, ordered: false }))}
                >
                  Any order
                </button>
                <button
                  type="button"
                  aria-pressed={applied.ordered}
                  onClick={() => setMode((m) => ({ ...m, ordered: true }))}
                >
                  In order
                </button>
              </div>
              {applied.ordered ? (
                <select
                  aria-label="Journey window"
                  value={applied.windowDays}
                  onChange={(e) =>
                    setMode((m) => ({ ...m, windowDays: Number(e.target.value) }))
                  }
                >
                  {WINDOW_DAY_CHOICES.map((days) => (
                    <option key={days} value={days}>
                      within {days} days
                    </option>
                  ))}
                </select>
              ) : null}
              <a className="more" href="/app/cro">
                Open CRO →
              </a>
            </div>
            <div className="panel-b">
              {!hasData ? (
                <p className="banner-note" style={{ marginTop: 0 }}>
                  Nothing here yet for this filter. Try a wider date range or &lsquo;All
                  sources&rsquo;.
                </p>
              ) : null}
              <FunnelView
                report={report}
                workspaceId={workspace.workspace_id}
                onStructureChanged={() => setReportVersion((v) => v + 1)}
                filterQuery={query}
                initialStage={deepLinkStage}
              />
            </div>
            <div className="note">{countingNote(applied, filters)}</div>
          </div>
        ) : (
          <div className="panel">
            <div className="panel-h">
              <h2>Get your first visitors flowing</h2>
              <span className="sub">one script tag</span>
            </div>
            <div className="panel-b">
              <InstallCard
                installTag={workspace.install_tag}
                publicKey={workspace.public_key}
                variant="hero"
              />
            </div>
          </div>
        )}
      </div>

      {/* CVL-77 / T2: the other half of the digest's loop — the digest says
          what to look at, this says whether what you did about it worked. It
          sits directly under the pairing so the two read as one conversation. */}
      <ChangePanel />

      {/* Not in the draft: the live stream, moved below the drawn pairing when
          the digest took its slot back. */}
      <div className="panel">
        <div className="panel-h">
          <h2>What&apos;s happening right now</h2>
        </div>
        <div className="panel-b">
          <StreamList
            events={events}
            stageKeys={stageKeys}
            loadState={streamLoad}
            liveArrived={liveArrived}
          />
        </div>
      </div>

      <div className="panel">
        <div className="panel-b">
          <ShareSection funnelId={workspace.funnel_id} />
          {showFunnel ? (
            <InstallCard
              installTag={workspace.install_tag}
              publicKey={workspace.public_key}
              variant="details"
            />
          ) : null}
        </div>
      </div>
    </AppShell>
  );
}
