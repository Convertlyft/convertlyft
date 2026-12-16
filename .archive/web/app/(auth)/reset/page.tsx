'use client';

import { useEffect, useState } from 'react';
import { completePasswordReset } from '../../../lib/auth-flow';

/**
 * /reset — finishing a password reset from the emailed link. The draft draws
 * the reset REQUEST card (inside Sign in) but no completion view; this is
 * that card's twin, same structure and voice.
 *
 * Supabase Auth puts the recovery token in the URL FRAGMENT, which never
 * reaches a server — so it is read here in the browser and posted to
 * /api/auth/reset/confirm.
 */
export default function ResetPasswordPage() {
  // undefined = the fragment has not been read yet; null = read, no token.
  const [accessToken, setAccessToken] = useState<string | null | undefined>(undefined);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    setAccessToken(fragment.get('access_token'));
  }, []);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await completePasswordReset({ accessToken: accessToken ?? '', password });
      setBusy(false);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDone(true);
    } catch {
      setError("We couldn't reach the server — check your connection and try again.");
      setBusy(false);
    }
  }

  // A link with no token can never finish — say so before anyone types a new
  // password into a form that was always going to refuse it.
  if (accessToken === null) {
    return (
      <div className="authcard">
        <h1>That link isn&apos;t active.</h1>
        <p className="hint">
          This reset link isn&apos;t active anymore — send yourself a new one.
        </p>
        <p className="swap">
          <a href="/signin?reset=1">Email me a new reset link</a>
        </p>
      </div>
    );
  }

  if (done) {
    return (
      <div className="authcard">
        <h1>That&apos;s done.</h1>
        <p className="hint">Your new password is set — sign in with it and you&apos;re back in.</p>
        <p className="swap">
          <a href="/signin">Back to sign in</a>
        </p>
      </div>
    );
  }

  return (
    <form className="authcard" onSubmit={onSubmit}>
      <h1>Choose a new password.</h1>
      <p className="hint">Pick something you&apos;ll remember — at least 8 characters.</p>
      <div className="field">
        <label htmlFor="rn-pass">New password</label>
        <input
          id="rn-pass"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <button className="btn" type="submit" disabled={busy}>
        {busy ? 'Saving…' : 'Save new password'}
      </button>
      {error ? <p className="err">{error}</p> : null}
      <p className="swap">
        <a href="/signin">Back to sign in</a>
      </p>
    </form>
  );
}
