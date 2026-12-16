'use client';

import { useState } from 'react';
import { LIVE_CHECK_BLOCKERS } from '../../../lib/live-check';
import { CopyButton } from './snippet-panel';
import type { OnboardingStatus } from './types';

/**
 * The design draft's "Waiting for your first visit" panel, carrying the three
 * server-computed states (PRD "First-Run & Discoverability", panel v2 H9):
 * listening, help (nothing after 15 minutes), and confirmed — which names the
 * workspace's OWN first event, never a generic checkmark (A6).
 *
 * "Skip for now" is visible in every state: the wizard never blocks the
 * dashboard, and the check re-runs on the next visit until an event lands.
 */
export default function LiveCheckPanel({
  status,
  onRecheck,
}: {
  status: OnboardingStatus;
  onRecheck: () => void;
}) {
  const {
    state,
    first_event: firstEvent,
    test_page_url: testPageUrl,
    install_check: installCheck,
  } = status.live_check;
  const blocked = installCheck.status === 'blocked' ? installCheck : null;
  const [rechecking, setRechecking] = useState(false);

  function recheck() {
    setRechecking(true);
    onRecheck();
    window.setTimeout(() => setRechecking(false), 800);
  }

  return (
    <div className="panel" style={{ marginTop: 14 }}>
      <div className="panel-h">
        <h2>
          {state === 'confirmed'
            ? 'Your first visit landed'
            : state === 'blocked'
              ? 'Your site is refusing our tag'
              : 'Waiting for your first visit'}
        </h2>
      </div>
      <div className="panel-b">
        <div className="livecheck">
          <span
            className={`pulse${
              state === 'confirmed' ? ' ok' : state === 'help' || state === 'blocked' ? ' help' : ''
            }`}
            aria-hidden="true"
          />
          <div style={{ minWidth: 0 }}>
            {state === 'confirmed' ? (
              <p style={{ fontSize: 14.5 }}>{confirmedLine(firstEvent)}</p>
            ) : blocked ? (
              <>
                <p style={{ fontSize: 14.5 }}>{blocked.fix}</p>
                <p style={{ marginTop: 8, fontSize: 13, color: 'var(--muted)' }}>
                  Add this one address to the {blocked.directives.join(' and ')} line
                  {blocked.directives.length > 1 ? 's' : ''} you already have — do not replace what
                  is there:
                </p>
                <pre className="snippet" style={{ marginTop: 4 }}>
                  {blocked.snippet}
                </pre>
              </>
            ) : state === 'help' ? (
              <p style={{ fontSize: 14.5 }}>
                Nothing has arrived yet. That is almost always one of these — and all of them are
                quick to fix.
              </p>
            ) : (
              <p style={{ fontSize: 14.5 }}>
                Listening… the moment anyone opens your site, this lights up and your dashboard is
                ready.
              </p>
            )}

            {state !== 'confirmed' ? (
              <>
                <p style={{ marginTop: 8, fontSize: 13, color: 'var(--muted)' }}>
                  {state === 'blocked'
                    ? 'Once that is changed, run the check again. The rest of this list is worth a look too:'
                    : state === 'help'
                      ? 'Check these, then run the check again:'
                      : 'Nothing after 15 minutes? Check these:'}
                </p>
                <ul className="wont" style={{ marginTop: 4, fontSize: 13 }}>
                  {LIVE_CHECK_BLOCKERS.map((blocker) => (
                    <li key={blocker} style={{ padding: '3px 0' }}>
                      {blocker}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}

            <p style={{ marginTop: 10, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              {state === 'confirmed' ? (
                <a className="btn2 primary" href="/app">
                  Open your dashboard →
                </a>
              ) : (
                <>
                  {state === 'help' || state === 'blocked' ? (
                    <>
                      {blocked ? (
                        <CopyButton text={blocked.snippet} label="Copy the address" />
                      ) : null}
                      <CopyButton text={status.snippet.tag} label="Copy the snippet again" />
                      <button className="btn2" type="button" onClick={recheck} disabled={rechecking}>
                        {rechecking ? 'Checking…' : 'Check again'}
                      </button>
                    </>
                  ) : null}
                  <a className="btn2" href={testPageUrl} target="_blank" rel="noopener noreferrer">
                    Open the test page
                  </a>
                  <a href="/app" style={{ fontSize: 13 }}>
                    Skip for now →
                  </a>
                  <span style={{ fontSize: 13, color: 'var(--muted)' }}>(we keep listening)</span>
                </>
              )}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Name the customer's OWN first event. Path and country are shown only when
 * they were actually captured — absent stays absent, never a placeholder.
 */
function confirmedLine(firstEvent: OnboardingStatus['live_check']['first_event']): string {
  if (!firstEvent) return 'We saw your first visitor.';
  const where = firstEvent.path ? ` ${firstEvent.path}` : '';
  const from = firstEvent.country ? `, from ${countryName(firstEvent.country)}` : '';
  return `We saw your first visitor:${where}${from}.`;
}

function countryName(code: string): string {
  try {
    const names = new Intl.DisplayNames(['en'], { type: 'region' });
    return names.of(code.toUpperCase()) ?? code;
  } catch {
    return code;
  }
}
