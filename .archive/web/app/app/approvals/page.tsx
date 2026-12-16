'use client';

import AppShell from '../components/app-shell';
import { useWorkspace } from '../use-workspace';
import ApprovalList from './approval-list';

/** Approvals (CVL-119) — the queue of changes waiting on the owner, and the
 *  Undo for the ones they let through. */
export default function ApprovalsPage() {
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
    <AppShell title="Approvals" current="/app/approvals" workspace={workspace}>
      {/* CVL-202: `ApprovalList` has no other consumer, so the v9 scope
          belongs to the page — same call as `/app/cro`'s `HeatmapPanel`. */}
      <div className="v9">
        <ApprovalList />
      </div>
    </AppShell>
  );
}
