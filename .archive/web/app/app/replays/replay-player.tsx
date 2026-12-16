'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  buildTimeline,
  frameAt,
  keyMoments,
  readText,
  type ReplayEvent,
  type ReplayFrame,
  type ReplayNode,
} from '../../../lib/replay-frames';
import { REPLAY_RETENTION_DAYS } from '@convertlyft/db/replay-retention';

/**
 * The session replay player.
 *
 * HONEST ABOUT WHAT IT IS. The recorder captures structure and interaction, not
 * appearance — no stylesheets, no image bytes, no typed values ever leave the
 * page (`packages/tracker/src/replay.ts`). So this does not pretend to be a
 * video of the visitor's screen. It draws the DOM as a labelled outline at the
 * scrubbed moment, plus where they clicked, how far they had scrolled, and which
 * field they were filling and how far. A player that faked a visual replay from
 * this data would be inventing the part it does not have.
 *
 * IT NEVER BUILDS REAL MARKUP FROM THE RECORDING. The tree is customer-page
 * content: tag names, ids, classes and text from arbitrary third-party sites.
 * Every node is rendered as a plain `div`/`span` with the tag name printed as
 * TEXT, so nothing in a recording can become an element, an attribute or a
 * script in this dashboard. There is no `innerHTML` path here and there must
 * never be one.
 *
 * Frames are rebuilt from the last full snapshot on every seek rather than
 * stepped incrementally, so scrubbing backwards shows exactly what scrubbing
 * forwards showed — see `frameAt`.
 */

const RENDER_MAX_DEPTH = 14;
const TICK_MS = 100;
const SPEEDS = [1, 2, 4] as const;

interface PlaybackResponse {
  session_id: string;
  started_at: string;
  ended_at: string;
  truncated: boolean;
  chunk_limited: boolean;
  retention_cut: boolean;
  duration_ms: number;
  viewport: { w: number; h: number } | null;
  event_count: number;
  chunk_count: number;
  events: ReplayEvent[];
  fidelity: 'structural';
}

/**
 * The playhead, in units that survive a recording that ran for weeks.
 *
 * The list learned hours and days at b801a36 and this clock did not, on
 * exactly the rows `last_at` ordering promotes to the top: a 20-day session
 * printed `0:00 / 28860:00` here and in every Moments label while its own row
 * read `20d 1h recorded`. Two clocks on one recording, one of them unreadable.
 * `m:ss` is kept below the hour because that is what a playhead reads like.
 */
function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const seconds = String(total % 60).padStart(2, '0');
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}:${seconds}`;
  const hours = Math.floor(minutes / 60);
  const mmss = `${String(minutes % 60).padStart(2, '0')}:${seconds}`;
  return hours < 24 ? `${hours}:${mmss}` : `${Math.floor(hours / 24)}d ${hours % 24}:${mmss}`;
}

function label(node: ReplayNode): string {
  let out = node.tag ?? 'node';
  if (node.id) out += `#${node.id}`;
  const first = (node.class ?? '').trim().split(/\s+/).filter(Boolean)[0];
  if (first) out += `.${first}`;
  return out;
}

function Node({
  node,
  depth,
  frame,
}: {
  node: ReplayNode;
  depth: number;
  frame: ReplayFrame;
}): React.ReactElement | null {
  if (node.t === 'text') {
    const text = readText(node.v);
    if (text.masked) {
      if (text.length === 0) return null;
      return (
        <span
          title={`${text.length} characters, not captured`}
          style={{
            display: 'inline-block',
            height: '0.7em',
            width: `${Math.min(text.length, 60) * 0.42}em`,
            background: 'currentColor',
            opacity: 0.22,
            borderRadius: 2,
            verticalAlign: 'middle',
          }}
        />
      );
    }
    return <span className="nodetext">{text.text}</span>;
  }

  const clicked = frame.cursor?.node === node.i;
  const typing = frame.typing?.node === node.i;

  if (node.skipped) {
    return (
      <div className="node skipped" style={boxStyle(depth, false, false)}>
        {label(node)} — excluded from capture
      </div>
    );
  }

  if (node.masked_media) {
    return (
      <div className="node" style={boxStyle(depth, clicked, typing)}>
        <span className="nodemeta">{label(node)}</span>
        <div
          style={{
            width: Math.min(node.w ?? 80, 320),
            height: Math.min(node.h ?? 40, 180),
            background: 'currentColor',
            opacity: 0.1,
            borderRadius: 4,
            display: 'grid',
            placeItems: 'center',
            fontSize: 11,
          }}
        >
          {node.w ?? '?'}×{node.h ?? '?'}
        </div>
      </div>
    );
  }

  if (node.input_type !== undefined) {
    // The frame's fill first, the snapshot's second. `value_len` is only ever
    // written when the node is serialized, and typing changes `input.value` —
    // a property the observer does not watch — so the snapshot's number never
    // moves. On its own it drew a field filled to 40 characters as `empty` for
    // the whole recording, on exactly the question a form-abandonment
    // recording is opened to answer.
    const filled = frame.fills.get(node.i) ?? node.value_len ?? 0;
    return (
      <div className="node" style={boxStyle(depth, clicked, typing)}>
        <span className="nodemeta">
          {label(node)} · {node.input_type}
          {typing ? ' · typing' : ''}
        </span>
        <div
          style={{
            border: '1px solid currentColor',
            borderRadius: 4,
            opacity: typing ? 1 : 0.55,
            padding: '2px 6px',
            minWidth: 120,
            fontSize: 12,
            letterSpacing: 2,
          }}
        >
          {filled > 0 ? '•'.repeat(Math.min(filled, 32)) : <span className="faint">empty</span>}
          {filled > 32 ? ` +${filled - 32}` : ''}
        </div>
      </div>
    );
  }

  const children = node.c ?? [];
  if (depth >= RENDER_MAX_DEPTH && children.length > 0) {
    return (
      <div className="node" style={boxStyle(depth, clicked, typing)}>
        <span className="nodemeta">{label(node)}</span>
        <span className="faint">… {children.length} nested nodes not drawn</span>
      </div>
    );
  }

  return (
    <div className="node" style={boxStyle(depth, clicked, typing)}>
      <span className="nodemeta">{label(node)}</span>
      {children.map((child) => (
        <Node key={child.i} node={child} depth={depth + 1} frame={frame} />
      ))}
    </div>
  );
}

function boxStyle(depth: number, clicked: boolean, typing: boolean): React.CSSProperties {
  // Only what is COMPUTED. The box's layout, spacing and radius are static and
  // live in `.v9.v9 .tree .node`; what cannot be a stylesheet is the state the
  // recording puts this node in and how deep it sits.
  return {
    borderLeftStyle: typing ? 'dashed' : 'solid',
    borderLeftColor: clicked || typing ? 'var(--text)' : 'var(--muted)',
    background: clicked ? 'var(--bg)' : 'transparent',
    opacity: depth > 8 ? 0.75 : 1,
  };
}

export default function ReplayPlayer({ sessionId }: { sessionId: string }): React.ReactElement {
  const [data, setData] = useState<PlaybackResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [t, setT] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1);
  const raf = useRef<number | null>(null);

  useEffect(() => {
    let live = true;
    setData(null);
    setError(null);
    setT(0);
    setPlaying(false);
    void (async () => {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/replay`);
        if (!live) return;
        if (res.status === 404) {
          // Two different refusals, and the player must not merge them. The
          // opaque 404 deliberately covers expired / another tenant's / never
          // existed, so retention is named as the WINDOW without claiming it
          // is what happened. `unplayable` is a recording that is still here
          // and simply stored nothing readable — calling that an expiry told
          // the owner their data was deleted on schedule when it was not.
          const reason = await res
            .json()
            .then((body: unknown) => (body as { reason?: string }).reason)
            .catch(() => undefined);
          setError(
            reason === 'unplayable'
              ? 'This recording was stored, but nothing in it could be read, so there is nothing to play.'
              : `We could not open this recording. Recordings are kept for ${REPLAY_RETENTION_DAYS} days, so it may have passed that window.`,
          );
          return;
        }
        if (!res.ok) {
          setError('That recording could not be loaded.');
          return;
        }
        setData((await res.json()) as PlaybackResponse);
      } catch {
        if (live) setError('That recording could not be loaded.');
      }
    })();
    return () => {
      live = false;
    };
  }, [sessionId]);

  const timeline = useMemo(() => (data ? buildTimeline(data.events) : null), [data]);
  const frame = useMemo(() => (timeline ? frameAt(timeline, t) : null), [timeline, t]);
  const moments = useMemo(() => (timeline ? keyMoments(timeline) : []), [timeline]);
  const duration = timeline?.duration_ms ?? 0;

  useEffect(() => {
    if (!playing || duration === 0) return;
    let last = performance.now();
    const step = (now: number): void => {
      const advanced = (now - last) * speed;
      last = now;
      setT((prev) => {
        const next = prev + advanced;
        if (next >= duration) {
          setPlaying(false);
          return duration;
        }
        return next;
      });
      raf.current = window.setTimeout(() => raf.current && step(performance.now()), TICK_MS) as unknown as number;
    };
    raf.current = window.setTimeout(() => step(performance.now()), TICK_MS) as unknown as number;
    return () => {
      if (raf.current) window.clearTimeout(raf.current);
    };
  }, [playing, speed, duration]);

  const jump = useCallback((ms: number) => {
    setPlaying(false);
    setT(ms);
  }, []);

  if (error) return <p className="note">{error}</p>;
  // Loading is not empty, and it is not a finding either — its own primitive.
  if (!data || !timeline || !frame) return <p className="loading">Loading the recording…</p>;

  return (
    <div className="stack">
      <div className="cardhead">
        <div>
          <strong>{clock(t)}</strong> <span className="faint">/ {clock(duration)}</span>
          {frame.url ? <span className="badge gray">{frame.url}</span> : null}
        </div>
        <div className="seg" role="group" aria-label="Playback">
          <button type="button" onClick={() => setPlaying((p) => !p)} aria-pressed={playing}>
            {playing ? 'Pause' : 'Play'}
          </button>
          {SPEEDS.map((s) => (
            <button key={s} type="button" onClick={() => setSpeed(s)} aria-pressed={speed === s}>
              {s}×
            </button>
          ))}
        </div>
      </div>

      <input
        type="range"
        min={0}
        max={Math.max(duration, 1)}
        value={t}
        step={50}
        aria-label="Scrub the recording"
        className="scrub"
        onChange={(e) => jump(Number(e.target.value))}
      />

      <p className="note">
        Structure and interaction, not appearance — the recorder never captures stylesheets, image
        bytes or typed values. Text is stored as a length only, so it is drawn as a bar. {data.event_count}{' '}
        events over {data.chunk_count} chunks.
        {data.truncated ? ' This recording hit its size ceiling and stops early.' : ''}
        {/* Two different facts, so two different sentences: `truncated` means
            the RECORDING stopped, this means the read did. Presenting a cut
            replay as the whole one would misplace where the visitor left. */}
        {data.chunk_limited
          ? ` Only the first ${data.chunk_count} chunks are shown — this recording is longer than one playback reads.`
          : ''}
        {/* And a third: the recording is still inside the window because it was
            written to recently, but its opening is not. The clock below starts
            at the earliest part still kept, so without this sentence the reader
            takes the middle of a session for its beginning. */}
        {data.retention_cut
          ? ` The earliest part of this session is past the ${REPLAY_RETENTION_DAYS}-day window and is no longer kept, so playback starts partway through it.`
          : ''}
      </p>

      <div className="split">
        <div className="card">
          <div className="cardhead">
            <h2>Page structure</h2>
            <span className="meta">
              scrolled {frame.scroll_y}px · {frame.patches_applied} patches applied
            </span>
          </div>
          <div className="scroll tree">
            {frame.tree ? (
              <Node node={frame.tree} depth={0} frame={frame} />
            ) : (
              <p className="note">No snapshot had arrived yet at this moment.</p>
            )}
          </div>
        </div>

        <div className="stack">
          <div className="card">
            <div className="cardhead">
              <h2>Viewport</h2>
              <span className="meta">
                {data.viewport ? `${data.viewport.w}×${data.viewport.h}` : 'size not recorded'}
              </span>
            </div>
            <div>
              {data.viewport ? (
                // Only the aspect ratio and the marker's position are inline:
                // both come from the recording and no stylesheet can know them.
                <div
                  className="viewport"
                  style={{ aspectRatio: `${data.viewport.w} / ${data.viewport.h}` }}
                >
                  {frame.cursor ? (
                    <span
                      className="cursor"
                      title={`Click at ${frame.cursor.x}, ${frame.cursor.y}`}
                      style={{
                        left: `${(frame.cursor.x / data.viewport.w) * 100}%`,
                        top: `${(frame.cursor.y / data.viewport.h) * 100}%`,
                      }}
                    />
                  ) : null}
                </div>
              ) : (
                <p className="note">The opening frame did not record a viewport size.</p>
              )}
            </div>
          </div>

          <div className="card">
            <div className="cardhead">
              <h2>Moments</h2>
              <span className="meta">{moments.length}</span>
            </div>
            <div className="scroll short">
              <ul className="list">
                {moments.map((moment, i) => (
                  <li key={`${moment.t_ms}-${i}`} className="item">
                    <button type="button" className="rowbtn" onClick={() => jump(moment.t_ms)}>
                      <span className="when">{clock(moment.t_ms)}</span>
                      <span>{moment.label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
