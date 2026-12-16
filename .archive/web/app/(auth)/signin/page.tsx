'use client';

import { useEffect, useState } from 'react';
import {
  githubReturnMessage,
  googleReturnMessage,
  requestPasswordReset,
  submitSignin,
} from '../../../lib/auth-flow';
import { INVITE_TOKEN_PARAM } from '../../../lib/invite-link';
import { GithubButton, GoogleButton } from '../google-button';

/**
 * /signin — the design draft's Sign in view (v-signin): one card, with the
 * reset-request card swapped in behind "Forgot password?". Every decision
 * (which route, where it lands, what the failure says) lives in lib/auth-flow,
 * asserted in tests/37.
 */
export default function SignInPage() {
  const [mode, setMode] = useState<'signin' | 'reset'>('signin');

  // /reset's dead-link card sends people here for a fresh link (?reset=1) —
  // straight onto the reset card, not a second hop through "Forgot password?".
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('reset')) setMode('reset');
  }, []);

  return mode === 'signin' ? (
    <SignInCard onForgot={() => setMode('reset')} />
  ) : (
    <ResetRequestCard onBack={() => setMode('signin')} />
  );
}

function SignInCard({ onForgot }: { onForgot: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  // An invited teammate who already has an account follows the same link and
  // ends up here; the token still has to travel, or the claim finds nothing
  // (CVL-25 / H2 — an invite is no longer claimed by the address alone).
  // The OAuth callbacks also land their failures here, as `?google=` / `?github=`.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get(INVITE_TOKEN_PARAM);
    if (token) setInviteToken(token);
    setError(
      googleReturnMessage(params.get('google')) ?? githubReturnMessage(params.get('github')),
    );
  }, []);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await submitSignin({ email, password, inviteToken });
      if (!result.ok) {
        setError(result.error);
        setBusy(false);
        return;
      }
      // The confirmation replaces "Signing in…" — it never sits next to it.
      setBusy(false);
      setDone(true);
      window.location.href = result.next ?? '/app';
    } catch {
      setError("We couldn't reach the server — check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <form className="authcard" onSubmit={onSubmit}>
      <h1>Welcome back.</h1>
      <p className="hint">Your workspaces are where you left them.</p>
      <div className="field">
        <label htmlFor="si-email">Email</label>
        <input
          id="si-email"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="si-pass">Password</label>
        <input
          id="si-pass"
          type="password"
          required
          autoComplete="current-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <div className="below">
          <button type="button" className="linkbtn" onClick={onForgot}>
            Forgot password?
          </button>
        </div>
      </div>
      <button className="btn" type="submit" disabled={busy || done}>
        {busy ? 'Signing in…' : 'Sign in'}
      </button>
      {/* One slot, shared with the OAuth doors (they set the same state) —
          but it sits directly under the submit button, because that is the
          door most people push and the message was landing ~200px below it,
          under two buttons it had nothing to do with. role=alert so it is
          announced rather than only drawn. */}
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <GoogleButton inviteToken={inviteToken} onError={setError} />
      <GithubButton inviteToken={inviteToken} onError={setError} />
      {done ? <p className="done-ok">Signed in — opening your workspace.</p> : null}
      <p className="swap">
        New here? <a href="/signup">Sign up with an invite</a>
      </p>
    </form>
  );
}

function ResetRequestCard({ onBack }: { onBack: () => void }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await requestPasswordReset(email);
      setBusy(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setSent(true);
    } catch {
      setError("We couldn't reach the server — check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <form className="authcard" onSubmit={onSubmit}>
      <h1>Reset your password.</h1>
      <p className="hint">We&apos;ll email you a link — one click and you&apos;re back in.</p>
      <div className="field">
        <label htmlFor="rs-email">Email</label>
        <input
          id="rs-email"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      <button className="btn" type="submit" disabled={busy || sent}>
        {busy ? 'Sending…' : 'Email me a reset link'}
      </button>
      {sent ? (
        <p className="done-ok">
          If that address has an account, the link is on its way — check your inbox.
        </p>
      ) : null}
      {/* Already sits under its button; it just never announced itself. */}
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      <p className="swap">
        <button type="button" className="linkbtn" onClick={onBack}>
          Back to sign in
        </button>
      </p>
    </form>
  );
}
