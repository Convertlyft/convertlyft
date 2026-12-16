'use client';

import { useState } from 'react';

/**
 * The landing page's email capture — the design draft's `.capture` form
 * (Home view, hero + closing band), wired to POST /api/waitlist.
 *
 * Signup is invite-gated, so this is the one thing an uninvited visitor can
 * do here. A resubmit is answered exactly like a first submit by the route,
 * so this form never has to tell anyone they are "already on the list".
 */
export default function WaitlistForm({ id, fine }: { id: string; fine: string }) {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/waitlist', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        setError(
          res.status === 429
            ? 'That was a lot of tries — give it a minute and send it again.'
            : "That doesn't look like an email address — check it and send it again.",
        );
        setBusy(false);
        return;
      }
      // Both failure paths above clear `busy`; the success path has to as well,
      // or the button keeps reading "Adding you…" next to the confirmation.
      setBusy(false);
      setDone(true);
    } catch {
      setError("We couldn't reach the server — check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <form className="capture" onSubmit={onSubmit}>
      <label htmlFor={`${id}-email`}>Work email</label>
      <div className="row">
        <input
          id={`${id}-email`}
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          placeholder="you@yourstore.com"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={done}
        />
        <button className="btn" type="submit" disabled={busy || done}>
          {busy ? 'Adding you…' : 'Join the waitlist'}
        </button>
      </div>
      {done ? (
        <p className="ok">You&apos;re on the list — we&apos;ll write when your invite is ready.</p>
      ) : (
        <p className="fine">{fine}</p>
      )}
      {error ? <p className="err">{error}</p> : null}
    </form>
  );
}
