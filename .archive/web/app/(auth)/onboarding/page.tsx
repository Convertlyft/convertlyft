'use client';

import { useCallback, useEffect, useState } from 'react';
import ConnectPanel from './connect-panel';
import LiveCheckPanel from './live-check-panel';
import SitePanel from './site-panel';
import SnippetPanel from './snippet-panel';
import TemplatePanel from './template-panel';
import type { OnboardingStatus } from './types';

/**
 * /onboarding — the design draft's Onboarding view (v-onboard): progress rail,
 * template picker, snippet card, live check. The wizard never blocks the
 * dashboard ("Skip for now" is always visible) and re-runs the live check on
 * every visit until the first event lands.
 */
export default function OnboardingPage() {
  const [status, setStatus] = useState<OnboardingStatus | null>(null);
  const [needsWorkspace, setNeedsWorkspace] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    // A rejected fetch, or a non-JSON error body, must never leave the wizard
    // stuck on "Opening your workspace…" forever.
    try {
      const res = await fetch('/api/onboarding/status');
      if (res.ok) {
        setStatus((await res.json()) as OnboardingStatus);
        setNeedsWorkspace(false);
        setLoadError(null);
        return;
      }
      if (res.status !== 401) {
        setLoadError("We can't reach your workspace right now. Refresh the page — if it keeps happening, tell us.");
        return;
      }
      // 401 from the status route means "no workspace selected" — which is
      // either a brand-new account (create one) or a browser without the
      // selector cookie (pick the first one back).
      const listed = await fetch('/api/workspaces/list');
      if (listed.status === 401) {
        window.location.href = '/signin';
        return;
      }
      const workspaces = (await listed.json()) as Array<{ workspace_id: string }>;
      if (workspaces.length === 0) {
        setNeedsWorkspace(true);
        return;
      }
      await fetch(`/api/workspaces/${workspaces[0]!.workspace_id}/session`, { method: 'POST' });
      const retry = await fetch('/api/onboarding/status');
      if (retry.ok) setStatus((await retry.json()) as OnboardingStatus);
      else setNeedsWorkspace(true);
    } catch {
      setLoadError("We can't reach your workspace right now. Refresh the page — if it keeps happening, tell us.");
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Keep listening while the page is open — the draft promises the check
  // lights up "the moment anyone opens your site".
  useEffect(() => {
    if (!status || status.live_check.state === 'confirmed') return;
    const timer = window.setInterval(() => void load(), 5000);
    return () => window.clearInterval(timer);
  }, [status, load]);

  const confirmed = status?.live_check.state === 'confirmed';
  // The wizard never blocks the dashboard. Once the live check is on screen it
  // carries the escape itself (the draft draws it in that row); every earlier
  // branch — load error, "name your site", still opening — would otherwise
  // have none, including the very first screen a new signup sees.
  // ...except the "name your site" branch, which has nowhere to escape TO:
  // /app cannot resolve a workspace this account does not own yet and sends
  // the person straight back here. An escape into a loop is not an escape.
  const showSkip = (loadError !== null || status === null) && !needsWorkspace;

  return (
    <div className="wizard">
      {loadError ? (
        <div className="panel">
          <div className="panel-b">
            <p>{loadError}</p>
          </div>
        </div>
      ) : (
        <>
          <Progress step={confirmed ? 3 : status ? 2 : 1} state={status?.live_check.state} />
          {needsWorkspace ? (
            <SitePanel onCreated={() => void load()} />
          ) : !status ? (
            <div className="panel">
              <div className="panel-b">
                <p>Opening your workspace…</p>
              </div>
            </div>
          ) : (
            <>
              <TemplatePanel status={status} onPicked={() => void load()} />
              <SnippetPanel status={status} />
              <LiveCheckPanel status={status} onRecheck={() => void load()} />
              {/* CVL-127: the "Connect your channels" step appears AFTER
                  snippet confirmation and never blocks it — the live-check
                  panel above keeps its own dashboard link. */}
              {confirmed ? <ConnectPanel /> : null}
            </>
          )}
        </>
      )}

      {showSkip ? (
        <p className="skip">
          <a href="/app">Skip for now →</a> <span>(you can finish this any time)</span>
        </p>
      ) : null}
    </div>
  );
}

/**
 * The draft's three-step rail. Step 3's label carries the live-check state,
 * which is the only thing about it that can change.
 */
export function Progress({
  step,
  state,
}: {
  step: 1 | 2 | 3;
  state?: 'listening' | 'help' | 'confirmed' | 'blocked';
}) {
  // CVL-104: `blocked` needs its own case here for the same reason it needed
  // one in the panel — widening the union above without adding a branch just
  // moves the optimistic fall-through up a component. The rail sat directly
  // above a heading reading "Your site is refusing our tag" and said
  // "First data — listening".
  const thirdLabel =
    state === 'confirmed'
      ? 'First data — confirmed'
      : state === 'blocked'
        ? 'First data — blocked'
        : state === 'help'
          ? 'First data — nothing yet'
          : 'First data — listening';
  return (
    <div className="prog">
      <span className="pstep donep">
        <span className="pn">✓</span>Account
      </span>
      <span className="pline" />
      <span className={`pstep ${step === 3 ? 'donep' : 'now'}`}>
        <span className={`pn${step === 3 ? '' : ' num'}`}>{step === 3 ? '✓' : '2'}</span>Set up
        &amp; install
      </span>
      <span className="pline" />
      <span className={`pstep${step === 3 ? ' donep' : ''}`}>
        <span className={`pn${step === 3 ? '' : ' num'}`}>{step === 3 ? '✓' : '3'}</span>
        {thirdLabel}
      </span>
    </div>
  );
}
