import './(auth)/auth-draft.css';

/**
 * Root 404. Without this file visitors got Next's default — dark-inverted,
 * unbranded. Stale share links are the likeliest way a stranger lands here,
 * so it wears the brand card on the explicit light palette (.cvl-auth scope
 * over the shared draft tokens) like every other surface.
 */
export default function NotFound() {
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
        <h1>This page doesn&apos;t exist.</h1>
        <p className="hint">If a link brought you here, it&apos;s stale.</p>
        <a className="btn" href="/">
          Go to the homepage
        </a>
      </div>
    </main>
  );
}
