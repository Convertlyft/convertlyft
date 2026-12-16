'use client';

import './(auth)/auth-draft.css';

/**
 * Root error boundary (Next contract: a client component receiving error +
 * reset). Without this file crashes rendered Next's default — dark-inverted,
 * unbranded, developer-toned. Same brand card on the explicit light palette
 * as not-found.tsx. The error itself is never rendered: internals don't
 * belong on a reader's screen, and Next logs it regardless.
 */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  void error;
  return (
    <main className="cvl-auth authpage">
      <a className="brand" href="/">
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path
            d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18"
            fill="none"
            stroke="currentColor"
            strokeWidth="4"
            strokeLinecap="round"
          />
          <path
            d="M19.34 3.29 L21.64 3.29 L21.64 5.59"
            fill="none"
            stroke="var(--green)"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <span className="word">convertlyft</span>
      </a>
      <div className="authcard" style={{ textAlign: 'center' }}>
        <h1>Something went wrong on our side.</h1>
        <p className="hint">Try again in a moment.</p>
        <button className="btn" onClick={() => reset()}>
          Try again
        </button>
      </div>
    </main>
  );
}
