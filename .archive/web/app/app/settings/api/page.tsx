'use client';

import AppShell from '../../components/app-shell';
import { useWorkspace } from '../../use-workspace';
import TokenPanel from './token-panel';

/**
 * Settings → API tokens (CVL-176 / S5).
 *
 * A sub-page of Settings rather than a new sidebar entry: the nav is the
 * design draft's tpl-shell and its own rule is that nothing links to an
 * unshipped view — growing it for a page reachable in one click from Settings
 * would be a change to the shell for a change's sake. `current` therefore
 * stays `/app/settings`, so Settings is the highlighted section while you are
 * in here, which is where you came from and where Back goes.
 */
export default function ApiTokensPage() {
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
    <AppShell title="API tokens" current="/app/settings" workspace={workspace}>
      <div className="v9">
        <TokenPanel />
      </div>
    </AppShell>
  );
}
