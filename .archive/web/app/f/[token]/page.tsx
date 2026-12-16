import type { Metadata } from 'next';
import { getDb } from '@convertlyft/db';
import { getPublicFunnelPayload } from '../../../lib/public-funnel';
import { stageColor } from '../../app/funnel-style';
import '../share-draft.css';

// The numbers are LIVE: without this, Next 15's Full Route Cache would
// statically freeze the first render, and a revoked token's previously
// visited page would keep rendering instead of the not-active message.
export const dynamic = 'force-dynamic';

/**
 * Per-page metadata: honest title (the funnel's name + Convertlyft), and NO
 * data leakage — the page is token-gated, so previews carry no numbers. The
 * root og:image fallback covers the card. noindex on every branch: share
 * links are credentials, not content for crawlers (iframes stay allowed — no
 * X-Frame-Options is set for this app, see next.config.ts).
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ token: string }>;
}): Promise<Metadata> {
  const { token } = await params;
  const db = await getDb();
  const found = await db.findActivePublicToken(token);
  const funnel = found ? await db.getFunnelWithStages(found.funnelId) : null;
  const title = funnel ? `${funnel.name} — Convertlyft` : 'Shared funnel — Convertlyft';
  const description = 'A funnel shared from Convertlyft.';
  return {
    title,
    description,
    robots: { index: false, follow: false },
    openGraph: { title, description },
  };
}

function pct(conversion: number | null): string | null {
  if (conversion === null) return null;
  return `${Math.round(conversion * 100)}%`;
}

/** The two-tone lockup (c ink, chevron green — docs/BRAND.md), linking home.
 *  Same markup as (auth)/layout.tsx; token scopes keep inline copies. */
function Brand() {
  return (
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
  );
}

/**
 * GET /f/[token] — standalone public funnel page. No auth chrome; the token
 * in the URL is the credential. Inactive tokens get a branded plain-words
 * card. Styles: .cvl-share scope over the shared draft tokens.
 */
export default async function PublicFunnelPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const payload = await getPublicFunnelPayload(token);

  if (!payload) {
    return (
      <main className="cvl-share">
        <div className="deadcard">
          <Brand />
          <p className="deadline">This funnel link isn&apos;t active anymore.</p>
          <p className="muted">If someone meant you to see it, ask them for a fresh link.</p>
        </div>
      </main>
    );
  }

  const max = Math.max(1, ...payload.stages.map((s) => s.visitors));

  return (
    <main className="cvl-share">
      <div className="sharecol">
        <Brand />
        <h1>{payload.funnel_name}</h1>
        {/* Honest live claim: the route is force-dynamic and the counts are a
            direct query at request time — nothing cached, nothing invented.
            (The old sentence told the READER they were one of these numbers;
            this page carries no tracker and usually shows another site.) */}
        <p className="muted intro">
          A live Convertlyft funnel — the numbers are read fresh each time this page loads.
        </p>
        {payload.sufficient_data ? null : (
          <p className="muted caveat">
            Not many people have been through this funnel yet — treat it as an early signal, not a
            verdict.
          </p>
        )}

        <div className="card">
          {payload.stages.map((stage, index) => {
            const width = Math.max(6, Math.round((stage.visitors / max) * 100));
            const conversion = pct(stage.conversion_from_previous);
            return (
              <div key={stage.stage_key} className="funnel-stage">
                <div
                  className={`funnel-bar${stage.leakiest ? ' funnel-bar-leak' : ''}`}
                  style={{ width: `${width}%`, background: stageColor(index) }}
                >
                  <span className="funnel-bar-row">
                    <strong>{stage.stage_name}</strong>
                    <span>
                      {stage.visitors} {stage.visitors === 1 ? 'person' : 'people'}
                    </span>
                  </span>
                </div>
                {stage.position > 1 ? (
                  <span className="conversion-chip">
                    {conversion !== null ? `${conversion} moved on` : 'No one at the previous step yet.'}
                  </span>
                ) : null}
              </div>
            );
          })}
        </div>

        <p className="muted foot">
          Want this for your website? <a href="/">See how it works →</a>
        </p>
      </div>
    </main>
  );
}
