'use client';

import { useEffect, useState } from 'react';
import AppShell from '../components/app-shell';
import { useWorkspace } from '../use-workspace';
import DeviceApproval from './device-approval';

/** /app/device (CVL-175) — RFC 8628's verification_uri: where a signed-in
 *  human lands to approve or deny a device that asked for a credential.
 *
 *  `?user_code=` read from `window.location` in an effect, not
 *  `useSearchParams()` — the same choice `app/app/page.tsx` made for its own
 *  `?stage=` deep link, so this page needs no Suspense boundary and renders
 *  identically on the server. `useSearchParams()` here failed the CI build:
 *  "should be wrapped in a suspense boundary". */
export default function DevicePage() {
  const { workspace, loadError } = useWorkspace();
  const [userCode, setUserCode] = useState<string | null>(null);

  useEffect(() => {
    setUserCode(new URLSearchParams(window.location.search).get('user_code'));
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
    <AppShell title="Approve a device" current="/app/device" workspace={workspace}>
      <DeviceApproval initialUserCode={userCode ?? ''} />
    </AppShell>
  );
}
