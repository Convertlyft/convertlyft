'use client';

import { useState } from 'react';

/**
 * The install snippet card. variant 'hero' = onboarding step 1 (with the
 * practice-page fallback link); 'details' = collapsed into a <details> once
 * the funnel takes over.
 */
export default function InstallCard({
  installTag,
  publicKey,
  variant,
}: {
  installTag: string;
  publicKey: string;
  variant: 'hero' | 'details';
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(installTag);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard unavailable (permissions) — the <pre> stays selectable.
    }
  }

  const body = (
    <>
      {variant === 'hero' ? (
        <p className="muted" style={{ marginTop: 8 }}>
          Paste this code into your website, inside the <code>&lt;head&gt;</code> element, so it
          loads on every page.
        </p>
      ) : null}
      <pre className="codeblock">{installTag}</pre>
      <button onClick={copy} className="btn">
        {copied ? 'Copied!' : 'Copy code'}
      </button>
      {variant === 'hero' ? (
        <p className="muted" style={{ marginTop: 16, marginBottom: 0 }}>
          No website yet?{' '}
          <a
            href={`/try/${publicKey}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{ color: 'var(--accent)' }}
          >
            Play with your practice page instead →
          </a>{' '}
          (opens in a new tab — this page stays open)
        </p>
      ) : null}
    </>
  );

  if (variant === 'details') {
    return (
      <section className="card">
        <details>
          <summary>Your install code</summary>
          {body}
        </details>
      </section>
    );
  }

  return (
    <section className="card">
      <h2 className="section-title">1. Paste this code into your website</h2>
      {body}
    </section>
  );
}
