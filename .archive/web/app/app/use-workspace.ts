'use client';

import { useEffect, useState } from 'react';

export interface WorkspaceInfo {
  workspace_id: string;
  name: string;
  funnel_id: string;
  public_key: string;
  /** 'ecommerce' | 'lead_gen' | null — labels the funnel panel. */
  template: string | null;
  /** The address the screenshot cron photographs; null when none is on file.
   *  Settings (CVL-80 / T5) is where it can be added after onboarding. */
  site_url: string | null;
  /** Built server-side by lib/snippet — the ONE source of truth for the tag. */
  install_tag: string;
}

/** The slice of /api/onboarding/status every dashboard view needs. */
interface StatusResponse {
  workspace: {
    id: string;
    name: string;
    funnel_id: string | null;
    public_key: string;
    template: string | null;
    site_url?: string | null;
  };
  snippet: { tag: string };
}

/**
 * The workspace the dashboard is looking at, resolved server-side on every
 * view (CVL-67 / S4 — extracted from the pre-S4 single-page dashboard so the
 * Overview and Paid media views resolve it identically).
 *
 * Never a cached copy: the snippet depends on the workspace's funnel
 * template, which only the server knows. An account with no workspace belongs
 * in the wizard — that is the one flow that owns first-run.
 */
export function useWorkspace(): { workspace: WorkspaceInfo | null; loadError: boolean } {
  const [workspace, setWorkspace] = useState<WorkspaceInfo | null>(null);
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let cancelled = false;

    async function hydrate(): Promise<boolean> {
      const res = await fetch('/api/onboarding/status');
      if (!res.ok) return false;
      const status = (await res.json()) as StatusResponse;
      // No funnel means nothing on this page can render — treat it like no
      // workspace rather than sitting on "Opening your workspace…" forever.
      if (!status.workspace.funnel_id) return false;
      if (!cancelled) {
        setWorkspace({
          workspace_id: status.workspace.id,
          name: status.workspace.name,
          funnel_id: status.workspace.funnel_id,
          public_key: status.workspace.public_key,
          template: status.workspace.template,
          site_url: status.workspace.site_url ?? null,
          install_tag: status.snippet.tag,
        });
      }
      return true;
    }

    void (async () => {
      try {
        if (await hydrate()) return;
        // No workspace bound to this browser: sign in, start the wizard, or
        // pick the account's first workspace back up.
        const listed = await fetch('/api/workspaces/list');
        if (listed.status === 401) {
          window.location.href = '/signin';
          return;
        }
        const workspaces = (await listed.json()) as Array<{ workspace_id: string }>;
        if (workspaces.length === 0) {
          window.location.href = '/onboarding';
          return;
        }
        await fetch(`/api/workspaces/${workspaces[0]!.workspace_id}/session`, { method: 'POST' });
        if (!(await hydrate()) && !cancelled) setLoadError(true);
      } catch {
        if (!cancelled) setLoadError(true);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  return { workspace, loadError };
}

/** The template label the draft prints under the funnel panel heading. */
export function templateLabel(template: string | null): string {
  if (template === 'ecommerce') return 'Ecommerce template';
  if (template === 'lead_gen') return 'Lead-gen template';
  return 'Default funnel';
}
