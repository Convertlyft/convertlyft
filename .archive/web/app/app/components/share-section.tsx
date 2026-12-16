'use client';

import { useEffect, useState } from 'react';

/** "Share your live funnel" — public link create/copy/revoke. */
export default function ShareSection({ funnelId }: { funnelId: string }) {
  const [shareUrl, setShareUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    fetch(`/api/funnels/${encodeURIComponent(funnelId)}/public-token`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { public_url?: string } | null) => {
        if (data?.public_url) setShareUrl(`${window.location.origin}${data.public_url}`);
      })
      .catch(() => {});
  }, [funnelId]);

  async function share() {
    const res = await fetch(`/api/funnels/${encodeURIComponent(funnelId)}/public-token`, {
      method: 'POST',
    }).catch(() => null);
    if (res?.ok) {
      const data = (await res.json()) as { public_url: string };
      setShareUrl(`${window.location.origin}${data.public_url}`);
    }
  }

  async function stop() {
    await fetch(`/api/funnels/${encodeURIComponent(funnelId)}/public-token`, {
      method: 'DELETE',
    }).catch(() => {});
    setShareUrl(null);
  }

  async function copy() {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable — the link stays selectable.
    }
  }

  return (
    <section className="card">
      <h2 className="section-title">Share your live funnel</h2>
      {shareUrl ? (
        <>
          <p className="muted" style={{ marginTop: 8 }}>
            Anyone with this link can watch this funnel&apos;s numbers. No visitor details are
            shared.
          </p>
          <pre className="codeblock">{shareUrl}</pre>
          <div className="btn-row">
            {/* One primary per section: copying the link is the action this
                panel exists for; stopping is quiet (ghost) — and never red,
                which BRAND.md reserves for broken, not for a choice. */}
            <button onClick={copy} className="btn">
              {copied ? 'Copied!' : 'Copy link'}
            </button>
            <button onClick={stop} className="btn btn-ghost">
              Stop sharing
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="muted" style={{ marginTop: 8 }}>
            Get a link anyone can open to watch this funnel&apos;s numbers, live. No visitor
            details are shared.
          </p>
          <button onClick={share} className="btn">
            Share live funnel
          </button>
        </>
      )}
    </section>
  );
}
