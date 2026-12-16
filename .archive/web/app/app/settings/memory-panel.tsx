'use client';

import { useCallback, useEffect, useState } from 'react';

/**
 * CVL-199 / S23 — what the agent has written down about this site, and the one
 * control that clears it.
 *
 * The ticket's criterion 5: the owner can READ and DELETE the ledger from the
 * settings surface. Both halves matter and the second one more — an agent may
 * append to this ledger and may never erase it, so if the owner cannot clear it
 * here, nobody can clear it at all.
 *
 * IT COMPOSES NO SENTENCE THE SERVER DID NOT SEND. Each row's `statement` is
 * printed as stored; this file adds the kind, the date and the staleness mark,
 * all of which are fields rather than judgements. The one sentence it does
 * write is the empty state, which asserts nothing about the workspace beyond
 * the count the server just gave it.
 *
 * `total` AND `returned` ARE BOTH SHOWN when they differ. The API caps a recall
 * and says so; showing the rows without the cap would let an owner read fifty
 * entries as the whole of what an agent believes about their business.
 */

type Kind = 'finding' | 'decision' | 'preference' | 'question';

interface MemoryRow {
  id: string;
  kind: Kind;
  statement: string;
  receipt_id: string | null;
  receipt_stale: boolean;
  window_from: string | null;
  window_to: string | null;
  created_at: string;
}

interface Ledger {
  rows: MemoryRow[];
  total: number;
  returned: number;
  limit: number;
}

/** What each kind IS, in the owner's terms rather than the schema's. */
const KIND_LABEL: Record<Kind, string> = {
  finding: 'Found',
  decision: 'Decided',
  preference: 'Preference',
  question: 'Asked you',
};

const EXPLAINER =
  'Anything an agent works out about this site is written here, so the next session starts from it instead of working it out again. A "Found" entry always names the report it came from. Clearing this loses that history — nothing about your site, your tracking or your data changes.';

const EMPTY =
  'Nothing yet. This fills up as an agent reads your reports and records what it concluded.';

/** `2026-08-19T04:12:00Z` -> `19 Aug 2026`. Date only: the hour is noise here. */
function day(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime())
    ? iso
    : parsed.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

export default function MemoryPanel({ isOwner }: { isOwner: boolean }) {
  const [ledger, setLedger] = useState<Ledger | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/memory');
      if (res.ok) setLedger((await res.json()) as Ledger);
    } catch {
      // A ledger that cannot be read is not a ledger that is empty, so the
      // panel stays absent rather than rendering the empty state — the same
      // rule the dashboard applies to a report still in flight.
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function clearAll(): Promise<void> {
    setBusy(true);
    try {
      await fetch('/api/memory', { method: 'DELETE' });
      await load();
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  if (!ledger) return null;

  return (
    <div className="panel">
      <div className="panel-h">
        <h2>What the agent has written down</h2>
      </div>

      {ledger.total === 0 ? (
        <div className="setrow">
          <span className="val">{EMPTY}</span>
        </div>
      ) : (
        ledger.rows.map((row) => (
          <div className="setrow" key={row.id}>
            <b>{KIND_LABEL[row.kind]}</b>
            <span className="val">
              {row.statement}
              {/* The date is not decoration: a recalled figure is historical,
                  and one shown without its date reads as current. */}
              <span className="note"> {day(row.created_at)}</span>
              {row.receipt_stale ? (
                <span className="note"> — the report behind this has expired, so it can no longer be re-opened</span>
              ) : null}
            </span>
          </div>
        ))
      )}

      {/* Only when they differ. Printing "50 of 50" on a full page would be
          noise; printing nothing when there are 90 would be a silent cap. */}
      {ledger.total > ledger.returned ? (
        <div className="note">
          Showing the {ledger.returned} most recent of {ledger.total}.
        </div>
      ) : null}

      {isOwner && ledger.total > 0 ? (
        <div className="panel-b">
          <div className="addrow">
            {confirming ? (
              <>
                <button type="button" className="btn2" disabled={busy} onClick={() => void clearAll()}>
                  {busy ? 'Clearing…' : `Yes, clear all ${ledger.total}`}
                </button>
                <button type="button" className="btn2" disabled={busy} onClick={() => setConfirming(false)}>
                  Keep them
                </button>
              </>
            ) : (
              // TWO PRESSES, and the count is only on the second one. This is
              // the only control on this page that destroys history an agent
              // cannot rewrite, and the confirming label is where the number
              // belongs — an owner who misread the first button still sees
              // what they are about to lose before it happens.
              <button type="button" className="btn2" onClick={() => setConfirming(true)}>
                Clear this history
              </button>
            )}
          </div>
        </div>
      ) : null}

      <div className="note">{EXPLAINER}</div>
    </div>
  );
}
