'use client';

import { useState } from 'react';

/**
 * Email capture shared by all three brand-direction candidates.
 *
 * It exists separately from app/waitlist-form.tsx because that component's
 * markup is the incumbent draft's `.capture` shape and its class names carry
 * the incumbent's styling contract. The three candidates need the same
 * behaviour under three different visual systems, so the class names are
 * parameters here and the behaviour is not duplicated three times.
 *
 * Wire-identical to the shipped form: POST /api/waitlist, which always answers
 * 200 for a well-formed address (apps/web/app/api/waitlist/route.ts) so a
 * resubmit cannot probe whether an address is already on the list. That is why
 * there is no "already on the list" branch to write.
 */
export default function SubscribeForm({
  id,
  fine,
  cta = 'Join the waitlist',
  busyLabel = 'Adding you…',
  label = 'Work email',
  placeholder = 'you@yoursite.com',
  classes,
}: {
  id: string;
  fine: string;
  cta?: string;
  busyLabel?: string;
  label?: string;
  placeholder?: string;
  classes: {
    form: string;
    label: string;
    row: string;
    button: string;
    fine: string;
    ok: string;
    err: string;
  };
}) {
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
      setBusy(false);
      setDone(true);
    } catch {
      setError("We couldn't reach the server — check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <form className={classes.form} onSubmit={onSubmit} noValidate={false}>
      <label className={classes.label} htmlFor={`${id}-email`}>
        {label}
      </label>
      <div className={classes.row}>
        <input
          id={`${id}-email`}
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          placeholder={placeholder}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={done}
        />
        <button className={classes.button} type="submit" disabled={busy || done}>
          {busy ? busyLabel : cta}
        </button>
      </div>
      {done ? (
        <p className={classes.ok}>
          You&apos;re on the list — we&apos;ll write when your invite is ready.
        </p>
      ) : (
        <p className={classes.fine}>{fine}</p>
      )}
      {error ? <p className={classes.err}>{error}</p> : null}
    </form>
  );
}
