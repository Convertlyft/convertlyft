'use client';

import { useEffect, useState } from 'react';
import PathRuleEditor from './components/path-rule-editor';
import { stageColor } from './funnel-style';
import { money } from './kpi-row';

export interface ReportStage {
  stage_key: string;
  stage_name: string;
  position: number;
  /** Null when `state` is `not_set_up` — never shown as "0 people". */
  visitors: number | null;
  conversion_from_previous: number | null;
  revenue_total: number | null;
  state: 'ok' | 'not_set_up';
  reason: string | null;
  leakiest: boolean;
  /** CVL-318: nothing maps to this step, so it stays empty however much
   *  traffic arrives. Not the same fact as "nobody has got here yet". */
  unreachable: boolean;
  /** CVL-326: mapped, and nothing has ever landed here — not once, ever.
   *  Not the same fact as "none in the window you are looking at". */
  never_stamped: boolean;
}

export interface FunnelReport {
  funnel_id: string;
  window: { from: string | null; to: string | null };
  threshold: number;
  sufficient_data: boolean;
  revenue_total: number | null;
  loyalty: {
    purchasers: number;
    repurchasers: number;
    repurchase_rate: number | null;
    time_to_second_order_median_hours: number | null;
  };
  stages: ReportStage[];
}

interface Drilldown {
  stage_key: string;
  top_sources: Array<{ source: string; visitors: number }>;
  event_counts: Array<{ event_key: string; count: number }>;
  trend: Array<{ date: string; visitors: number }>;
  abandonment: {
    intent_visitors: number;
    purchased_visitors: number;
    abandoned_visitors: number;
    abandonment_rate: number | null;
  } | null;
}

function pct(conversion: number | null): string | null {
  if (conversion === null) return null;
  return `${Math.round(conversion * 100)}%`;
}

/**
 * CVL-326: has anything above this step actually collected people?
 *
 * [removed when published: a note that named a real site or a private business detail]
 * `checkout_start` 2, `purchase` never once. A funnel firing three steps deep
 * and stopping is a different statement from one nobody has entered, and only
 * the first is worth telling an owner to look at.
 */
function anyEarlierStageHasTraffic(stages: ReportStage[], index: number): boolean {
  return stages.slice(0, index).some((s) => (s.visitors ?? 0) > 0);
}

/** Counts print like every other surface's (kpi-row, paid): en-US separators. */
function count(value: number): string {
  return value.toLocaleString('en-US');
}

/** Money goes through the ONE formatter the KPI row and Paid media already use
 *  (kpi-row's money). The report's revenue_total carries no currency dimension
 *  yet — stageRevenueSums is currency-blind — so USD keeps the symbol this
 *  page has always shown until the per-currency read lands (PRD "Revenue"). */
function revenue(amount: number): string {
  return money(amount, 'USD');
}

/**
 * Vertical funnel: 6 tapering bars (light to deep blue as stages descend),
 * conversion chips between them, amber ring on the leak. The banner names
 * the stage most people are lost on the way TO; clicking it (or any bar)
 * opens that stage's drill-down. "Customize steps" renames/reorders stages
 * (positions only — past data stays attributed by stage_id).
 *
 * `initialStage` opens one of those drill-downs on arrival (CVL-74): a digest
 * conversion row links here with the step it is about, so the sentence lands
 * on the numbers behind it rather than on a view the reader has to search.
 */
export default function FunnelView({
  report,
  workspaceId,
  onStructureChanged,
  filterQuery,
  initialStage,
}: {
  report: FunnelReport;
  workspaceId: string;
  onStructureChanged: () => void;
  /** Active filters serialized for the drilldown fetch (`from=…&source=…`). */
  filterQuery: string;
  /** Stage key to open on arrival, from `/app?stage=…`. Ignored when this
   *  funnel has no such stage. */
  initialStage?: string | null;
}) {
  const [openStage, setOpenStage] = useState<string | null>(null);
  // Keyed by stage AND filters — a filter change must not serve stale data.
  const [drilldowns, setDrilldowns] = useState<Record<string, Drilldown>>({});
  const [customStages, setCustomStages] = useState<Array<{ id: string; name: string }> | null>(
    null,
  );
  // The path-rule editor (S3) mounts only once the section is open, so its
  // mappings fetch never runs for people who don't open it.
  const [stepsOpen, setStepsOpen] = useState(false);
  const max = Math.max(1, ...report.stages.map((s) => s.visitors ?? 0));

  const leakyStage = report.stages.find((s) => s.leakiest) ?? null;

  function loadDrilldown(stageKey: string) {
    const cacheKey = `${stageKey}|${filterQuery}`;
    if (drilldowns[cacheKey]) return;
    fetch(
      `/api/funnel-report/drilldown?funnel_id=${encodeURIComponent(report.funnel_id)}&stage_key=${encodeURIComponent(stageKey)}${filterQuery}`,
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((data: Drilldown | null) => {
        if (data) setDrilldowns((prev) => ({ ...prev, [cacheKey]: data }));
      })
      .catch(() => {
        // Drill-down unavailable — the funnel itself still works.
      });
  }

  function toggle(stageKey: string) {
    const next = openStage === stageKey ? null : stageKey;
    setOpenStage(next);
    if (next) loadDrilldown(next);
  }

  // The deep-linked stage arrives a render after mount (the page reads it from
  // window.location, which is not available while rendering on the server), so
  // this runs on the value rather than seeding useState with it.
  useEffect(() => {
    if (!initialStage) return;
    if (!report.stages.some((s) => s.stage_key === initialStage)) return;
    setOpenStage(initialStage);
    loadDrilldown(initialStage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialStage]);

  function loadCustomStages() {
    if (customStages !== null) return;
    fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((bundle) => {
        const funnel = bundle?.funnels?.find(
          (f: { id: string }) => f.id === report.funnel_id,
        );
        if (funnel) {
          setCustomStages(
            funnel.stages.map((s: { id: string; name: string }) => ({ id: s.id, name: s.name })),
          );
        }
      })
      .catch(() => {
        // Leave the section closed; the funnel still renders.
      });
  }

  async function saveStageName(id: string, name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    await fetch(`/api/stages/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: trimmed }),
    }).catch(() => {});
    onStructureChanged();
  }

  async function moveStage(index: number, direction: -1 | 1) {
    if (!customStages) return;
    const target = index + direction;
    if (target < 0 || target >= customStages.length) return;
    const next = [...customStages];
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved!);
    setCustomStages(next);
    await fetch('/api/stages/reorder', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ funnel_id: report.funnel_id, stage_ids: next.map((s) => s.id) }),
    }).catch(() => {});
    onStructureChanged();
  }

  return (
    <div>
      {leakyStage ? (
        <button className="banner-warn" onClick={() => toggle(leakyStage.stage_key)}>
          Most people drop off before <strong>{leakyStage.stage_name}</strong> —{' '}
          {Math.round((1 - (leakyStage.conversion_from_previous ?? 1)) * 100)}% of visitors
          don&apos;t make it here. <span style={{ color: 'var(--accent)' }}>See why →</span>
        </button>
      ) : !report.sufficient_data ? (
        <p className="banner-note">Not enough data yet — keep sharing your site.</p>
      ) : null}

      {report.stages.map((stage, index) => {
        const width = Math.max(6, Math.round(((stage.visitors ?? 0) / max) * 100));
        const conversion = pct(stage.conversion_from_previous);
        const open = openStage === stage.stage_key;
        const drill = drilldowns[`${stage.stage_key}|${filterQuery}`];
        return (
          <div key={stage.stage_key} className="funnel-stage">
            <button className="funnel-bar-btn" onClick={() => toggle(stage.stage_key)}>
              <div
                className={`funnel-bar${stage.leakiest ? ' funnel-bar-leak' : ''}`}
                style={{ width: `${width}%`, background: stageColor(index) }}
              >
                <span className="funnel-bar-row">
                  <strong>{stage.stage_name}</strong>
                  <span>
                    {stage.visitors === null
                      ? 'Not set up'
                      : `${count(stage.visitors)} ${stage.visitors === 1 ? 'person' : 'people'}`}
                  </span>
                </span>
              </div>
            </button>

            {stage.position === 1 ? (
              <p className="stage-caption">Everyone starts here.</p>
            ) : stage.unreachable ? (
              /* CVL-318. Three states, three sentences — and this one is a
                 SETUP fact, so it must not wear a percentage. "0% moved on"
                 here is arithmetically true over a denominator that cannot
                 move, and it reads as a finding about the owner's visitors.
                 `--amber` is the dark palette's own leak/warn token, already
                 the warn banner's; the voice law's `#b45309` is a LIGHT-theme
                 text value and `84-dark-primary-theme` bans that literal. An
                 unfinished step is a leak, not a break, so never red. */
              <span className="conversion-chip" style={{ color: 'var(--amber)' }}>
                Nothing sends people to this step yet, so it stays empty however many visit.
              </span>
            ) : stage.never_stamped ? (
              /* CVL-326. Mapped, and nothing has ever landed here — not once,
                 ever. Distinct from the empty-window case below, which is what
                 this used to be told as.

                 What we may say is that WE have never recorded it. Whether it
                 happened is not ours to claim: `.claude/rules/voice.md` —
                 "No purchases have ever been recorded" is true, "no purchases
                 happened" is not. The second clause appears only when an
                 earlier step has traffic, because "people are reaching the
                 steps before it" is the thing that makes this worth a look
                 rather than an idle funnel. */
              <span className="conversion-chip" style={{ color: 'var(--amber)' }}>
                We have never recorded anything reaching this step, so it is not set up to count
                anyone yet — that is not the same as nobody getting here.
                {anyEarlierStageHasTraffic(report.stages, index)
                  ? ' People are reaching the steps before it, so this is worth checking.'
                  : ''}
              </span>
            ) : (
              <span className="conversion-chip">
                {conversion !== null ? `${conversion} moved on` : 'No one at the previous step yet.'}
              </span>
            )}

            {stage.revenue_total !== null && stage.visitors !== null ? (
              <p className="stage-caption">
                {revenue(stage.revenue_total)} from {count(stage.visitors)}{' '}
                {stage.visitors === 1 ? 'buyer' : 'buyers'}.
              </p>
            ) : null}

            {stage.stage_key === 'loyalty' ? (
              <p className="stage-caption">
                People who told a friend or left a review after buying.
                {report.loyalty.purchasers > 0 ? (
                  <>
                    {' '}
                    {count(report.loyalty.repurchasers)} out of {count(report.loyalty.purchasers)}{' '}
                    {report.loyalty.purchasers === 1 ? 'buyer' : 'buyers'} came back for more.
                    {report.loyalty.time_to_second_order_median_hours !== null
                      ? ` They typically buy again within ${
                          report.loyalty.time_to_second_order_median_hours
                        } ${
                          report.loyalty.time_to_second_order_median_hours === 1 ? 'hour' : 'hours'
                        }.`
                      : ''}
                  </>
                ) : null}
              </p>
            ) : null}

            {open ? (
              <div
                style={{
                  margin: '4px 0 12px 8px',
                  fontSize: 14,
                  background: 'var(--bg)',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  padding: '12px 16px',
                }}
              >
                {!drill ? (
                  <p style={{ margin: 0 }} className="muted">
                    Loading details…
                  </p>
                ) : (
                  <>
                    {drill.abandonment && drill.abandonment.abandonment_rate !== null ? (
                      <p className="banner-warn" style={{ margin: '0 0 8px', padding: '8px 12px' }}>
                        {count(drill.abandonment.abandoned_visitors)}{' '}
                        {drill.abandonment.abandoned_visitors === 1 ? 'person' : 'people'} showed
                        buying intent but didn&apos;t purchase — that&apos;s{' '}
                        {(drill.abandonment.abandonment_rate * 100).toFixed(1)}% walking away at
                        the last step.
                      </p>
                    ) : null}
                    <p style={{ margin: '0 0 4px' }}>
                      <strong>Where they came from</strong>
                    </p>
                    {drill.top_sources.length === 0 ? (
                      <p style={{ margin: '0 0 8px' }} className="muted">
                        No one yet.
                      </p>
                    ) : (
                      <ul style={{ margin: '0 0 8px', paddingLeft: 20 }}>
                        {drill.top_sources.map((s) => (
                          <li key={s.source}>
                            {s.source} — {count(s.visitors)} {s.visitors === 1 ? 'person' : 'people'}
                          </li>
                        ))}
                      </ul>
                    )}
                    <p style={{ margin: '0 0 4px' }}>
                      <strong>What they did</strong>
                    </p>
                    {drill.event_counts.length === 0 ? (
                      <p style={{ margin: '0 0 8px' }} className="muted">
                        Nothing yet.
                      </p>
                    ) : (
                      <ul style={{ margin: '0 0 8px', paddingLeft: 20 }}>
                        {drill.event_counts.map((e) => (
                          <li key={e.event_key}>
                            {e.event_key} — {count(e.count)} {e.count === 1 ? 'time' : 'times'}
                          </li>
                        ))}
                      </ul>
                    )}
                    {drill.trend.length > 0 ? (
                      <>
                        <p style={{ margin: '0 0 4px' }}>
                          <strong>Per day</strong>
                        </p>
                        {drill.trend.map((d) => {
                          const dayMax = Math.max(...drill.trend.map((t) => t.visitors));
                          return (
                            <div key={d.date} style={{ marginBottom: 2 }}>
                              <span className="muted">{d.date.slice(5)}</span>{' '}
                              <span
                                style={{
                                  display: 'inline-block',
                                  height: 10,
                                  width: `${Math.max(4, (d.visitors / dayMax) * 120)}px`,
                                  background: '#7dd3b0',
                                  borderRadius: 2,
                                  verticalAlign: 'middle',
                                }}
                              />{' '}
                              {count(d.visitors)}
                            </div>
                          );
                        })}
                      </>
                    ) : null}
                  </>
                )}
              </div>
            ) : null}
          </div>
        );
      })}

      <details style={{ marginTop: 20 }} onToggle={(e) => setStepsOpen(e.currentTarget.open)}>
        <summary onClick={loadCustomStages}>Customize steps</summary>
        <p className="muted small">Rename a step or change its order. Your past data stays put.</p>
        {customStages === null ? (
          <p className="muted small">Loading…</p>
        ) : (
          customStages.map((stage, index) => (
            <div
              key={stage.id}
              style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}
            >
              <input
                defaultValue={stage.name}
                maxLength={60}
                onBlur={(e) => {
                  if (e.target.value.trim() && e.target.value.trim() !== stage.name) {
                    saveStageName(stage.id, e.target.value);
                  }
                }}
                className="input"
                style={{ fontSize: 14, padding: '6px 10px' }}
              />
              <button
                onClick={() => moveStage(index, -1)}
                disabled={index === 0}
                aria-label={`Move ${stage.name} up`}
                className="btn btn-ghost"
                style={{ padding: '4px 10px' }}
              >
                ↑
              </button>
              <button
                onClick={() => moveStage(index, 1)}
                disabled={index === customStages.length - 1}
                aria-label={`Move ${stage.name} down`}
                className="btn btn-ghost"
                style={{ padding: '4px 10px' }}
              >
                ↓
              </button>
            </div>
          ))
        )}
        {stepsOpen ? <PathRuleEditor stages={report.stages} onSaved={onStructureChanged} /> : null}
      </details>
    </div>
  );
}
