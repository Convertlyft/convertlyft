'use client';

import { useEffect, useState } from 'react';
import AppShell from '../components/app-shell';
import { useWorkspace } from '../use-workspace';

/**
 * Search (CVL-202) — how people find this site on Google.
 *
 * THE OTHER SURFACE THE FRAMEWORK WAS NEVER ASKED TO DRAW, and the one the
 * ticket is most explicit about, because it has no data at all:
 *
 *   > ships as the honest empty state: "Search Console is not connected", one
 *   > action. The missing connection IS the content. Wires to real data when
 *   > the connector slice lands.
 *
 * Measured 2026-08-19, `/app/search` answered `404 /404` in production.
 *
 * THE STATE IS MEASURED, NOT ASSUMED. A page that hardcoded "not connected"
 * would be wrong the day somebody connects one, and would keep saying it — the
 * exact shape of failure CVL-303 was about. So it asks
 * `/api/connect/channels`, the same endpoint the Channels page reads, and
 * renders what came back. There are three honest answers and this page can give
 * all three:
 *
 *   asking      -> "Loading…", because a read in flight is not a verdict
 *   absent      -> name the connector and offer the one action that fixes it
 *   connected   -> say the connector is there AND that the reading is not, which
 *                  is a different sentence and a different person's problem
 *
 * The third matters most. When the connector lands, this page must not quietly
 * keep showing "not connected", and it must not show an empty chart either —
 * "we cannot measure this yet" is the law (`.claude/rules/voice.md`), never a
 * plausible number.
 *
 * NO FRESHNESS LINE, deliberately. `.pagehead` carries one freshness class per
 * data source and there is no source yet; `f-nightly` on a page reading nothing
 * would be a cadence claim about a query that does not run.
 */

const PROVIDER = 'google_search_console';

interface ChannelRow {
  provider: string;
  status: 'connected' | 'needs_reauth' | 'disconnected' | null;
}

type Phase = 'asking' | 'absent' | 'connected' | 'unreadable';

export default function SearchPage() {
  const { workspace, loadError } = useWorkspace();
  const [phase, setPhase] = useState<Phase>('asking');

  useEffect(() => {
    let live = true;
    void (async () => {
      const res = await fetch('/api/connect/channels').catch(() => null);
      if (!live) return;
      if (!res || !res.ok) {
        // A read that failed is NOT "not connected". Saying so would be a
        // verdict this page did not earn, and the fix for the two is different.
        setPhase('unreadable');
        return;
      }
      const body = (await res.json().catch(() => null)) as { channels?: ChannelRow[] } | null;
      if (!live) return;
      const row = (body?.channels ?? []).find((c) => c.provider === PROVIDER);
      setPhase(row?.status === 'connected' ? 'connected' : 'absent');
    })();
    return () => {
      live = false;
    };
  }, []);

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
    <AppShell title="Search" current="/app/search" workspace={workspace}>
      {/* CVL-202: the v9 scope class is what makes v9.css's rules apply at all —
          .pagehead, .empty and .btn below have no styling home outside it. */}
      <div className="v9">
      <div className="pagehead">
        <h1 className="page-title">How people find this site on Google</h1>
      </div>

      <div className="card">
        <div className="cardhead">
          <h2 className="section-title">Google Search Console</h2>
        </div>

        {phase === 'asking' ? (
          // LOADING IS NOT EMPTY: the same rule the speed page states. "Not
          // connected" is a verdict on a read that has finished.
          <p className="loading">Loading…</p>
        ) : phase === 'unreadable' ? (
          <div className="empty">
            <h3>We could not check your connections</h3>
            <p>
              Something went wrong reading this workspace&rsquo;s connections, so we cannot say
              whether Search Console is connected. Please refresh the page.
            </p>
          </div>
        ) : phase === 'absent' ? (
          <div className="empty">
            <h3>Search Console is not connected</h3>
            <p>
              Connect Google Search Console and we can show which searches bring people here, which
              pages they land on, and where you slipped down the results. Until then we have nothing
              to read, so this page shows nothing rather than guessing.
            </p>
            <p>
              <a className="btn" href="/app/channels">
                Connect Search Console
              </a>
            </p>
          </div>
        ) : (
          <div className="empty">
            <h3>Connected — no search readings yet</h3>
            <p>
              Search Console is connected for this workspace, but we are not reading search
              performance from it yet. That part is still being built. Nothing is wrong with your
              connection, and there is nothing for you to do.
            </p>
          </div>
        )}
      </div>
      </div>
    </AppShell>
  );
}
