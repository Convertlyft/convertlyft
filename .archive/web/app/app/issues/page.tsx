'use client';

import { useEffect, useState } from 'react';
import AppShell from '../components/app-shell';
import { useWorkspace } from '../use-workspace';
// TYPE-ONLY on purpose for the row shape: lib/board-rows reads @convertlyft/db
// at runtime and a value import would drag pg + pglite into the browser
// bundle. lib/board-copy is deliberately free of that dependency (type imports
// only), so the words themselves are imported directly and stay behind the
// one claims gate (tests/43).
import type { BoardRow } from '../../../lib/board-rows';
import type { BoardResponse } from '../../../lib/board-read';
import {
  ADD_PATH_PLACEHOLDER,
  ADD_SUBMIT,
  ADD_SUMMARY,
  ADD_TITLE_PLACEHOLDER,
  BOARD_ERROR_LIMIT,
  BOARD_HEADING,
  BOARD_SUB,
  BOARD_TITLE,
  BRIEFING_PENDING,
  BRIEFING_PENDING_BODY,
  CLOSURE_NOTE,
  DECLARED_NOTE,
  DENIED_NOTE,
  EMPTY_BODY,
  EMPTY_HEADING,
  FAILED_NOTE,
  FILTERS,
  LADDER_NOTE,
  LOADING_BODY,
  NONE_OPEN,
  NONE_RESOLVED,
  NOT_YOURS_HEADING,
  PATH_MAX,
  SOURCES_NOTE,
  TITLE_MAX,
  overflowSummary,
  statusLadder,
  trackingNote,
  type BoardFilter,
} from '../../../lib/board-copy';
import type { BoardStatus } from '@convertlyft/db';

/**
 * Issues — the action board (CVL-79 / T4), the design draft's `tpl-issues`.
 *
 * THE OWNER'S OWN QUESTION, ANSWERED AS DRAWN: "each SEO / CRO / Issues etc.
 * come up on a board for the user to see what's pending and what's working".
 * One queue, with the source as a tag on the row — Errors, Digest, Performance
 * and the ones you added yourself — never three separate boards.
 *
 * FIVE ROWS, NOT THIRTY. The pending column shows the top of the ranking and
 * puts the rest behind a disclosure. A board is a decision, and a thirty-card
 * wall is the one people answer by choosing nothing at all.
 *
 * Declared deviations from the draft's tpl-issues:
 *  - REPLACED: the drawn "Next step" links into the Agent view ("Ask the
 *    agent", "Agent asked: which popup? Reply"). There is no agent to ask —
 *    the Phase-3 roster is upcoming, not live — so those rows point at the
 *    section holding their evidence, or offer nothing at all.
 *  - REPLACED: the drawn Changes links ("Fix drafted — review", "PR #142
 *    open", "Watch the measurement"). The Connect Layer (CVL-13) does not
 *    ship, so nothing here drafts a fix or opens a pull request. The two
 *    ladder rungs that talk about a fix send the reader to the shipped
 *    change-marker panel on the Overview instead.
 *  - SHORTENED: two drawn chips. "Measuring — day 6 of 14" counts down a
 *    measurement window this product does not run, and "Resolved — lift
 *    confirmed" asserts a confirmation nothing here performed.
 *  - RENAMED: the drawn "Opened" column is "Reported". An error carries the
 *    day it was first seen; a briefing finding carries the day the briefing
 *    reported it. "Reported" is true of both; "Opened" is not.
 *  - REWORDED: the drawn sub ("an issue closes only when its fix is merged and
 *    measured — never because someone said 'done'"). Somebody saying it is
 *    done is the only thing that closes a row here — the status control on
 *    this panel — so the drawn line would claim an enforcement this board does
 *    not perform, and contradict the note at the foot of the same panel. The
 *    sub owns the declaration instead (see BOARD_SUB).
 *  - REWORDED: the drawn note's "the team treats them the same way" is "the
 *    board treats them the same way". There is no team — the Phase-3 roster is
 *    upcoming, not live — and the sentence is about how this queue handles a
 *    row, which is a true thing to say about the board.
 *  - ADDED: the reading behind each row, as a quiet line under its title, and
 *    the ranking rule under the heading. The ordering is the whole point of
 *    the cap, so it has to be checkable rather than mysterious.
 *  - ADDED: the status chip is a control (a select), and the panel body has a
 *    disclosure for adding a row of your own. The draft draws the board but no
 *    way to move a row along it or to put one on it.
 *  - ADDED to the note: that YOU set the status and nothing moves on its own,
 *    and which half of "merged and measured" we can actually see.
 *  - ADDED: a second empty state, for a workspace whose morning briefing has
 *    never run. Half these rows come from that briefing, so "nothing is
 *    waiting on you" on day one is a verdict on a read nobody has taken — and
 *    the digest panel on the Overview says the opposite about the same
 *    workspace. Both surfaces print the one sentence (BRIEFING_PENDING).
 *  - OMITTED: the drawn "Sample data" badge. These rows are the workspace's.
 *  - OMITTED: the range pill the shell draws on every other section. Errors
 *    are ranked over the API's default window (the last 30 days, owner
 *    decision Q6-A) and the page states it in the response's own words; the
 *    briefing rows come from fixed windows a pill could not narrow.
 *  - ADDED (Q6-A): errors the platform or an installed app owns, in their own
 *    section under the queue, labelled as not the owner's to fix.
 */

const LADDER = statusLadder();

// CVL-202: tones are the v9 badge vocabulary (good/warn/bad/gray), not the
// legacy chip one (ok/warn/bad/mut) `board-copy.ts` already speaks for the
// API response — that vocabulary is shared with the write path and stays.
const TONE_CLASS: Record<BoardRow['status_tone'], string> = {
  ok: 'good',
  warn: 'warn',
  bad: 'bad',
  mut: 'gray',
};

function Row({
  row,
  onStatus,
}: {
  row: BoardRow;
  onStatus: (row: BoardRow, status: BoardStatus) => void;
}) {
  return (
    <tr>
      <td>
        {row.title}
        {row.reading ? <span className="reading">{row.reading}</span> : null}
      </td>
      <td>{row.source_label}</td>
      <td>{row.page ?? '—'}</td>
      <td className="num">{row.reported}</td>
      <td>
        <span className={`badge ${TONE_CLASS[row.status_tone]}`}>{row.status_label}</span>
        <select
          className="ladder"
          aria-label={`Status — ${row.title}`}
          value={row.status}
          onChange={(e) => onStatus(row, e.target.value as BoardStatus)}
        >
          {LADDER.map((rung) => (
            <option key={rung.value} value={rung.value}>
              {rung.label}
            </option>
          ))}
        </select>
      </td>
      <td>
        {/* One primary action, exactly as the digest and verdict rows compose
            (PRD A4d) — and none at all when nothing would answer the sentence. */}
        {row.action ? <a href={row.action.href}>{row.action.label}</a> : null}
        <span className="next">{row.next_step}</span>
      </td>
    </tr>
  );
}

function Table({
  rows,
  onStatus,
}: {
  rows: BoardRow[];
  onStatus: (row: BoardRow, status: BoardStatus) => void;
}) {
  return (
    <div className="tablewrap">
      <table className="table">
        <thead>
          <tr>
            <th>Issue</th>
            <th>From</th>
            <th>Page</th>
            <th className="num">Reported</th>
            <th>Status</th>
            <th>Next step</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <Row key={`${row.source} ${row.ref}`} row={row} onStatus={onStatus} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function IssuesPage() {
  const { workspace, loadError } = useWorkspace();
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [filter, setFilter] = useState<BoardFilter>('all');
  const [title, setTitle] = useState('');
  const [path, setPath] = useState('');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  // Two distinct outcomes, because they are two distinct facts: 403 is the
  // product telling you what your role may do; anything else is us failing.
  const [denied, setDenied] = useState(false);
  const [failed, setFailed] = useState(false);

  // No filters and no derived dependency: the page reads the default window
  // (the response states it), so this effect re-runs only on an explicit reload.
  useEffect(() => {
    if (!workspace) return;
    let cancelled = false;
    fetch('/api/board')
      .then((res) => (res.ok ? res.json() : null))
      .then((body: BoardResponse | null) => {
        if (!cancelled && body) setBoard(body);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [workspace, reload]);

  async function write(method: string, body: unknown): Promise<boolean> {
    setDenied(false);
    setFailed(false);
    const res = await fetch('/api/board', {
      method,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => null);
    // Read-only members may open this board but never change it — and ONLY a
    // 403 establishes that. A dropped connection, a 404 or a 500 says nothing
    // about permissions, and claiming it does states a fact about the reader's
    // role the product has not learned.
    if (res?.status === 403) {
      setDenied(true);
      return false;
    }
    if (!res || !res.ok) {
      setFailed(true);
      return false;
    }
    setReload((n) => n + 1);
    return true;
  }

  function changeStatus(row: BoardRow, status: BoardStatus): void {
    void write('PATCH', { source: row.source, ref: row.ref, status });
  }

  async function add(): Promise<void> {
    setSaving(true);
    // Cleared only on success: a rejected row the owner has to retype is a
    // second failure on top of the first.
    const ok = await write('POST', { title, path: path.trim() || null });
    setSaving(false);
    if (!ok) return;
    setTitle('');
    setPath('');
  }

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

  const pending = board?.pending ?? [];
  const overflow = board?.overflow ?? [];
  const resolved = board?.resolved ?? [];
  const notYours = board?.not_yours_to_fix ?? [];
  const showPending = filter !== 'resolved';
  const showResolved = filter !== 'open';
  // An UNREAD board is not an empty one. Rendering "nothing is waiting on you"
  // before the response lands would state a fact about the workspace nobody
  // has looked up yet.
  const read = board !== null;
  const nothingAtAll =
    read && pending.length === 0 && overflow.length === 0 && resolved.length === 0 && notYours.length === 0;
  // An empty board says two different things, and only the response knows
  // which: nothing is waiting on you, or nobody has looked yet.
  const briefed = board?.briefed ?? false;
  // A filter that matched nothing says so, rather than leaving a blank panel
  // that reads as broken.
  const emptyFilter =
    read && !nothingAtAll
      ? filter === 'open' && pending.length === 0
        ? NONE_OPEN
        : filter === 'resolved' && resolved.length === 0
          ? NONE_RESOLVED
          : null
      : null;

  return (
    <AppShell
      title={BOARD_TITLE}
      current="/app/issues"
      workspace={workspace}
      topbarExtra={
        <div className="v9">
          <div className="seg" role="group" aria-label="Filter">
            {FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={filter === option.value}
                onClick={() => setFilter(option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>
      }
    >
      <div className="v9">
        <div className="card">
          <div className="cardhead">
            <h2>{BOARD_HEADING}</h2>
            <span className="sub">{BOARD_SUB}</span>
          </div>

          {!read ? <p className="ranking">{LOADING_BODY}</p> : null}
          {read ? <p className="ranking">{board?.window_note}</p> : null}

          {nothingAtAll ? (
            <div className="empty">
              {/* The tick is the "all clear" mark, and a workspace whose briefing
                  has not run yet has not been cleared of anything. */}
              {briefed ? (
                <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="8.5" />
                  <path d="M8.5 12l2.3 2.3L15.5 9.5" />
                </svg>
              ) : null}
              <h3>{briefed ? EMPTY_HEADING : BRIEFING_PENDING}</h3>
              <p>{briefed ? EMPTY_BODY : BRIEFING_PENDING_BODY}</p>
            </div>
          ) : null}

          {emptyFilter ? <p className="ranking">{emptyFilter}</p> : null}

          {showPending && pending.length > 0 ? (
            <>
              <p className="ranking">{board?.ranking}</p>
              <Table rows={pending} onStatus={changeStatus} />
              {overflow.length > 0 ? (
                <details className="overflow">
                  <summary>{overflowSummary(overflow.length)}</summary>
                  <Table rows={overflow} onStatus={changeStatus} />
                </details>
              ) : null}
            </>
          ) : null}

          {showPending && notYours.length > 0 ? (
            <div className="closed">
              <h3>{NOT_YOURS_HEADING}</h3>
              <p className="ranking">{board?.not_yours_note}</p>
              <Table rows={notYours} onStatus={changeStatus} />
            </div>
          ) : null}

          {showResolved && resolved.length > 0 ? (
            <div className="closed">
              <h3>Closed</h3>
              <Table rows={resolved} onStatus={changeStatus} />
            </div>
          ) : null}

          <details>
            <summary className="muted">{ADD_SUMMARY}</summary>
            <div className="addrow">
              <input
                className="input"
                value={title}
                maxLength={TITLE_MAX}
                placeholder={ADD_TITLE_PLACEHOLDER}
                aria-label={ADD_SUMMARY}
                onChange={(e) => setTitle(e.target.value)}
              />
              <input
                className="input"
                value={path}
                maxLength={PATH_MAX}
                placeholder={ADD_PATH_PLACEHOLDER}
                aria-label="Page"
                onChange={(e) => setPath(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={saving || title.trim().length === 0}
                onClick={() => void add()}
              >
                {ADD_SUBMIT}
              </button>
            </div>
          </details>

          <div className="note">
            {denied ? (
              DENIED_NOTE
            ) : failed ? (
              // A failed write is the product broken — the red state, never a
              // muted aside (BRAND.md: red = broken).
              <span className="fail">{FAILED_NOTE}</span>
            ) : (
              <>
                {LADDER_NOTE} {DECLARED_NOTE} {CLOSURE_NOTE} {SOURCES_NOTE}{' '}
                {trackingNote(BOARD_ERROR_LIMIT)}
              </>
            )}
          </div>
        </div>
      </div>
    </AppShell>
  );
}
