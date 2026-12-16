'use client';

import { useEffect, useState } from 'react';
import AppShell from '../components/app-shell';
import { useWorkspace } from '../use-workspace';
import ReplayPlayer from './replay-player';
import type { ReplayRecordingSummary } from '@convertlyft/db';
import { REPLAY_RETENTION_DAYS } from '@convertlyft/db/replay-retention';

/**
 * CVL-204. Every retention sentence on this page is built from the SAME
 * constant the sweep deletes on (`packages/db/src/replay.ts`). The window used
 * to be the literal "30" typed into six strings here and into the sweep
 * separately, so changing the policy in one place would have left this page
 * asserting the old number as fact — and this page's claims are the reason the
 * sweep exists at all.
 */
const RETENTION = `${REPLAY_RETENTION_DAYS}-day`;
const RETENTION_WINDOW = `${REPLAY_RETENTION_DAYS}-day window`;

/**
 * Session replays — the read surface for a store that had none.
 *
 * Recording went unsampled on 2026-08-14 and `replayPlayback` had existed since
 * S9b, but no route and no component ever called it: every session was being
 * recorded and none could be opened. This view is that gap closed.
 *
 * What it deliberately does NOT claim:
 *  - It is not a video. The recorder stores structure and interaction only, so
 *    the player draws an outline of the DOM rather than a picture of the page.
 *    The note under the scrubber says so on every recording, because a viewer
 *    who expects a screen recording will otherwise read the outline as a bug.
 *  - It does not rank or score sessions. There is no "interesting session"
 *    model here and inventing one would be a claim the data does not support;
 *    the list is most-recently-active first, with the facts each row carries.
 *  - It does not pretend the whole archive is on screen. There is no
 *    pagination, so the header says how many recordings cannot be opened from
 *    here rather than letting a true count imply reachability.
 *
 * Rows come from `/api/replays`, which is member-gated and scoped to the
 * caller's own workspace — never a reader key, because these are per-individual
 * recordings rather than aggregates.
 */

/**
 * Hours and days, because the rows that reach them are now the ones at the top.
 *
 * A recording is keyed on (workspace, session) and the session id is
 * cookie-backed, so a kiosk tab or a polling widget keeps one recording alive
 * for weeks — and the list is ordered by last activity, so that row leads. Two
 * [removed when published: a note that named a real site or a private business detail]
 */
function clock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
  return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/**
 * The stored size, with no floor under it.
 *
 * `Math.max(1, …)` made every recording below 1,500 bytes read `1 KB` and a
 * row whose `bytes` is 0 read `1 KB` too — observed in the browser as "2001
 * chunks · 1 KB". Rounding a real number is fine; a minimum nothing measured
 * is the one figure on this screen no query produced. Under a kilobyte it says
 * bytes, including zero, because zero stored bytes against a chunk count is a
 * fact about the recording and not the formatter's to hide.
 */
function kb(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  if (bytes >= 1_000) return `${Math.round(bytes / 1000)} KB`;
  return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
}

function when(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

/**
 * What the header is allowed to say.
 *
 * `total` is counted by `/api/replays`; `shown` is the length of the page it
 * returned. Printing the page size as the number kept, right next to the
 * retention window, told an owner with thousands of retained recordings that
 * 100 were kept — the cut read as data deleted on schedule. So the count says
 * what is kept.
 *
 * And then it has to say what can be OPENED, which is not the same number.
 * There is no pagination yet: the rows past this page are counted and
 * unreachable, with no control anywhere on the screen. "2,400 kept · newest 100
 * shown" is true and still misleads — it reads as an invitation to scroll. A
 * limit is stated in the same breath as the finding (voice.md), so the sentence
 * says how many cannot be reached and that it is a gap rather than a policy.
 */
function keptLabel(total: number, shown: number): string {
  if (shown >= total) return `${total} kept · ${RETENTION} retention`;
  return `${total} kept · ${RETENTION} retention · showing the ${shown} most recently active; the other ${total - shown} cannot be opened from here yet`;
}

export default function ReplaysPage(): React.ReactElement {
  const { workspace, loadError } = useWorkspace();
  const [rows, setRows] = useState<ReplayRecordingSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  useEffect(() => {
    if (!workspace) return;
    let live = true;
    void (async () => {
      try {
        const res = await fetch('/api/replays');
        if (!live) return;
        if (!res.ok) {
          setError('Recordings could not be loaded.');
          return;
        }
        const body = (await res.json()) as { recordings: ReplayRecordingSummary[]; total: number };
        setRows(body.recordings);
        setTotal(body.total);
        setOpen((prev) => prev ?? body.recordings[0]?.session_id ?? null);
      } catch {
        if (live) setError('Recordings could not be loaded.');
      }
    })();
    return () => {
      live = false;
    };
  }, [workspace]);

  // Same shape as Issues and Errors: the shell needs a workspace, so the
  // pre-workspace state is its own screen rather than a shell drawn around a
  // hole. `loadError` is a flag, not a message — the copy lives here.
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

  return (
    <AppShell title="Session replays" current="/app/replays" workspace={workspace}>
      {/* CVL-202 seam 4: the second surface on the v9 framework, and the first
          with no prototype page behind it — which is what makes it the test
          that the framework generalises past the 13 drawn screens. No
          page-local CSS and no inline style that is not computed from the
          recording itself. See docs/design/V9.md. */}
      <div className="v9">
        {error ? <p className="note">{error}</p> : null}

        {/* Two sources refresh at two speeds, so they get two lines rather than
            one blanket "updated" (V9.md law 2). Recordings arrive as visitors
            browse; the retention sweep runs on the nightly cron. */}
        <div className="pagehead">
          <span className="fresh f-live">Recordings arrive as people browse</span>
          {/* Cadence only. The retention WINDOW belongs to the count line
              below, which already states it once — and a blanket "past N days
              are deleted" sitting on the page beside a recording that could not
              be read explains a refusal nobody gave (tests/113). */}
          <span className="fresh f-nightly">Old recordings swept nightly</span>
        </div>

        <div className="card">
          <div className="cardhead">
            <h2>Recordings</h2>
            <span className="meta">{rows === null ? '' : keptLabel(total, rows.length)}</span>
          </div>
          {rows === null && !error ? <p className="loading">Loading recordings…</p> : null}
          {rows !== null && rows.length === 0 ? (
            // The honest empty state: name what is missing and what would fill
            // it, as a first-class screen rather than a muted aside.
            <div className="empty">
              <h3>No recordings yet</h3>
              <p>
                Sessions are recorded when the replay lane is on for this workspace and the page
                carries <code>data-cvl-replay=&quot;true&quot;</code>. Recordings older than{' '}
                {REPLAY_RETENTION_DAYS} days are deleted.
              </p>
              <p>
                Visual replay is a second, separate opt-in: with the workspace flag on and{' '}
                <code>data-cvl-replay-visual=&quot;true&quot;</code> on the tag, recordings also keep
                how the page looked — its text and its own stylesheets. Typed values are never
                captured, in either mode.
              </p>
            </div>
          ) : null}
          {rows && rows.length > 0 ? (
            <ul className="list">
              {rows.map((row) => (
                <li key={row.session_id} className="item">
                  {/* The whole row is the control. `all: unset` was doing this
                      inline and unset the focus ring with everything else;
                      `.rowbtn` is the same reset with the ring kept, and the
                      pressed weight comes from the stylesheet's own
                      [aria-pressed] rule rather than a computed style. */}
                  <button
                    type="button"
                    className="rowbtn"
                    onClick={() => setOpen(row.session_id)}
                    aria-pressed={open === row.session_id}
                  >
                    {/* The column shows when the visit BEGAN; the list is ordered by
                        when it was last written to, which is also the timestamp the
                        30-day window is measured from (`listReplayRecordings`). Those
                        differ by the whole length of a long-lived session, so the
                        ordering is named here — a list sorted by a number the reader
                        cannot see looks broken. */}
                    <span
                      className="when"
                      title={`Started ${when(row.started_at)}. Last recorded activity ${when(row.ended_at)} — the list is ordered by last activity, which is what the ${RETENTION_WINDOW} is measured from.`}
                    >
                      {when(row.started_at)}
                    </span>
                    <span className="path">{row.entry_path ?? 'entry page not recorded'}</span>
                    {/* This is the span between the FIRST and LAST chunk stored, which is
                        what the recording row knows without parsing payloads. The player's
                        own clock is the span of the recorded EVENTS and is the accurate
                        one; the two differ by however long the last chunk was buffered.
                        Labelled rather than silently disagreeing with the player. */}
                    <span className="badge gray" title="Time between the first and last stored chunk. The player's clock measures the recorded events themselves.">
                      {clock(row.duration_ms)} recorded
                    </span>
                    {row.entry_device ? <span className="badge gray">{row.entry_device}</span> : null}
                    {row.entry_channel ? <span className="badge gray">{row.entry_channel}</span> : null}
                    {row.crashed ? <span className="badge warn">error in session</span> : null}
                    {row.truncated ? <span className="badge warn">truncated</span> : null}
                    {/* The span on the left is the whole recording; this row began
                        before the 30-day window, so its opening is no longer served
                        and the player starts partway through. Said on the row as
                        well as in the player because `last_at` ordering puts exactly
                        these recordings first — see `retention_cut` in
                        `packages/db/src/replay.ts`, which both surfaces read. */}
                    {row.retention_cut ? (
                      <span
                        className="badge warn"
                        title={`This session began before the ${RETENTION_WINDOW}. The earliest part of it is no longer kept, so the player starts later than the time on the left — and the chunk and size counts beside this are for the whole recording, including the part that is gone.`}
                      >
                        cut by {RETENTION} retention
                      </span>
                    ) : null}
                    <span className="meta">
                      {row.chunk_count} chunks · {kb(row.bytes)}
                      {row.event_count === null ? '' : ` · ${row.event_count} events`}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {open ? (
          <div className="card">
            <div className="cardhead">
              <h2>Playback</h2>
              <span className="meta">{open}</span>
            </div>
            <ReplayPlayer sessionId={open} />
          </div>
        ) : null}
      </div>
    </AppShell>
  );
}
