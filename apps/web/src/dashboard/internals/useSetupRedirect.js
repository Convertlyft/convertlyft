// A workspace with no site address opens on the setup wizard (MVP-LAUNCH S5).
//
// The DECISION is `shouldOpenWizard` (wizard-logic.js, tested); this is only
// the read that feeds it. It lives outside Dashboard.jsx because that file is
// at its 500-line limit.
//
// ONLY FROM HOME. Home is where sign-in lands; a link somebody followed to
// another room — the welcome mail's #/install, a Stripe return — is never
// hijacked. `ws` is `shellReads(...).ws`, which is null until someone is in, so
// no read leaves before the session check (internals/first-load.js).
//
// ONE LOOK PER WORKSPACE PER PAGE LOAD. After the wizard sends somebody Home,
// Home stays Home even in a browser that refused to remember the Skip.

import * as React from 'react';
import { CONNECT_BASE } from './channels-logic';
import { freshnessFor, liveKey, liveQueryClient, readJson } from './liveCache';
import { readSkipped, shouldOpenWizard } from './wizard-logic';
import { takeHomePick } from './plan-pick';

const looked = new Set();

const browserStorage = () => {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
};

export function useSetupRedirect(ws, page, navigate) {
  React.useEffect(() => {
    // Q35: a plan picked on /pricing before sign-up opens Billing on it, ahead of the wizard.
    const pick = ws ? takeHomePick(page, browserStorage()) : null;
    if (pick) {
      navigate('billing', pick);
      return undefined;
    }
    if (!ws || page !== 'home' || looked.has(ws)) return undefined;
    looked.add(ws);
    let settled = false;
    let cancelled = false;
    // L6: through the shared cache, under the key HomeGuide reads it by, so start-up asks once.
    const url = `${CONNECT_BASE}/connect/install/tag?ws=${ws}`;
    liveQueryClient.fetchQuery({ queryKey: liveKey(url), queryFn: () => readJson(url), staleTime: freshnessFor(url) }).then((body) => body, () => null).then((tag) => {
      settled = true;
      if (cancelled) return;
      if (shouldOpenWizard({ tag, skipped: readSkipped(ws, browserStorage()) })) navigate('setup');
    });
    return () => {
      cancelled = true;
      // An unanswered look did not happen (StrictMode mounts twice).
      if (!settled) looked.delete(ws);
    };
  }, [ws, page, navigate]);
}
