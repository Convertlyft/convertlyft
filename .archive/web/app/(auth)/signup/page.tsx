'use client';

import { useEffect, useState } from 'react';
import { submitSignup } from '../../../lib/auth-flow';
import { INVITE_TOKEN_PARAM } from '../../../lib/invite-link';
import { GithubButton, GoogleButton } from '../google-button';

/**
 * /signup — the design draft's Sign up view (v-signup): invite code, email,
 * password. Copy is the draft's, verbatim. The invite gate itself lives in
 * POST /api/auth/signup (S1); this page shows what it says.
 *
 * A teammate arrives here through their owner's invite LINK, which carries the
 * token in `?invite=` (CVL-25 / H2). They have no invite code and never will,
 * so when a token is present the code field is not asked for — the token is
 * their door, and it opens exactly one workspace.
 */
export default function SignUpPage() {
  const [inviteCode, setInviteCode] = useState('');
  const [inviteToken, setInviteToken] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get(INVITE_TOKEN_PARAM);
    if (token) setInviteToken(token);
  }, []);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await submitSignup({ email, password, inviteCode, inviteToken });
      if (!result.ok) {
        setError(result.error);
        setBusy(false);
        return;
      }
      // The confirmation replaces "Creating account…" — never sits next to it.
      setBusy(false);
      setDone(true);
      window.location.href = result.next ?? '/onboarding';
    } catch {
      setError("We couldn't reach the server — check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <form className="authcard" onSubmit={onSubmit}>
      <h1>Let&apos;s set up your site.</h1>
      <p className="hint">
        Three steps from here to live data — pick your site type, paste one script, watch the first
        visit land.
      </p>
      {inviteToken ? (
        <p className="hint">
          You were invited to a workspace. Create your account with the address the invite was sent
          to, and you will land on it with a read-only seat.
        </p>
      ) : (
        <div className="field">
          <label htmlFor="su-code">Invite code</label>
          <input
            id="su-code"
            type="text"
            required
            autoComplete="off"
            autoCapitalize="characters"
            value={inviteCode}
            onChange={(e) => setInviteCode(e.target.value)}
          />
          <div className="below">
            <a href="/">No code? Join the waitlist</a>
          </div>
        </div>
      )}
      <div className="field">
        <label htmlFor="su-email">Email</label>
        <input
          id="su-email"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
      </div>
      <div className="field">
        <label htmlFor="su-pass">Password</label>
        <input
          id="su-pass"
          type="password"
          required
          autoComplete="new-password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      <button className="btn" type="submit" disabled={busy || done}>
        {busy ? 'Creating account…' : 'Create account'}
      </button>
      {/* One slot, shared with the OAuth doors, directly under the submit
          button — see signin/page.tsx for why it moved up here. It carries
          the "type your invite code first" veto too, which is about the field
          above, not about the provider buttons below. */}
      {error ? (
        <p className="err" role="alert">
          {error}
        </p>
      ) : null}
      {/* The same two doors apply: the gate at the callback wants the invite
          code (or link token) this card holds, so the veto below insists the
          code is typed BEFORE the trip through the provider's screens — the
          server would only deny it afterwards. */}
      <GoogleButton
        inviteCode={inviteCode}
        inviteToken={inviteToken}
        onError={setError}
        beforeStart={() =>
          inviteToken || inviteCode.trim()
            ? null
            : 'Enter your invite code first, then continue with Google.'
        }
      />
      <GithubButton
        inviteCode={inviteCode}
        inviteToken={inviteToken}
        onError={setError}
        beforeStart={() =>
          inviteToken || inviteCode.trim()
            ? null
            : 'Enter your invite code first, then continue with GitHub.'
        }
      />
      {done ? <p className="done-ok">Account created — on to your workspace.</p> : null}
      <p className="swap">
        Already set up?{' '}
        <a href={inviteToken ? `/signin?${INVITE_TOKEN_PARAM}=${encodeURIComponent(inviteToken)}` : '/signin'}>
          Sign in
        </a>
      </p>
    </form>
  );
}
