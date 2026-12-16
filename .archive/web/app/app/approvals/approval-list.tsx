'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The approvals surface (CVL-119) — where an owner decides whether we touch
 * their advertising account, and takes it back if they change their mind.
 *
 * Two rules shape everything here:
 *
 * 1. NOTHING HAPPENS WITHOUT A CLICK. Every row is a proposal; none of them
 *    is applied until the owner says so. That is the whole product promise
 *    on this page, so the copy never implies work already done.
 *
 * 2. THE OWNER NEVER READS A VENDOR STRING. The API sends `owner_note`,
 *    which is plain language written for someone non-technical; raw vendor
 *    errors stay server-side for the platform owner. This component has no
 *    access to them and composes no wording of its own beyond the fixed
 *    labels below — it cannot invent a claim about an account.
 */

type ProposalStatus =
  | 'queued_for_approval'
  | 'approved'
  | 'applying'
  | 'applied'
  | 'apply_failed'
  | 'reverting'
  | 'reverted'
  | 'revert_failed';

interface ProposalRow {
  id: string;
  status: ProposalStatus;
  title: string;
  fix_identity: string;
  owner_note: string | null;
  created_at: string;
}

/** The statuses this surface shows: what needs a decision, what we did, and
 *  what went wrong. Rejected and superseded rows are not decisions waiting
 *  to be made, so they stay out of the way. */
const SHOWN: ProposalStatus[] = [
  'queued_for_approval',
  'approved',
  'applying',
  'applied',
  'apply_failed',
  'reverting',
  'reverted',
  'revert_failed',
];

/* CVL-202: badge tones are the v9 vocabulary (good/warn/bad/gray), not the
 * legacy chip's empty-string-for-neutral. */
const CHIP: Record<ProposalStatus, { label: string; tone: string }> = {
  queued_for_approval: { label: 'Waiting for you', tone: 'gray' },
  approved: { label: 'Approved', tone: 'gray' },
  applying: { label: 'Applying', tone: 'gray' },
  applied: { label: 'Applied', tone: 'good' },
  apply_failed: { label: 'Could not apply', tone: 'warn' },
  reverting: { label: 'Undoing', tone: 'gray' },
  reverted: { label: 'Undone', tone: 'gray' },
  revert_failed: { label: 'Could not undo', tone: 'warn' },
};

async function post(id: string, action: string): Promise<{ ok: boolean; note: string | null }> {
  const res = await fetch(`/api/proposals/${id}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action }),
  });
  if (res.ok) return { ok: true, note: null };
  const body = (await res.json().catch(() => ({}))) as { owner_note?: string };
  return { ok: false, note: body.owner_note ?? null };
}

export default function ApprovalList() {
  const [rows, setRows] = useState<ProposalRow[] | null>(null);
  // Two distinct outcomes, because they are two distinct facts: we could not
  // load, versus there is nothing to decide.
  const [loadError, setLoadError] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [failure, setFailure] = useState<{ id: string; note: string | null } | null>(null);
  const [reload, setReload] = useState(0);
  // The one row the review dialog is open on — null closes it. Apply is the
  // only action here that actually touches the owner's ad account, so it is
  // the only one that gets a review step ahead of the click (CVL-202 Part
  // 1.3's `<dialog>` primitive); approve/reject/undo stay single-click, each
  // already the explicit decision the "nothing happens without a click" rule
  // asks for.
  const [reviewing, setReviewing] = useState<ProposalRow | null>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (reviewing) dialog.showModal();
    else dialog.close();
  }, [reviewing]);

  useEffect(() => {
    let live = true;
    const query = SHOWN.map((status) => `status=${status}`).join('&');
    fetch(`/api/proposals?${query}`)
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(String(res.status)))))
      .then((body: { proposals: ProposalRow[] }) => {
        if (live) {
          setRows(body.proposals);
          setLoadError(false);
        }
      })
      .catch(() => {
        if (live) setLoadError(true);
      });
    return () => {
      live = false;
    };
  }, [reload]);

  const run = useCallback(async (id: string, action: string) => {
    setBusy(id);
    setFailure(null);
    const outcome = await post(id, action);
    if (!outcome.ok) setFailure({ id, note: outcome.note });
    setBusy(null);
    setReload((n) => n + 1);
  }, []);

  if (loadError) {
    return <p className="muted body">We could not load your approvals. Please refresh the page.</p>;
  }
  if (!rows) return <p className="loading">Opening your approvals…</p>;
  if (rows.length === 0) {
    return (
      <div className="empty">
        <h3>Nothing is waiting for you</h3>
        <p>
          When we find a change worth making, it appears here first — we never touch your
          account without your say-so.
        </p>
      </div>
    );
  }

  return (
    <div>
      {rows.map((row) => {
        const chip = CHIP[row.status];
        const waiting = row.status === 'queued_for_approval';
        const undoable = row.status === 'applied';
        const note = failure?.id === row.id ? failure.note : row.owner_note;
        return (
          <div className="card" key={row.id}>
            <div className="cardhead">
              <h2>{row.title}</h2>
              <span className={`badge ${chip.tone}`}>{chip.label}</span>
            </div>
            <p className="meta">{new Date(row.created_at).toLocaleDateString()}</p>
            {note ? <p className="body">{note}</p> : null}
            <div className="actions">
              {waiting ? (
                <>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy === row.id}
                    onClick={() => void run(row.id, 'approve')}
                  >
                    {busy === row.id ? 'Working…' : 'Approve'}
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={busy === row.id}
                    onClick={() => void run(row.id, 'reject')}
                  >
                    No thanks
                  </button>
                </>
              ) : null}
              {row.status === 'approved' ? (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy === row.id}
                  onClick={() => setReviewing(row)}
                >
                  {busy === row.id ? 'Applying…' : 'Make the change'}
                </button>
              ) : null}
              {undoable ? (
                <button
                  type="button"
                  className="btn"
                  disabled={busy === row.id}
                  onClick={() => void run(row.id, 'revert')}
                >
                  {busy === row.id ? 'Undoing…' : 'Undo'}
                </button>
              ) : null}
            </div>
          </div>
        );
      })}
      {/* CVL-202 Part 1.3: the dialog primitive, Undo line above Apply. One
          instance for the whole list — only `reviewing` decides which row
          it is reviewing, so a second dialog element per row is never
          needed. */}
      <dialog ref={dialogRef} onClose={() => setReviewing(null)}>
        {reviewing ? (
          <>
            <div className="dhead">
              <h2>{reviewing.title}</h2>
            </div>
            <div className="dbody">
              <p>
                {reviewing.owner_note ??
                  'Applying this change updates your ad account as described above — nothing further changes until you say so again.'}
              </p>
              <p className="undo-line">Undo: once applied, you can revert this with one click.</p>
            </div>
            <div className="dfoot">
              <button type="button" className="btn" onClick={() => setReviewing(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy === reviewing.id}
                onClick={() => {
                  const id = reviewing.id;
                  setReviewing(null);
                  void run(id, 'apply');
                }}
              >
                {busy === reviewing.id ? 'Applying…' : 'Apply'}
              </button>
            </div>
          </>
        ) : null}
      </dialog>
    </div>
  );
}
