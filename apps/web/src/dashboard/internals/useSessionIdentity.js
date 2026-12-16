// Live identity for the sidebar card. ensureSession() is memoized in auth.js,
// so however many components mount this hook there is one validation and one
// shared answer. No session (local run, gate off) keeps the local fallback —
// the only person in a local, ungated build is the owner.
import * as React from 'react';
import { ensureSession } from './auth';

// CVL-614 #10: the demo (/demo, gate off) showed every visitor "owner · local session", an internal label with a
// banned word. Nobody is signed in there, or in a local build: say that.
export const LOCAL_IDENTITY = { name: 'owner', email: 'not signed in' };

/** 1–2 letter avatar initials from the display name. */
export function initialsOf(name) {
  const words = String(name ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return '?';
  return words
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');
}

/** {name, email} for the signed-in identity, or the local fallback.
 *  name: session name (GoTrue claims) → legacy github login → email
 *  local-part; email line falls back to the provider for providers that
 *  return no email. */
export function useSessionIdentity() {
  const [identity, setIdentity] = React.useState(LOCAL_IDENTITY);
  React.useEffect(() => {
    let alive = true;
    ensureSession().then((session) => {
      if (!alive || !session) return;
      const name =
        session.name ??
        session.login ??
        (session.email ? session.email.split('@')[0] : LOCAL_IDENTITY.name);
      // provider: who signed in, or 'view-as' (an admin's read-only view), for what only a signed-in person sees.
      setIdentity({ name, email: session.email ?? session.provider ?? LOCAL_IDENTITY.email, provider: session.provider });
    });
    return () => {
      alive = false;
    };
  }, []);
  return identity;
}
