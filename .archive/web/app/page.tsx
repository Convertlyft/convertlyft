import type { Metadata } from 'next';
import { getPublicFunnelPayload, type PublicFunnelPayload } from '../lib/public-funnel';
import { TRACKER_SRC } from '../lib/snippet';
import { stageColor } from './app/funnel-style';
import LandingFaq from './landing-faq';
import WaitlistForm from './waitlist-form';
import './home-draft.css';

/**
 * The landing one-pager (CVL-72 / S9). Structure, copy and tokens follow the
 * binding design draft's Home view (docs/design/page-draft/index.html
 * #v-home) and docs/BRAND.md: promise "Your conversion team, on autopilot",
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Claims boundary (PRD A8): the page describes what this epic ships — one
 * page of funnel/behavior/errors/speed/attribution, plus the daily Insight
 * digest, the first team member. The Phase-3 recommender and executor agents
 * appear only as upcoming, never as something acting today. The digest card
 * is a labelled SAMPLE with no numbers in it; the only numbers on this page
 * are the live dogfood funnel's, read from our own public share token — and
 * when that isn't configured, the funnel AND every dogfood claim disappear
 * (BRAND.md: never invent numbers).
 */

// Dogfood: convertlyft.example is tenant #1. The landing loads our own tracker
// with our own workspace's public key so real pageviews flow to the live
// stream. Until the key is provided the tag is omitted.
const DOGFOOD_PUBLIC_KEY = process.env.CONVERTLYFT_DOGFOOD_PUBLIC_KEY;
// The public share URL of OUR OWN funnel, created via the dashboard's "Share
// your live funnel" action. Also drives the live showcase section below.
const DOGFOOD_PUBLIC_URL = process.env.CONVERTLYFT_DOGFOOD_PUBLIC_URL;

/**
 * The one gate behind EVERY dogfood claim on this page: the hero fine print,
 * the FAQ answer and the live showcase all assert the same fact — that we run
 * [removed when published: a note that named a real site or a private business detail]
 *
 * Both halves are required. The key proves something is actually tracking us;
 * the share URL proves the numbers are ours and visible. A share token on its
 * own could point at any workspace, including the demo one the PRD says is
 * not a real tracked store until post-epic T9 (A8).
 */
const DOGFOOD_LIVE = Boolean(DOGFOOD_PUBLIC_KEY && DOGFOOD_PUBLIC_URL);

// ISR: the showcase re-reads the funnel at most once a minute, so the landing
// stays cacheable but the numbers stay honest.
export const revalidate = 60;

export const metadata: Metadata = {
  title: 'Convertlyft — Your conversion team, on autopilot',
  description:
    'Convertlyft watches your site like a senior operator — funnel, behavior, errors, speed and where your sales come from — and tells you every morning what to fix, in plain English.',
};

function pct(conversion: number | null): string | null {
  if (conversion === null) return null;
  return `${Math.round(conversion * 100)}%`;
}

/** Live dogfood funnel; null when unconfigured or anything fails. */
async function loadShowcase(): Promise<PublicFunnelPayload | null> {
  if (!DOGFOOD_LIVE || !DOGFOOD_PUBLIC_URL) return null;
  const token = DOGFOOD_PUBLIC_URL.split('/').filter(Boolean).pop();
  if (!token) return null;
  try {
    return await getPublicFunnelPayload(token);
  } catch {
    return null; // never let the showcase break the landing
  }
}

function BrandMark() {
  return (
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
  );
}

function Tick() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 13l4 4L19 7" />
    </svg>
  );
}

/**
 * The draft's four finding shapes — each one a sentence the SHIPPED detectors
 * can actually produce (PRD A8).
 *
 * The "Sample" badge labels the numbers, not the capability, so the wording
 * stays inside what the engine computes: the lift detector compares a
 * stage→stage rate to its trailing-7-day mean and cannot attribute a lift to
 * a particular day's deploy (that is the change-marker/verdict surface, ticket
 * T2, out of epic); the new-issue detector reports an issue_group first seen
 * in the last 24h and never computes an exit correlation.
 */
const SAMPLE_FINDINGS: ReadonlyArray<{ tone: string; text: string; path: string; soon?: string }> = [
  {
    tone: 'leak',
    text: 'Checkout is converting well below its usual rate — fewer of the people who reached it yesterday went on to buy.',
    path: '/checkout',
  },
  {
    tone: 'broken',
    text: 'A new error appeared yesterday — TypeError: cannot read properties of null — on this page.',
    path: '/collections/summer',
    soon: 'Draft a fix · soon',
  },
  {
    tone: 'quiet',
    text: 'This page gets steady traffic, but nobody clicks, scrolls or fills anything on it. It could be sending people to bestsellers.',
    path: '/pages/our-story',
  },
  {
    tone: 'lift',
    text: 'Your homepage → product step is converting better than its last seven days.',
    path: '/',
  },
];

export default async function LandingPage() {
  const showcase = await loadShowcase();
  const max = showcase ? Math.max(1, ...showcase.stages.map((s) => s.visitors)) : 1;

  return (
    <div className="cvl-home">
      <div className="shell">
        <header className="home-head">
          <a className="brand" href="/">
            <BrandMark />
            <span className="word">convertlyft</span>
          </a>
          <nav>
            {showcase ? (
              <a className="ghost-hide" href="#live-funnel">
                See it live
              </a>
            ) : null}
            <a className="signin" href="/signin">
              Sign in
            </a>
          </nav>
        </header>

        <div className="hero">
          <div>
            <h1>Your conversion team, on&nbsp;autopilot.</h1>
            <p className="sub">
              Convertlyft watches your site the way a senior operator would — every visit, click,
              error and slow page — and each morning tells you{' '}
              <strong>what to fix, in plain English</strong>. One small script tag. No analyst
              required.
            </p>
            <WaitlistForm
              id="hero"
              fine={
                DOGFOOD_LIVE
                  ? "Invite-only for now — we'll write when a seat opens · Free during beta · No credit card · We run our own sites on it"
                  : "Invite-only for now — we'll write when a seat opens · Free during beta · No credit card"
              }
            />
          </div>

          <figure className="digest" aria-label="Sample of the daily digest">
            <div className="digest-head">
              {/* h2, not h3: this card sits between the h1 and the first
                  section h2, so an h3 here skips a heading level. The stamp is
                  the appointment the cron actually keeps (06:00 UTC) — never a
                  local time we don't deliver. */}
              <h2>Your morning digest</h2>
              <time>Today, 06:00 UTC</time>
              <span className="sample">Sample</span>
            </div>
            {SAMPLE_FINDINGS.map((finding) => (
              <div className="finding" key={finding.text}>
                <span className={`dot ${finding.tone}`} aria-hidden="true" />
                <div>
                  <p>{finding.text}</p>
                  <div className="meta">
                    <span className="path">{finding.path}</span>
                    {finding.soon ? <span className="soon">{finding.soon}</span> : null}
                  </div>
                </div>
              </div>
            ))}
          </figure>
        </div>

        <div className="sect">
          <h2>Charts tell you what happened. A team tells you what to do.</h2>
          <p className="lead">
            Analytics tools hand you dashboards and wish you luck. Convertlyft reads them for you —
            the funnel, the rage clicks, the crashes, the slow pages, the channels your buyers come
            from — and turns it into a short daily briefing a busy owner can act on before coffee
            gets cold.
          </p>
          <div className="ledger">
            <div className="ledger-scroll">
              <table>
                <thead>
                  <tr>
                    <th scope="col" />
                    <th scope="col">The usual stack</th>
                    <th scope="col">Convertlyft</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Seeing a problem</td>
                    <td>Four tabs: analytics, heatmaps, error tracker, ad manager</td>
                    <td>One page — funnel, behavior, errors, speed and attribution together</td>
                  </tr>
                  <tr>
                    <td>Understanding it</td>
                    <td>You interpret the charts yourself, or pay someone who can</td>
                    <td>A morning digest says what changed, on which page, and what to check</td>
                  </tr>
                  <tr>
                    <td>Fixing it</td>
                    <td>Write a ticket, wait, hope</td>
                    <td>
                      The digest names the page and the step to fix. Agents that draft the fix as a
                      pull request you approve are next.<span className="up">upcoming</span>
                    </td>
                  </tr>
                  <tr>
                    <td>Proving the fix</td>
                    <td>Nobody measures; wins go unnoticed</td>
                    <td>The same tracker that found the problem measures what your change did</td>
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="sect">
          <h2>Live in an afternoon.</h2>
          <div className="steps">
            <div className="step">
              <div className="n num">1</div>
              <h3>Paste one small tag</h3>
              <p>
                On every page, inside <span className="num">&lt;head&gt;</span>. Works on any site —
                including one an AI built for you. Copy the instruction block straight into your
                site builder.
              </p>
              <div className="snippet">
                &lt;script src=&quot;<span className="g">{TRACKER_SRC}</span>&quot;
                data-workspace-key=&quot;<span className="g">your key</span>&quot;
                defer&gt;&lt;/script&gt;
              </div>
            </div>
            <div className="step">
              <div className="n num">2</div>
              <h3>Pick your site type</h3>
              <p>
                Ecommerce or Lead-gen. That one choice maps your whole funnel — from first visit to
                paid order, or to the deal you close off-site — before you&apos;ve configured
                anything.
              </p>
            </div>
            <div className="step">
              <div className="n num">3</div>
              <h3>Watch the first visit land</h3>
              <p>
                The live check confirms your install the moment the first person arrives. Then the
                full picture opens: funnel, behavior, errors, speed, and where every sale came from.
              </p>
            </div>
          </div>
          <p className="after">
            And the next morning — <strong>your first digest.</strong>
          </p>
        </div>

        {showcase ? (
          <div className="sect" id="live-funnel">
            <h2>Have a look at ours first.</h2>
            <p className="lead">
              This is Convertlyft tracking its own site. Real visitors, real stages, no mock-up —
              the same public link any workspace can share.
            </p>
            <div className="panel">
              <div className="panel-h">
                <h3>{showcase.funnel_name}</h3>
                <span className="sub">All time</span>
                <a className="more" href={DOGFOOD_PUBLIC_URL}>
                  Watch it live →
                </a>
              </div>
              <div className="panel-b">
                {showcase.stages.map((stage, index) => {
                  const width = Math.max(2, Math.round((stage.visitors / max) * 100));
                  const conversion = pct(stage.conversion_from_previous);
                  return (
                    <div key={stage.stage_key}>
                      <div className="frow">
                        <span className="fl">{stage.stage_name}</span>
                        <span
                          className="bar"
                          style={{ width: `${width}%`, background: stageColor(index) }}
                        />
                        <span className="fv num">
                          {stage.visitors} {stage.visitors === 1 ? 'person' : 'people'}
                        </span>
                      </div>
                      {stage.position > 1 && conversion !== null ? (
                        <div className="fconv">
                          <span>{conversion} moved on</span>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
              <p className="note">
                Aggregate visitor counts only — no personal data leaves a shared funnel.
              </p>
            </div>
          </div>
        ) : null}

        <div className="sect">
          <h2>For the person who built it with AI — and the team who didn&apos;t.</h2>
          <div className="pair">
            <div>
              <h3>You shipped a site without writing code.</h3>
              <p>
                You shouldn&apos;t need to learn analytics to run it. Convertlyft never shows you a
                chart without saying what it means, every empty screen tells you the next step, and
                the hardest thing you&apos;ll ever paste is one script tag.
              </p>
            </div>
            <div>
              <h3>Your team already has tools. Too many.</h3>
              <p>
                One tracker replaces the heatmap tool, the error tracker and the spreadsheet that
                reconciles them. Invite a teammate to a read-only seat today; SSO and billing are
                on the launch runway.
              </p>
              <ul className="wont">
                <li>
                  <Tick />
                  Revenue is never estimated — if the data can&apos;t prove it, we don&apos;t show
                  it.
                </li>
                <li>
                  <Tick />
                  No logo walls, no invented testimonials. We&apos;re new; judge the product.
                </li>
                <li>
                  <Tick />
                  The tag only reads your pages — nothing we run can change your site.
                </li>
              </ul>
            </div>
          </div>
          <div className="roadmap">
            <span>
              <b>Today:</b> full visibility + the daily digest.
            </span>
            <span>
              <b>Next:</b> a CRO recommender, an SEO agent and an ads copilot — every change shipped
              as a pull request you approve, with impact measured.{' '}
              <span className="up">upcoming</span>
            </span>
          </div>
        </div>

        <LandingFaq dogfoodLive={DOGFOOD_LIVE} showcase={showcase !== null} />

        <div className="cta-band">
          <h2>Your first briefing is one invite away.</h2>
          <p className="lead">
            Get on the list — we open seats as we go, and your first briefing lands the morning after
            you install the tag.
          </p>
          <WaitlistForm
            id="cta"
            fine="Free during beta · We'll write when your invite is ready"
          />
        </div>

        <footer className="home-foot">
          <span className="word">convertlyft</span>
          <span>© 2026 Convertlyft</span>
          <nav>
            <a href="/signin">Sign in</a>
          </nav>
        </footer>
      </div>

      {DOGFOOD_PUBLIC_KEY ? (
        <script
          src="/tracker.js"
          data-workspace-key={DOGFOOD_PUBLIC_KEY}
          // CVL-156 S9a/S10a. Both lanes are opt-in at the snippet AND at the
          // workspace, and we dogfood our own capture before asking a customer
          // to carry it. Replay masks by default (text becomes a length, input
          // values never leave); the pointer lane sends coordinates and
          // structure only. Either can be killed server-side by flipping the
          // workspace boolean — no edit to this file required.
          data-cvl-heatmap="true"
          data-cvl-replay="true"
          defer
        />
      ) : null}
    </div>
  );
}
