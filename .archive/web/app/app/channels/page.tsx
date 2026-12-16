'use client';

import AppShell from '../components/app-shell';
import { useWorkspace } from '../use-workspace';
import ChannelCards from './channel-cards';

/**
 * Channels (Connect S1 CVL-123, S3 CVL-125, S5 CVL-127) — the persistent
 * dashboard home of the channel cards, reachable from the nav for every
 * tenant who skipped the wizard step (PRD: the dashboard section renders the
 * same cards). All card behavior lives in ChannelCards, shared with the
 * onboarding wizard's "Connect your channels" step.
 */
export default function ChannelsPage() {
  const { workspace, loadError } = useWorkspace();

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
    <AppShell title="Channels" current="/app/channels" workspace={workspace}>
      {/* CVL-202 seam 5. `ChannelCards` carries its own `.v9` scope because the
          onboarding wizard renders the same component inside `.cvl-auth`; the
          wrapper here is for this page's own layout. */}
      {/* No layout wrapper here: `ChannelCards` is the grid, because it has to
          be the grid in the wizard too. */}
      <ChannelCards />
    </AppShell>
  );
}
