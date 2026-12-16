'use client';

import { useState } from 'react';

/**
 * Wizard step 1 — the workspace itself. The design draft jumps straight to
 * the template picker; the site address is a PRD requirement (A6: S8's
 * screenshot cron needs a domain), so it is captured here in the draft's own
 * panel + field patterns.
 */
export default function SitePanel({ onCreated }: { onCreated: () => void }) {
  const [name, setName] = useState('');
  const [siteUrl, setSiteUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/workspaces', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), site_url: siteUrl.trim() }),
      });
      setBusy(false);
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as {
          error?: string;
          errors?: Array<{ message?: string }>;
        } | null;
        setError(body?.errors?.[0]?.message ?? body?.error ?? 'We could not create the workspace.');
        return;
      }
      onCreated();
    } catch {
      setError("We couldn't reach the server — check your connection and try again.");
      setBusy(false);
    }
  }

  return (
    <form className="panel" onSubmit={onSubmit}>
      <div className="panel-h">
        <h2>Which site are we watching?</h2>
        <span className="sub">one workspace per site — you can add more later</span>
      </div>
      <div className="panel-b">
        <div className="field" style={{ marginTop: 0 }}>
          <label htmlFor="ob-name">What should we call it?</label>
          <input
            id="ob-name"
            type="text"
            required
            autoComplete="off"
            placeholder="Your site's name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="field">
          <label htmlFor="ob-site">Site address</label>
          <input
            id="ob-site"
            type="text"
            required
            inputMode="url"
            autoComplete="url"
            placeholder="yoursite.com"
            value={siteUrl}
            onChange={(e) => setSiteUrl(e.target.value)}
          />
        </div>
        <p style={{ marginTop: 14 }}>
          <button className="btn2 primary" type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create workspace'}
          </button>
        </p>
        {error ? (
          <p style={{ marginTop: 10, fontSize: 13.5, color: 'var(--red)' }}>{error}</p>
        ) : null}
      </div>
    </form>
  );
}
