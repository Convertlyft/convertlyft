'use client';

import { useEffect, useMemo, useState } from 'react';
import { filterQuery, type FilterState } from '../filter-bar';

/**
 * Click heatmap (CVL-71 / S8) — the design draft's tpl-cro left panel.
 *
 * What this panel may claim is narrow, and the narrowness is the point.
 *
 * The tracker sends x_pct / y_pct measured against the WINDOW (clientX /
 * innerWidth) with no scroll offset, and the tracker is frozen this epic. So a
 * dot is honestly "where in the browser window someone clicked", drawn over a
 * capture of the page as it first loads — NOT "which element they hit". A
 * click made after scrolling sits at its window position, and that sentence
 * runs DIRECTLY under the frame, before any count: it is the caveat that
 * decides whether a dot means anything, so it cannot be a clause in the small
 * print. The note keeps provenance and the caveats that shrink the counts.
 *
 * Everything else it prints is measured: the date of the capture underneath,
 * the number of clicks it drew, the number it could not pair with this
 * capture, and which page and device class they came from. Nothing is inferred
 * and nothing is filled in.
 *
 * Six states, all served by the API so the view never invents a seventh:
 *   loading      the first fetch is in flight — NOT the pending copy, which
 *                would promise a capture we have not asked about yet
 *   no_site_url  we have no site address, so nothing can be photographed. The
 *                gate is named instead of a 24h promise nobody could keep.
 *   pending      no capture for this page/device yet, or the cron is retrying
 *   failed       three consecutive runs could not photograph the page
 *   no_clicks    a real capture, and nobody clicked on this device in range
 *   ready        the capture with its dots
 * plus an explicit load-error line, because a failed fetch that fell back to
 * "captures render within 24h" would be a promise nobody made.
 */

interface Dot {
  x: number;
  y: number;
  clicks: number;
  people: number;
}

export interface HeatmapReport {
  state: 'no_site_url' | 'pending' | 'failed' | 'no_clicks' | 'ready';
  path: string | null;
  device: 'desktop' | 'mobile';
  paths: Array<{ path: string; captured: string[] }>;
  capture: { url: string; width: number | null; height: number | null; captured_at: string | null } | null;
  dots: Dot[];
  /** How many distinct spots exist; `dots` may be only the busiest of them. */
  spots: number;
  max_clicks: number;
  clicks: { paired: number; unpaired: number };
  dot_grid_pct: number;
  /** CVL-156 S10b — pointer movement over the same capture. */
  /** Optional on the type as well as at the callsite: a cached response from
   *  before this shipped has no `pointer`, and a panel that throws on one is a
   *  worse outcome than a panel that simply draws no attention layer. */
  pointer?: {
    enabled: boolean;
    filtered_out: boolean;
    points: Array<{ x_pct: number; y_pct: number; weight: number }>;
    max_weight: number;
  };
}

type Device = 'desktop' | 'mobile';

const DEVICE_LABEL: Record<Device, string> = { desktop: 'Desktop', mobile: 'Mobile' };

/** Dot size in px, from quietest to hottest — the draft's own 70..150 range. */
const DOT_MIN_PX = 70;
const DOT_MAX_PX = 150;

/**
 * Tallest the capture frame is allowed to be, in px.
 *
 * The frame's aspect ratio comes from the capture's own viewport, so without a
 * cap the Device toggle changes this panel's height about 3.5x: 1280x800 is a
 * ~360px frame in the draft's 1.1fr column, 390x844 is ~1250px — which strands
 * the Friction signals column beside it and pushes this panel's own summary
 * and note a screen below the fold. Capping the HEIGHT and deriving the
 * max-width from the same ratio keeps the image filling the frame exactly, so
 * the percentage-positioned dots stay where the clicks were.
 */
const FRAME_MAX_PX = 560;

/**
 * How old a capture may be before the summary says so.
 *
 * The cron runs daily, so a week without a new one means it has not
 * photographed this page in seven runs — while the dots over it stay as fresh
 * as the date range. A picture with fresh dots and a stale base has to date
 * itself, or it reads as a photograph of today.
 */
const CAPTURE_STALE_DAYS = 7;

function dotSize(clicks: number, max: number): number {
  if (max <= 1) return DOT_MIN_PX;
  const share = (clicks - 1) / (max - 1);
  return Math.round(DOT_MIN_PX + share * (DOT_MAX_PX - DOT_MIN_PX));
}

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
}

/** "9 Aug" — day then month, which is how the date reads out loud here. */
function captureDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

function daysSince(iso: string): number {
  return (Date.now() - Date.parse(iso)) / 86_400_000;
}

const HEATMAP_ICON = (
  <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="14" rx="2" />
    <circle cx="9" cy="10" r="2.5" />
    <circle cx="16" cy="13" r="1.5" />
  </svg>
);

export default function HeatmapPanel({ filters }: { filters: FilterState }) {
  const [device, setDevice] = useState<Device>('desktop');
  const [path, setPath] = useState<string | null>(null);
  const [report, setReport] = useState<HeatmapReport | null>(null);
  const [showAttention, setShowAttention] = useState(true);
  const [loadError, setLoadError] = useState(false);
  // Memoized on the filter STATE — see kpi-row.tsx: a per-render query string
  // carries the current millisecond and turns this effect into a fetch loop.
  const query = useMemo(() => filterQuery(filters), [filters]);

  useEffect(() => {
    let cancelled = false;
    const params = `device=${device}${path ? `&path=${encodeURIComponent(path)}` : ''}${query}`;
    fetch(`/api/reports/heatmap?${params}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((data: HeatmapReport) => {
        if (cancelled) return;
        setReport(data);
        setLoadError(false);
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });
    return () => {
      cancelled = true;
    };
  }, [device, path, query]);

  const paths = report?.paths ?? [];
  const shownPath = report?.path ?? path;
  const capture = report?.capture ?? null;
  const dots = report?.dots ?? [];
  // The control exists only when the lane does. `filtered_out` is the third
  // state and it is stated rather than shown as an empty layer: pointer points
  // carry no UTM, so under a source/campaign filter the honest answer is that
  // this layer cannot be narrowed to match the dots beside it.
  const pointerOn = report?.pointer?.enabled === true;
  const pointerFilteredOut = report?.pointer?.filtered_out === true;
  const showPointer = pointerOn && !pointerFilteredOut && showAttention;
  const unpaired = report?.clicks.unpaired ?? 0;
  // Ratio from the capture's own viewport, and the width that ratio implies at
  // the height cap — so a tall mobile capture becomes a narrow centred frame
  // instead of a 1250px column. See FRAME_MAX_PX.
  const frameStyle =
    capture?.width && capture.height
      ? {
          aspectRatio: `${capture.width} / ${capture.height}`,
          maxWidth: `${Math.round((FRAME_MAX_PX * capture.width) / capture.height)}px`,
        }
      : undefined;
  const capturedAt = capture?.captured_at ?? null;

  return (
    <div className="card">
      <div className="cardhead">
        <h2>Click heatmap</h2>
        {paths.length > 1 ? (
          <select
            aria-label="Page"
            value={shownPath ?? ''}
            onChange={(e) => setPath(e.target.value)}
          >
            {paths.map((option) => (
              <option key={option.path} value={option.path}>
                {option.path}
              </option>
            ))}
          </select>
        ) : (
          <span className="sub">{shownPath ?? 'your busiest pages'}</span>
        )}
        <div className="seg" role="group" aria-label="Device">
          {(['desktop', 'mobile'] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={device === option}
              onClick={() => setDevice(option)}
            >
              {DEVICE_LABEL[option]}
            </button>
          ))}
        </div>
      </div>

      <div>
        {loadError ? (
          <div className="locked">
            {HEATMAP_ICON}
            <h3>We couldn&apos;t load your heatmap</h3>
            <p>Please refresh the page. Nothing is wrong with your site or your snippet.</p>
          </div>
        ) : report === null ? (
          <p className="muted body">
            Loading your heatmap…
          </p>
        ) : report.state === 'failed' ? (
          <div className="locked">
            {HEATMAP_ICON}
            <h3>We couldn&apos;t capture this page</h3>
            <p>
              Check the site is reachable and not blocking robots. We&apos;ll keep trying, and the
              heatmap appears as soon as one capture works.
            </p>
          </div>
        ) : report.state === 'no_site_url' ? (
          <div className="locked">
            {HEATMAP_ICON}
            <h3>We don&apos;t have your site address yet</h3>
            {/* Names the gate AND the control that closes it. Until CVL-80 /
                T5 there was no screen to add a site address after onboarding,
                so this copy could only name the gate; Settings now exists, and
                a state that hides a fix the product ships would be the same
                dead end from the other side. Still no "within 24h" promise —
                that belongs to `pending`, after a capture has been asked for. */}
            <p>
              We ask for it when a workspace is created, and this one has none on file — so there
              is nothing for us to photograph. Add it in{' '}
              <a href="/app/settings">Settings</a>, and your clicks — which are being recorded
              either way — appear over the first capture.
            </p>
          </div>
        ) : report.state === 'pending' ? (
          <div className="locked">
            {HEATMAP_ICON}
            <h3>Captures render within 24h</h3>
            <p>
              We photograph your busiest pages once a day, at{' '}
              {DEVICE_LABEL[device].toLowerCase()} size. Your clicks are already being recorded —
              they appear over the capture as soon as it lands.
            </p>
          </div>
        ) : (
          <>
            {/* CVL-156 S10b. The control is mounted only when the tenant
                switched the lane on, so a workspace that never enabled pointer
                capture sees no toggle rather than one that does nothing. When
                a source/campaign filter is applied the layer cannot be narrowed
                to match the dots — points carry no UTM — so the panel says that
                instead of drawing a layer describing a different population. */}
            {pointerOn ? (
              <div className="hm-controls">
                {pointerFilteredOut ? (
                  <span className="note">
                    Attention is not shown while a source or campaign filter is applied — pointer
                    movement carries no campaign, so it cannot be narrowed to match these clicks.
                  </span>
                ) : (
                  <label>
                    <input
                      type="checkbox"
                      checked={showAttention}
                      onChange={(e) => setShowAttention(e.target.checked)}
                    />{' '}
                    Show where people moved
                  </label>
                )}
              </div>
            ) : null}
            <div
              className="hm"
              style={frameStyle}
              role="img"
              aria-label={
                report.state === 'ready'
                  ? `Click heatmap over a capture of ${shownPath}, ${DEVICE_LABEL[device].toLowerCase()} size: ${count(report.clicks.paired, 'click', 'clicks')} in this range.`
                  : `Capture of ${shownPath}, ${DEVICE_LABEL[device].toLowerCase()} size. No clicks from this device in this range.`
              }
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={capture!.url} alt="" />
              {/* CVL-156 S10b. Pointer movement UNDER the click dots: a click
                  is the finding and attention is the context, so the context
                  never obscures the finding. Rendered only when the tenant
                  switched the lane on — a control for a lane nobody enabled is
                  a dead affordance, and this panel does not ship those. */}
              {showPointer
                ? (report.pointer?.points ?? []).map((p) => (
                    <div
                      key={`p-${p.x_pct}-${p.y_pct}`}
                      className="pointer-spot"
                      style={{
                        left: `${p.x_pct}%`,
                        top: `${p.y_pct}%`,
                        opacity: Math.max(0.08, Math.min(0.5, (p.weight / (report.pointer?.max_weight || 1)) * 0.5)),
                      }}
                    />
                  ))
                : null}
              {dots.map((dot) => {
                const size = dotSize(dot.clicks, report.max_clicks);
                return (
                  <div
                    key={`${dot.x}-${dot.y}`}
                    className="spot"
                    style={{
                      left: `${dot.x}%`,
                      top: `${dot.y}%`,
                      width: size,
                      height: size,
                    }}
                  />
                );
              })}
            </div>
            {/* The caveat that decides whether a dot means anything sits
                directly under the picture, in its own sentence, BEFORE any
                count — not as one clause of the note below. On a page whose
                own Top-pages row reports people reading well down it, a large
                share of these dots sit over whatever happened to be at that
                window position at first paint. */}
            {report.state === 'ready' ? (
              <p className="muted body">
                Dots show where in the window people clicked — a click made after scrolling sits at
                its window position, not on the element it hit.
              </p>
            ) : null}
            <p className="muted body">
              {/* The base is dated because the dots are not: the range above
                  can be today while this photograph is weeks old. */}
              {capturedAt ? `Captured ${captureDate(capturedAt)}` : 'Capture date unknown'}
              {capturedAt && daysSince(capturedAt) > CAPTURE_STALE_DAYS
                ? ` — over ${CAPTURE_STALE_DAYS} days ago, so your page may have changed since.`
                : '.'}{' '}
              {report.state === 'no_clicks' ? (
                <>Nobody clicked this page from a {DEVICE_LABEL[device].toLowerCase()} in this range.</>
              ) : (
                <>
                  {count(report.clicks.paired, 'click', 'clicks')} in this range, across{' '}
                  {count(report.spots, 'spot', 'spots')}. The busiest drew{' '}
                  {count(report.max_clicks, 'click', 'clicks')}.
                  {report.spots > dots.length
                    ? ` Drawing the ${dots.length.toLocaleString('en-US')} busiest.`
                    : ''}
                </>
              )}
            </p>
          </>
        )}
      </div>

      {/* Provenance and the shape of the grid. The caveat that decides whether
          a dot is real was promoted out of here to the line under the frame. */}
      <div className="note">
        Screenshots are captured from our side — no iframe needed, and the capture is your page as
        it first loads. Clicks only ever overlay a capture from the same device type. Clicks are
        grouped into squares {report?.dot_grid_pct ?? 2}% of the window wide, so one control can
        fall across two spots.
        {/* The tracker suppresses the click autocapture on every third click of
            a rage burst and records a rage signal instead, and that signal
            carries pixel coordinates rather than the percentages this overlay
            needs — so the hottest spots are exactly the ones drawn short. The
            Friction signals panel beside this one names those clicks, and the
            two must not contradict each other on screen. */}{' '}
        Rapid repeat clicks on one control are recorded as a rage signal instead and are not all
        drawn here, so a hot spot can read lower than it was.
        {unpaired > 0
          ? ` ${count(unpaired, 'click', 'clicks')} on this page came from another kind of device and need their own capture, so they are not drawn here.`
          : ''}
      </div>
    </div>
  );
}
