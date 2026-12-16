'use client';

import { useEffect, useState } from 'react';

interface WorkspaceListItem {
  workspace_id: string;
  name: string;
  funnel_id: string;
}

/**
 * "You're looking at: <site> ▾" — trial-grade workspace switcher. Choosing
 * one re-issues the session cookie for it and reloads, so every panel
 * re-reads under the new session.
 *
 * The session cookie is the ONLY carrier of "which workspace am I looking
 * at". This used to mirror the choice into a `convertlyft.workspace`
 * localStorage blob for a first-run path that T5 rerouted; nothing has read
 * it since, so writing it only risked a second, staler answer to a question
 * the cookie already answers.
 */
export default function WorkspaceSwitcher({ currentId }: { currentId: string }) {
  const [workspaces, setWorkspaces] = useState<WorkspaceListItem[]>([]);
  const [switching, setSwitching] = useState(false);

  useEffect(() => {
    fetch('/api/workspaces/list')
      .then((res) => (res.ok ? res.json() : []))
      .then((data: WorkspaceListItem[]) => setWorkspaces(data))
      .catch(() => {});
  }, []);

  async function switchTo(workspaceId: string) {
    if (workspaceId === currentId || switching) return;
    setSwitching(true);
    try {
      const res = await fetch(`/api/workspaces/${encodeURIComponent(workspaceId)}/session`, {
        method: 'POST',
      });
      if (!res.ok) return;
      window.location.reload();
    } finally {
      setSwitching(false);
    }
  }

  if (workspaces.length <= 1) return null;

  const current = workspaces.find((w) => w.workspace_id === currentId);

  return (
    <div className="card" style={{ padding: '12px 16px', display: 'flex', alignItems: 'center', gap: 8 }}>
      <span className="muted small">You&apos;re looking at:</span>
      <select
        aria-label="Workspace"
        value={currentId}
        disabled={switching}
        onChange={(e) => switchTo(e.target.value)}
        className="input"
        style={{ width: 'auto', fontWeight: 600, padding: '6px 10px' }}
      >
        {current ? null : <option value={currentId}>This workspace</option>}
        {workspaces.map((w) => (
          <option key={w.workspace_id} value={w.workspace_id}>
            {w.name}
          </option>
        ))}
      </select>
    </div>
  );
}
