'use client';

import { useCallback, useEffect, useState } from 'react';
// TYPE-ONLY on purpose: lib/verdict-copy reads the detection constants from
// @convertlyft/db, and a value import here would drag pg + pglite into the
// browser bundle. All wording arrives already composed from /api/changes.
import type { RenderedVerdict } from '../../../lib/verdict-copy';

/**
 * "I changed something — did it help?" (CVL-77 / T2).
 *
 * BUTTON FIRST. The frozen tracker stamps a release on events only when the
 * site sets `data-release`, and a site somebody built by describing it to an AI
 * has no build step to put one there. So the primary path is one click, and the
 * automatic release path is a bonus for the sites that happen to have it.
 *
 * Row composition is the digest's (PRD A4d): the verdict in one sentence, a
 * quiet next-step line under it, exactly ONE primary action — the deep link to
 * the funnel step the sentence is about — and every supporting number behind
 * the row's disclosure. All wording arrives already composed from /api/changes,
 * so this component cannot invent a claim (see lib/verdict-copy).
 *
 * Relationship to the design draft's `tpl-changes`:
 *  - BORROWED: its `.pr` row shape (title, muted line under it, a status chip
 *    on the right), so this panel reads like the view it will eventually live
 *    beside.
 *  - NOT BUILT: everything the draft marks "Coming soon" — the drafted fix, the
 *    approval step, the pull request on your repo, the 14-day measurement. Those
 *    are CVL-13 / Phase 3, and the draft's own rule is that nothing claims an
 *    unshipped capability. This panel measures a change you made yourself; it
 *    does not draft, approve or ship one.
 *  - NOT BUILT: the draft's `.flowline` ("finding → drafted fix → you approve →
 *    pull request → impact measured"). Three of its five steps do not exist.
 */

interface ChangeRow extends RenderedVerdict {
  id: string;
}

interface ChangesResponse {
  as_of: string;
  markers: ChangeRow[];
}

// The framework's badge law names its tones good/warn/bad/gray; the verdict
// copy's chip tones predate it. Mapped here, not renamed at the source —
// /api/changes is a wire shape other readers hold.
const BADGE_TONE: Record<ChangeRow['chip']['tone'], string> = {
  ok: 'good',
  warn: 'warn',
  bad: 'bad',
  mut: 'gray',
};

function Row({ marker }: { marker: ChangeRow }) {
  return (
    <div className="pr">
      <div>
        <h3>{marker.title}</h3>
        <p className="when">{marker.when}</p>
        <p className="why">{marker.headline}</p>
        <p className="next">{marker.next_step}</p>
        <details className="deep">
          <summary>The numbers behind it</summary>
          <ul>
            {marker.detail.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </details>
      </div>
      <div className="st">
        <span className={`badge ${BADGE_TONE[marker.chip.tone]}`}>{marker.chip.label}</span>
        {marker.action ? <a href={marker.action.href}>{marker.action.label}</a> : null}
      </div>
    </div>
  );
}

export default function ChangePanel() {
  const [data, setData] = useState<ChangesResponse | null>(null);
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [reload, setReload] = useState(0);
  // Two distinct outcomes, because they are two distinct facts: 403 is the
  // product telling you what your role may do; anything else is us failing.
  const [denied, setDenied] = useState(false);
  const [failed, setFailed] = useState(false);

  // No filters and no derived dependency: a verdict is fixed by its marker's
  // own date, so this effect has nothing to re-run on but an explicit reload.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/changes')
      .then((res) => (res.ok ? res.json() : null))
      .then((body: ChangesResponse | null) => {
        if (!cancelled && body) setData(body);
      })
      .catch(() => {
        // The rest of the dashboard still works.
      });
    return () => {
      cancelled = true;
    };
  }, [reload]);

  const mark = useCallback(async (): Promise<void> => {
    setSaving(true);
    setDenied(false);
    setFailed(false);
    const res = await fetch('/api/changes', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ note }),
    }).catch(() => null);
    setSaving(false);
    if (res?.status === 403) {
      setDenied(true);
      return;
    }
    if (!res || !res.ok) {
      setFailed(true);
      return;
    }
    setNote('');
    setReload((n) => n + 1);
  }, [note]);

  const markers = data?.markers ?? [];

  return (
    // CVL-348: the panel lives on the framework now — its own .v9 scope, so
    // both consumers (the legacy dashboard and /app/activity) render the same
    // card without either page having to take the scope for everything else.
    <div className="v9">
    <div className="card">
      <div className="cardhead">
        <h2>Changes you marked</h2>
        <span className="sub">one click when you change something — the verdict lands once the 7 days after it are over</span>
      </div>
      <div>
        <button type="button" className="btn" onClick={() => void mark()} disabled={saving}>
          {saving ? 'Marking…' : 'I changed something'}
        </button>
        <details style={{ marginTop: 10 }}>
          <summary className="muted">Add a note (optional)</summary>
          <input
            className="input"
            style={{ marginTop: 8 }}
            value={note}
            maxLength={200}
            placeholder="Moved the reviews up the product page"
            onChange={(e) => setNote(e.target.value)}
          />
        </details>
        <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
          {denied ? (
            'Only the workspace owner can mark a change.'
          ) : failed ? (
            // A failed write is the product broken — the red state, never a
            // muted aside (BRAND.md: red = broken).
            <span className="fail">We couldn’t save that marker — please try again.</span>
          ) : (
            'We read the 7 whole days after each change against the 28 days before it. It counts as moved only if it moved by at least a fifth and the visitors are enough to rule out chance; if your site is too quiet to judge, we say so instead of guessing.'
          )}
        </p>
      </div>
      {markers.length === 0 ? (
        <div className="locked">
          <svg viewBox="0 0 24 24" fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 3v18M3 12h18" />
          </svg>
          <h3>Nothing marked yet</h3>
          <p>
            Next time you change your site, press the button. Once the 7 days after it are over, this is where you
            find out what your funnel did.
          </p>
        </div>
      ) : (
        markers.map((marker) => <Row key={marker.id} marker={marker} />)
      )}
    </div>
    </div>
  );
}
