'use client';

import { useCallback, useEffect, useState } from 'react';
// TYPE-ONLY on purpose: lib/digest-copy reads the detection constants from
// @convertlyft/db, and a value import here would drag pg + pglite into the
// browser bundle. All wording arrives already composed from /api/digest.
import type { RenderedFinding } from '../../../lib/digest-copy';
// The pending line is shared with the Issues board, which renders it for a
// workspace whose briefing has never run. It is defined in lib/board-copy for
// the reason above: that module is free of the db import, and both views can
// read it. One sentence, one definition, two surfaces on the same page.
import { BRIEFING_PENDING, BRIEFING_PENDING_BODY } from '../../../lib/board-copy';
import CopyFix from './copy-fix';

/**
 * The Overview's digest panel (CVL-74 / S11) — the design draft's
 * tpl-overview "Today from your team", in the `.grid2` LEFT slot S4 held open
 * for it.
 *
 * Row composition is the PRD's (A4d): the finding in one sentence, a quiet
 * next-step line under it, exactly ONE primary action — the deep link to the
 * section that owns it — and every supporting number behind the disclosure.
 * All wording arrives already composed from /api/digest, so this component
 * cannot invent a claim (see lib/digest-copy).
 *
 * Declared deviations from the draft's tpl-overview panel:
 *  - OMITTED: the header's "Ask about any of it →" link. The Agent view is
 *    beyond this epic and the draft's own rule is that nothing links to an
 *    unshipped view — the same omission S4 declared for this panel's slot.
 *  - OMITTED: the "Draft a fix · soon" chip drawn on the error row. It
 *    advertises the Phase-3 executor; PRD A8 keeps agent capability out of
 *    present-tense copy, and the row already carries its one primary action.
 *  - ADDED: the next-step line (PRD A4c) and the disclosure (A4d), neither of
 *    which the draft drew — it showed illustrative rows with no next step.
 *  - MOVED: the freshness stamp rides in the header's `.sub`, which is that
 *    header's existing quiet-metadata slot, rather than a new element beneath
 *    it. The draft's fixed "digest · 6:00 AM" becomes the real day and the
 *    job's real "as of" (PRD "Cadence").
 *  - ADDED (CVL-78 / T3): the builder fix instructions, inside the row's
 *    existing disclosure. The summary now names both things it holds, so the
 *    instructions are findable without a second control competing with the
 *    row's one primary action.
 *  - ADDED (CVL-76 / T1): the email switch, in the header. Both unsubscribe
 *    bodies tell the reader they can turn these briefings on or off from this
 *    panel, and a page that names a control the product does not have is a
 *    promise we cannot keep. It sits in the header rather than on a row
 *    because A4d governs rows: a per-reader mail preference is not a finding's
 *    affordance and must never compete with a row's one primary action.
 */

interface DigestFindingRow extends RenderedFinding {
  /** The paste-ready message for whoever built the site (CVL-78 / T3). */
  fix_instruction: string;
}

interface DigestResponse {
  state: 'pending' | 'quiet' | 'findings';
  day_label: string | null;
  as_of: string | null;
  findings: DigestFindingRow[];
  quiet: string | null;
}

/** "06:00 UTC" from the job's own as-of stamp. */
function stamp(asOf: string | null): string {
  return asOf === null ? '' : ` · as of ${asOf.slice(11, 16)} UTC`;
}

function Row({ finding }: { finding: DigestFindingRow }) {
  return (
    <div className="finding">
      <span className={`dot ${finding.tone}`} />
      <div>
        <p>{finding.headline}</p>
        <p className="next">{finding.next_step}</p>
        <div className="meta">
          {finding.path ? <span className="path">{finding.path}</span> : null}
          <a href={finding.action.href}>{finding.action.label}</a>
        </div>
        <details className="why">
          <summary>The numbers behind it, and what to tell your builder</summary>
          {finding.detail.length > 0 ? (
            <ul>
              {finding.detail.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          ) : null}
          <CopyFix text={finding.fix_instruction} />
        </details>
      </div>
    </div>
  );
}

/**
 * The email switch (CVL-76 / T1).
 *
 * Null until the stored preference has been read: a checkbox that renders
 * checked and then flips is the panel guessing, and the guess it would make is
 * "you are subscribed" — the one a reader who has just unsubscribed would read
 * as us ignoring them.
 *
 * The write is optimistic and REVERTS on failure, rather than reporting a
 * change that did not happen. `/api/digest/email-prefs` writes only the
 * caller's own row, which is why a read-only member gets 200 on it.
 */
function EmailSwitch() {
  const [subscribed, setSubscribed] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/digest/email-prefs')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { subscribed?: boolean } | null) => {
        if (!cancelled && typeof data?.subscribed === 'boolean') setSubscribed(data.subscribed);
      })
      .catch(() => {
        // No switch rather than a switch that lies about its state.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const change = useCallback(async (next: boolean): Promise<void> => {
    setSubscribed(next);
    const res = await fetch('/api/digest/email-prefs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ subscribed: next }),
    }).catch(() => null);
    if (!res || !res.ok) setSubscribed(!next);
  }, []);

  if (subscribed === null) return null;
  return (
    <label className="emailpref">
      <input
        type="checkbox"
        checked={subscribed}
        onChange={(e) => void change(e.target.checked)}
      />
      Email me this briefing
    </label>
  );
}

export default function DigestPanel() {
  const [digest, setDigest] = useState<DigestResponse | null>(null);

  // No filters, no derived dependency: the digest is a daily appointment over
  // fixed windows, so this effect has nothing to re-run on.
  useEffect(() => {
    let cancelled = false;
    fetch('/api/digest')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: DigestResponse | null) => {
        if (!cancelled && data) setDigest(data);
      })
      .catch(() => {
        // The digest is a briefing, not the dashboard — the rest still works.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="panel">
      <div className="panel-h">
        <h2>Today from your team</h2>
        <span className="sub">
          digest
          {digest?.day_label ? ` · ${digest.day_label}` : ''}
          {stamp(digest?.as_of ?? null)}
        </span>
        <EmailSwitch />
      </div>
      {digest === null ? (
        <div className="finding">
          <span className="dot quiet" />
          <div>
            <p className="next">Reading your morning briefing…</p>
          </div>
        </div>
      ) : digest.state === 'pending' ? (
        <div className="finding">
          <span className="dot quiet" />
          <div>
            <p>{BRIEFING_PENDING}</p>
            <p className="next">{BRIEFING_PENDING_BODY}</p>
          </div>
        </div>
      ) : digest.state === 'quiet' ? (
        <div className="finding">
          <span className="dot quiet" />
          <div>
            <p>{digest.quiet}</p>
          </div>
        </div>
      ) : (
        digest.findings.map((finding, i) => (
          <Row key={`${finding.type}-${i}`} finding={finding} />
        ))
      )}
    </div>
  );
}
