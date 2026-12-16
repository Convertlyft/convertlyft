'use client';

import { useState } from 'react';
import { startGithubSignIn, startGoogleSignIn, type FlowResult } from '../../lib/auth-flow';

/**
 * "Continue with Google" / "Continue with GitHub" (CVL-129 / CVL-130), shared
 * by both auth cards. The route hands back the GoTrue authorize URL; whatever
 * invite material the card holds rides along so the gate at the callback can
 * honor it. The invite gate itself is server-side — these buttons just carry
 * the proof. The "or" divider renders once, with the first button.
 */
interface OAuthButtonProps {
  inviteCode?: string;
  inviteToken?: string;
  onError: (message: string | null) => void;
  /** A card's chance to veto with a sentence BEFORE the consent round-trip —
   *  the gate at the callback would deny anyway, but only after burning a
   *  trip through the provider's screens. */
  beforeStart?: () => string | null;
}

/** The official Google "G", colors mandated by their sign-in guidelines. */
function GoogleMark() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

/** The GitHub mark, currentColor per their brand guidance. */
function GithubMark() {
  return (
    <svg aria-hidden="true" width="18" height="18" viewBox="0 0 16 16" fill="currentColor">
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

function OAuthButton({
  label,
  busyLabel,
  divider,
  mark,
  start,
  inviteCode,
  inviteToken,
  onError,
  beforeStart,
}: OAuthButtonProps & {
  label: string;
  busyLabel: string;
  divider?: boolean;
  mark: React.ReactNode;
  start: (input: { inviteCode?: string; inviteToken?: string }) => Promise<FlowResult>;
}) {
  const [busy, setBusy] = useState(false);

  async function onClick() {
    const veto = beforeStart?.();
    if (veto) {
      onError(veto);
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const result = await start({
        inviteCode: inviteCode || undefined,
        inviteToken: inviteToken || undefined,
      });
      if (!result.ok) {
        onError(result.error);
        setBusy(false);
        return;
      }
      window.location.href = result.next!;
    } catch {
      onError("We couldn't reach the server — check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <>
      {divider ? (
        <div className="or" aria-hidden="true">
          or
        </div>
      ) : null}
      <button type="button" className="btn2 gbtn" onClick={onClick} disabled={busy}>
        {mark}
        {busy ? busyLabel : label}
      </button>
    </>
  );
}

export function GoogleButton(props: OAuthButtonProps) {
  return (
    <OAuthButton
      {...props}
      label="Continue with Google"
      busyLabel="Opening Google…"
      mark={<GoogleMark />}
      start={startGoogleSignIn}
      divider
    />
  );
}

export function GithubButton(props: OAuthButtonProps) {
  return (
    <OAuthButton
      {...props}
      label="Continue with GitHub"
      busyLabel="Opening GitHub…"
      mark={<GithubMark />}
      start={startGithubSignIn}
    />
  );
}
