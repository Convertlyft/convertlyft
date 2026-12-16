import type { Metadata } from 'next';
import { preload } from 'react-dom';
import { TRACKER_SRC } from '../../../lib/snippet';
import SubscribeForm from '../subscribe-form';
import {
  CTA,
  DETECTORS,
  FAQ,
  INSTALL,
  LEDGER,
  QUIET_DIGEST,
  RECEIPTS,
  ROADMAP,
  SNIPPET_NOTE,
  SUBHEAD,
  SUBHEAD_EMPH,
  SUBHEAD_LEAD,
  SURFACES,
  WEIGHT,
} from '../content';
import { PLATES, PLATE_NOTE } from '../plates';
import { DOGFOOD_LIVE, DOGFOOD_PUBLIC_URL, loadShowcase, pct } from '../showcase';
import './operator.css';

/**
 * ══════════════════════════════════════════════════════════════════════════
 * CANDIDATE C · "THE OPERATOR"
 *
 * One of three competing brand directions for the 2026-08-14 overhaul.
 *
 * THE IDEA. The promise is a teammate, not a tool, and trust is the #1 hurdle
 * (docs/BRAND.md) because we ask for access to somebody's site. The register
 * that earns access is restraint: space, confidence, one idea per screen, a
 * single italic display voice used exactly twice. This is the private-practice
 * look — a firm you would hand your books to — rather than a dashboard vendor.
 *
 * KEPT DISTINCT FROM CANDIDATE A on purpose. Both are light, so density is the
 * axis of difference and it is pushed hard from both ends. A is dense,
 * rule-driven, high-contrast serif, information everywhere; C is spare, soft
 * cards on warm bone, very large vertical rhythm, almost no rules. A looks like
 * the briefing. C looks like the firm that writes it. C also renders the
 * briefing specimen LIGHT — a document on a desk — where both other candidates
 * render it dark.
 *
 * COPY comes from ../content.ts unchanged, shared with A and B, so the owner is
 * comparing directions rather than comparing writing.
 * ══════════════════════════════════════════════════════════════════════════
 */

export const metadata: Metadata = {
  title: 'Candidate C · The Operator — Convertlyft',
  description: SUBHEAD,
  robots: { index: false, follow: false },
};

export const revalidate = 60;

const FORM_CLASSES = {
  form: 'capture',
  label: 'cap-label',
  row: 'caprow',
  button: 'go',
  fine: 'fine',
  ok: 'msg',
  err: 'msg bad',
};

/**
 * The mark: a bold geometric open ring — a lowercase c, cut with flat
 * terminals, aperture to the right. One shape, no appendage.
 *
 * The incumbent glyph tries to carry the "lift" idea inside 24px by floating a
 * 3px chevron beyond the c's upper terminal, and at its shipped 27px that
 * chevron reads as an apostrophe: the live header says "C' convertlyft". This
 * candidate's answer is to stop asking the mark to do the wordmark's job. The
 * rise lives in the name and in the page; the mark just has to be unmistakably
 * ours at 16px, which a single heavy arc is.
 */
function Cee() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path
        d="M18.9 5.9 A8.6 8.6 0 1 0 18.9 18.1"
        fill="none"
        stroke="var(--forest)"
        strokeWidth="5"
        strokeLinecap="butt"
      />
    </svg>
  );
}

/** Solid, not washed: the accent has to hold at 19px against warm bone. */
function Check() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="10.5" fill="currentColor" />
      <path
        d="M7.4 12.5l3.2 3.2 6.1-7"
        fill="none"
        stroke="#ffffff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export default async function CandidateC() {
  preload('/fonts/SchibstedGrotesk-latin.woff2', {
    as: 'font',
    type: 'font/woff2',
    crossOrigin: 'anonymous',
  });
  preload('/fonts/FrauncesItalic-latin.woff2', {
    as: 'font',
    type: 'font/woff2',
    crossOrigin: 'anonymous',
  });

  const showcase = await loadShowcase();
  const max = showcase ? Math.max(1, ...showcase.stages.map((s) => s.visitors)) : 1;
  const watch = SURFACES.filter((s) => s.group === 'Watch');
  const act = SURFACES.filter((s) => s.group !== 'Watch');

  return (
    <div className="cvl-op">
      <header className="bar">
        <div className="hold bar-in">
          <a className="lockup" href="/preview/c">
            <Cee />
            <span className="word">convertlyft</span>
          </a>
          <span className="spacer" />
          <a className="navlink" href="#receipts">
            How we prove it
          </a>
          <a className="navlink" href="#product">
            The product
          </a>
          <a className="navlink" href="#demo">
            Live demo
          </a>
          <a className="btn-sm" href="/signin">
            Sign in
          </a>
        </div>
      </header>

      {/* ───────────────────────────── hero ───────────────────────────── */}
      <div className="hold hero">
        <h1>
          Your conversion team, <em>on autopilot</em>.
        </h1>
        <p className="sub">
          {SUBHEAD_LEAD} <strong>{SUBHEAD_EMPH}</strong>
        </p>

        <div className="hero-act">
          <SubscribeForm
            id="c-hero"
            label="Work email"
            cta="Request a seat"
            fine={CTA.fine}
            classes={FORM_CLASSES}
          />
          <ul className="assur">
            <li>
              <Check />
              One read-only tag. Nothing we run can change your site.
            </li>
            <li>
              <Check />
              We never see what your visitors type.
            </li>
            <li>
              <Check />
              No logo walls, no invented testimonials.
            </li>
          </ul>
        </div>

        {/* The briefing as a document, not a terminal. Numberless by law — the
            rule at apps/web/app/page.tsx:19-20 carries to every candidate. */}
        <figure className="doc" aria-label="Specimen of the morning briefing">
          <div className="doc-head">
            <h2>Your morning briefing</h2>
            <span className="when">Every day, 06:00 UTC</span>
            <span className="spacer" />
            <span className="chip">Specimen</span>
          </div>
          {DETECTORS.map((d) => (
            <div className="item" key={d.kind}>
              <span className={`badge ${d.tone}`}>{d.label}</span>
              <div>
                <p>{d.sample}</p>
                <span className="where">{d.path}</span>
              </div>
            </div>
          ))}
          <p className="doc-foot">{QUIET_DIGEST}</p>
        </figure>
      </div>

      {/* ─────────────────────── the pull quote ─────────────────────── */}
      <div className="pull">
        <div className="hold">
          <blockquote>
            Ten tools will show you your data. <b>Not one of them will read it back
            to you</b> — or show you the code behind the number.
          </blockquote>
          <p className="attr">
            Which is the entire reason this exists.
          </p>
        </div>
      </div>

      {/* ─────────────────────────── ledger ─────────────────────────── */}
      <section className="slab">
        <div className="hold">
          <div className="slab-head">
            <span className="eyebrow">The difference</span>
            <h2>Charts tell you what happened. A team tells you what to do.</h2>
            <p className="lead">
              Dashboards are a solved problem. What nobody shipped is the sentence at
              the end, and the evidence that the sentence was not invented.
            </p>
          </div>

          <div className="cmp">
            <div className="crow head">
              <span className="eyebrow mute">Stage</span>
              <span className="eyebrow mute">The usual stack</span>
              <span className="eyebrow">Convertlyft</span>
            </div>
            {LEDGER.map((row) => (
              <div className="crow" key={row.stage}>
                <span className="cstage">{row.stage}</span>
                <span className="cusual">{row.usual}</span>
                <span className="cours">
                  {row.ours}
                  {row.upcoming ? <span className="soon">Upcoming</span> : null}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ────────────────────────── receipts ────────────────────────── */}
      <section className="slab" id="receipts">
        <div className="hold">
          <div className="slab-head">
            <span className="eyebrow">How we prove it</span>
            <h2>Every guarantee, and the file that enforces it.</h2>
            <p className="lead">
              We are asking you to put our code on your website, so “trust us” is not
              good enough. Each line below is made true somewhere specific, and the
              somewhere is printed underneath. Check us instead of believing us.
            </p>
          </div>
          <ul className="receipts">
            {RECEIPTS.map((r) => (
              <li key={r.enforcedIn}>
                <Check />
                <div>
                  <p>{r.claim}</p>
                  <span className="file">{r.enforcedIn}</span>
                </div>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* ──────────────────────── by the numbers ──────────────────────── */}
      <section className="slab tight">
        <div className="hold">
          <div className="slab-head">
            <span className="eyebrow">Measured</span>
            <h2>Small enough that nobody has to weigh it.</h2>
          </div>
          <div className="stats">
            <div className="stat hero-stat">
              <span className="klass measured">Measured</span>
              <span className="stat-v">
                11.2<u>KB</u>
              </span>
              <p>The whole tag, gzipped — {WEIGHT.ours.bytes.toLocaleString('en-GB')} bytes.</p>
              <span className="file">{WEIGHT.source}</span>
            </div>
            <div className="stat">
              <span className="klass measured">Measured</span>
              <span className="stat-v">
                12<u>KB</u>
              </span>
              <p>{WEIGHT.ceiling.note}.</p>
              <span className="file">
                tracker.test.ts:1906 — byteLength &lt; 12×1024, so a build over the line
                does not ship
              </span>
            </div>
            {WEIGHT.others.map((o) => (
              <div className="stat" key={o.name}>
                <span className="klass indexed">Indexed</span>
                <span className="stat-v">{o.label}</span>
                <p>{o.name}, for comparison.</p>
                <span className="file">
                  docs/TRACKING.md:205 — approximate. We keep the tilde and quote no
                  ratio.
                </span>
              </div>
            ))}
            <div className="stat">
              <span className="klass measured">Measured</span>
              <span className="stat-v">0</span>
              <p>Form values collected, ever. Not masked — never sent.</p>
              <span className="file">docs/TRACKING.md:86-88</span>
            </div>
          </div>
        </div>
      </section>

      {/* ─────────────────────────── product ─────────────────────────── */}
      <section className="slab" id="product">
        <div className="hold">
          <div className="slab-head">
            <span className="eyebrow">The product</span>
            <h2>Ten surfaces, and the limits of each one.</h2>
            <p className="lead">
              This is the whole application as it stands today. Where a surface has a
              real limitation it sits inside the card, because the product already says
              so on screen — a marketing page that hid it would be the only dishonest
              component in the system.
            </p>
          </div>

          <div className="group">
            <span className="eyebrow">Watch</span>
            <span className="eyebrow mute">Six places to look</span>
          </div>
          <div className="surfaces">
            {watch.map((s) => (
              <article className="surface" key={s.route}>
                <div className="surface-top">
                  <h3>{s.name}</h3>
                  <span className="route">{s.route}</span>
                </div>
                <p>{s.blurb}</p>
                {s.note ? (
                  <div className="limit">
                    <b>What it does not do</b>
                    {s.note}
                  </div>
                ) : null}
              </article>
            ))}
          </div>

          <div className="group">
            <span className="eyebrow">Act, then connect</span>
            <span className="eyebrow mute">Four places to decide</span>
          </div>
          <div className="surfaces">
            {act.map((s) => (
              <article className="surface" key={s.route}>
                <div className="surface-top">
                  <h3>{s.name}</h3>
                  <span className="route">{s.route}</span>
                </div>
                <p>{s.blurb}</p>
                {s.note ? (
                  <div className="limit">
                    <b>What it does not do</b>
                    {s.note}
                  </div>
                ) : null}
              </article>
            ))}
          </div>

          {PLATES.length > 0 ? (
            <>
              <div className="group">
                <span className="eyebrow">Screens</span>
              </div>
              <div className="plates">
                {PLATES.map((p) => (
                  <figure className="plate" key={p.src}>
                    <div className="frame">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={p.src}
                        width={p.width}
                        height={p.height}
                        alt={`${p.surface} — ${p.caption}`}
                        loading="lazy"
                        decoding="async"
                      />
                    </div>
                    <figcaption>
                      <strong>{p.surface}</strong> — {p.caption}
                    </figcaption>
                  </figure>
                ))}
              </div>
              <p className="snip-note" style={{ marginTop: 18 }}>
                {PLATE_NOTE}
              </p>
            </>
          ) : null}
        </div>
      </section>

      {/* ─────────────────────────── install ─────────────────────────── */}
      <section className="slab tight">
        <div className="hold">
          <div className="slab-head">
            <span className="eyebrow">Getting started</span>
            <h2>Four steps, and the two that are actually work.</h2>
            <p className="lead">
              We wrote an internal evidence log to test whether this really is a
              paste-and-done install. It is not, quite — so here is the version with
              the friction left in.
            </p>
          </div>
          <div className="steps">
            {INSTALL.map((step) => (
              <div className="step" key={step.n}>
                <span className="step-n">{step.n}</span>
                <div>
                  <h3>
                    {step.title.includes('<head>') ? (
                      <>
                        {step.title.split('<head>')[0]}
                        <code>&lt;head&gt;</code>
                      </>
                    ) : (
                      step.title
                    )}
                  </h3>
                  <p>{step.body}</p>
                  {step.caveat ? (
                    <div className="limit">
                      <b>Where a human is needed</b>
                      {step.caveat}
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
          <div className="snip">
            {'<script src="'}
            <span className="t">{TRACKER_SRC}</span>
            {'"\n        data-workspace-key="'}
            <span className="a">your key</span>
            {'" defer></script>'}
          </div>
          <p className="snip-note">{SNIPPET_NOTE}</p>
        </div>
      </section>

      {/* ───────────────────────── live demo ───────────────────────── */}
      <section className="slab tight" id="demo">
        <div className="hold">
          {showcase ? (
            <>
              <div className="slab-head">
                <span className="eyebrow">Live demo</span>
                <h2>Have a look at ours first.</h2>
                <p className="lead">
                  Convertlyft measuring convertlyft.example. Real visitors, real stages, no
                  mock-up — read through the same public share link any workspace can
                  mint from its settings.
                </p>
              </div>
              <div className="funnel">
                <div className="funnel-head">
                  <h3>{showcase.funnel_name}</h3>
                  <span className="chip">All time · internal excluded</span>
                  <span className="spacer" />
                  <a className="navlink" href={DOGFOOD_PUBLIC_URL}>
                    Open it →
                  </a>
                </div>
                <div className="funnel-body">
                  {showcase.stages.map((stage) => {
                    const conversion = pct(stage.conversion_from_previous);
                    return (
                      <div key={stage.stage_key}>
                        <div className="fr">
                          <span className="fname">{stage.stage_name}</span>
                          <span className="ftrack">
                            <span
                              className="fbar"
                              style={{
                                width: `${Math.max(1.5, Math.round((stage.visitors / max) * 100))}%`,
                              }}
                            />
                          </span>
                          <span className="fval">
                            {stage.visitors.toLocaleString('en-GB')}
                          </span>
                        </div>
                        {stage.position > 1 && conversion !== null ? (
                          <div className="fconv">{conversion} moved on</div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
                <p className="funnel-note">
                  Aggregate visitor counts only — no identities, no properties, no
                  revenue. apps/web/lib/public-funnel.ts
                </p>
              </div>
            </>
          ) : (
            <>
              <div className="slab-head">
                <span className="eyebrow mute">Live demo</span>
                <h2>We cannot show you this yet.</h2>
              </div>
              <div className="nodata">
                <p>
                  This is where our own funnel goes — Convertlyft measuring
                  convertlyft.example, read through the same public share link any workspace
                  can mint. It is not switched on yet, so rather than a mock-up of it,
                  here is the empty space where it belongs.
                </p>
                <p>
                  The share link itself is shipped: minted from Settings, returning
                  stage names, visitor counts and conversion only. What is missing is
                  our own tag on our own site. The day it is on, this section fills
                  itself in — a claim and its numbers arrive together or not at all.
                </p>
              </div>
            </>
          )}
        </div>
      </section>

      {/* ─────────────────────────── horizon ─────────────────────────── */}
      <section className="slab tight">
        <div className="hold">
          <div className="slab-head">
            <span className="eyebrow">Where this goes</span>
            <h2>Shipped, and not yet shipped.</h2>
          </div>
          <div className="hz">
            <div>
              <h3>Today</h3>
              <p style={{ color: 'var(--ink-2)', fontSize: 16.5 }}>{ROADMAP.today}</p>
            </div>
            <div>
              <h3>
                Next <span className="soon">Upcoming</span>
              </h3>
              <ul>
                {ROADMAP.next.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
              <p className="note">{ROADMAP.nextNote}</p>
            </div>
          </div>
        </div>
      </section>

      {/* ─────────────────────────── faq ─────────────────────────── */}
      <section className="slab tight">
        <div className="hold">
          <div className="slab-head">
            <span className="eyebrow">Fair questions</span>
            <h2>The things people actually ask.</h2>
          </div>
          <div className="qa">
            {FAQ.map((item) => (
              <div key={item.q}>
                <h3>{item.q}</h3>
                <p>{item.a}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ─────────────────────────── the ask ─────────────────────────── */}
      <div className="cta">
        <div className="cta-in">
          <div>
            <h2>{CTA.heading}</h2>
            <p className="lead">{CTA.body}</p>
            <a className="cta-demo" href="#demo">
              {CTA.demo}
            </a>
          </div>
          <SubscribeForm
            id="c-cta"
            label="Work email"
            cta="Request a seat"
            fine={CTA.fine}
            classes={FORM_CLASSES}
          />
        </div>
      </div>

      <footer className="hold foot">
        <a className="lockup" href="/preview/c">
          <Cee />
          <span className="word">convertlyft</span>
        </a>
        <span className="spacer" />
        <span>
          Candidate C · The Operator · {DOGFOOD_LIVE ? 'dogfood live' : 'dogfood gate closed'}
        </span>
        <span>© 2026 Convertlyft</span>
      </footer>
    </div>
  );
}
