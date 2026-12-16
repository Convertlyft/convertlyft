import TryButtons from './try-buttons';
import '../../(auth)/auth-draft.css';

/**
 * GET /try/[key] — public practice page with the tracker installed for the
 * workspace whose PUBLIC key is in the path. The key is write-only by design
 * (same abuse boundary as the snippet itself), so no auth: this page can
 * only WRITE events. Everything it sends is marked internal server-side by
 * the ingest route (Referer check — see tests/81), so practice clicks show
 * on the live dashboard but never count in reports.
 *
 * Styles: reuses the .cvl-auth scope (draft tokens + authpage centering) —
 * the page is the same one-card centered column as the auth views.
 */
export default async function TryPage({ params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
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
        <h1>Your practice page</h1>
        <p className="hint">
          Click things here and watch them show up on your dashboard. Nothing here touches a real
          website, and practice clicks are marked as internal — they never count in your reports.
        </p>
        <TryButtons />
        <a href="/app" className="btn">
          Go to your dashboard →
        </a>
      </div>
      <script src="/tracker.js" data-workspace-key={key} data-endpoint="/api/ingest" defer />
    </main>
  );
}
