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
  PROMISE,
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
import './briefing.css';

/**
 * ══════════════════════════════════════════════════════════════════════════
 * CANDIDATE A · "THE BRIEFING"
 *
 * One of three competing brand directions for the 2026-08-14 overhaul. The
 * owner picks one; the winner is promoted to `/` and the other two are deleted
 * along with this whole /preview tree.
 *
 * THE IDEA. The product's deliverable is a written morning briefing, so the
 * brand is a publication: masthead, dateline, standfirst, rules, plates,
 * captions, a colophon. Every incumbent in the category is a dark dashboard
 * marketing site, which makes warm printed stock the only move that leaves the
 * whole neighbourhood at once. It also earns the positioning for free — a page
 * that sets its figures in tabular mono and puts a source line under each one
 * looks like somebody who counts carefully, which is the actual product claim.
 *
 * WHAT IS DELIBERATELY NOT INHERITED from the shipped landing:
 * [removed when published: a note that named a real site or a private business detail]
 *    name is in play);
 *  · the c-lift glyph — at its shipped 27px the detached 3px chevron renders
 *    as an apostrophe, so the header reads "C' convertlyft". A masthead needs
 *    no glyph at all, and the square stamp below carries the 45° rise as a
 *    knockout so nothing can float away from anything;
 *  · the identical h2-then-lead rhythm repeated for 3,645px;
 *  · the two identical waitlist forms.
 *
 * COPY. Every sentence comes from ../content.ts, which all three candidates
 * import unchanged — otherwise this comparison would measure which page got
 * written best rather than which direction is right. The claims corrections
 * live there too: "live in an afternoon", "from first visit to paid order" and
 * "where every sale came from" are all gone, because docs/DOGFOOD.md is an
 * internal document written to test exactly those sentences and its verdict
 * was the opposite.
 * ══════════════════════════════════════════════════════════════════════════
 */

export const metadata: Metadata = {
  title: 'Candidate A · The Briefing — Convertlyft',
  description: SUBHEAD,
  robots: { index: false, follow: false },
};

// Matches the shipped landing: the live funnel is re-read at most once a
// minute, so the page stays cacheable and the numbers stay honest. Still the
// correct primitive in Next 16.3 — `revalidate` is only removed when Cache
// Components is enabled, and next.config.ts does not enable it.
export const revalidate = 60;

const TODAY = new Date().toLocaleDateString('en-GB', {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

const ROMAN = ['', 'I', 'II', 'III', 'IV', 'V', 'VI'];

const FORM_CLASSES = {
  form: 'subscribe',
  label: 'label',
  row: 'field-row',
  button: 'set',
  fine: 'subscribe-fine',
  ok: 'form-msg',
  err: 'form-msg bad',
};

/**
 * The stamp. A filled square with the 45° rise knocked out of it — the same
 * up-and-right idea BRAND.md always intended ("chart-callout caret on the 45°
 * up-right diagonal"), drawn as a single knockout so there is no detached
 * element to be misread. Legible at 16px, which the incumbent mark is not.
 */
function Stamp() {
  return (
    <svg className="stamp" viewBox="0 0 24 24" aria-hidden="true">
      <rect width="24" height="24" fill="currentColor" />
      <path
        d="M7 17 L16.4 7.6"
        stroke="var(--paper)"
        strokeWidth="2.6"
        strokeLinecap="square"
        fill="none"
      />
      <path
        d="M10.9 7.6 L16.9 7.6 L16.9 13.6"
        stroke="var(--paper)"
        strokeWidth="2.6"
        strokeLinecap="square"
        strokeLinejoin="miter"
        fill="none"
      />
    </svg>
  );
}

export default async function CandidateA() {
  // Fonts are the identity here, so the two above-the-fold faces are hinted.
  // crossOrigin is required even same-origin — font fetches are CORS requests.
  // ReactDOM.preload rather than a rendered <link>: React emits the hint into
  // <head> exactly once, where a rendered tag is both hoisted AND float-emitted
  // and ships every preload twice.
  preload('/fonts/InstrumentSerif-latin.woff2', {
    as: 'font',
    type: 'font/woff2',
    crossOrigin: 'anonymous',
  });
  preload('/fonts/Newsreader-latin.woff2', {
    as: 'font',
    type: 'font/woff2',
    crossOrigin: 'anonymous',
  });

  const showcase = await loadShowcase();
  const max = showcase ? Math.max(1, ...showcase.stages.map((s) => s.visitors)) : 1;
  const watch = SURFACES.filter((s) => s.group === 'Watch');
  const act = SURFACES.filter((s) => s.group !== 'Watch');

  return (
    <div className="cvl-brief">
      {/* ─────────────────────────── masthead ─────────────────────────── */}
      <header className="masthead">
        <div className="sheet masthead-top">
          <div className="masthead-side left">
            <span className="label">
              {TODAY} · 06:00 UTC
            </span>
          </div>
          <a className="wordmark" href="/preview/a">
            <Stamp />
            convertlyft
          </a>
          <div className="masthead-side right">
            <a className="masthead-link" href="#receipts">
              Receipts
            </a>
            <a className="masthead-link" href="#demo">
              Live demo
            </a>
            <a className="masthead-link keep" href="/signin">
              Sign in
            </a>
          </div>
        </div>
      </header>

      {/* ───────────────────────────── hero ───────────────────────────── */}
      <div className="sheet hero">
        <h1>
          Every morning, the one page that says <em>what to fix</em>.
        </h1>

        <div className="hero-under">
          <div>
            <p className="standfirst">
              {SUBHEAD_LEAD} <strong>{SUBHEAD_EMPH}</strong>
            </p>
            <p className="standfirst" style={{ marginTop: 18, fontSize: 17 }}>
              {PROMISE} No analyst, no fourth browser tab, and no number on this
              page that we cannot show you the code for.
            </p>
          </div>

          <SubscribeForm
            id="a-hero"
            label="Work email"
            cta="Request a seat"
            fine={CTA.fine}
            classes={FORM_CLASSES}
          />
        </div>

        {/* The product, in the hero. The specimen is a real artefact shape —
            the six detector kinds the 06:00 cron actually computes, verbatim
            from lib/digest-copy.ts. Numberless by law: apps/web/app/page.tsx
            :19-20 — "the digest card is a labelled SAMPLE with no numbers". */}
        <figure className="specimen" aria-label="Specimen of the morning briefing">
          <div className="specimen-head">
            <span className="spec-title">The morning briefing</span>
            <span className="label">06:00 UTC · in the app and your inbox</span>
            <span className="spacer" />
            <span className="badge">Specimen</span>
          </div>
          {DETECTORS.map((d) => (
            <div className="finding" key={d.kind}>
              <span className={`swatch ${d.tone}`} aria-hidden="true" />
              <div>
                <div className="finding-kind">{d.label}</div>
                <p>{d.sample}</p>
                <div className="finding-path">{d.path}</div>
              </div>
            </div>
          ))}
          <p className="specimen-foot">{QUIET_DIGEST}</p>
        </figure>
      </div>

      {/* ─────────────────────── by the numbers ─────────────────────── */}
      <section className="band">
        <div className="sheet">
          <div className="kicker">
            <span className="label label-ink">By the numbers</span>
          </div>
          <div className="stats">
            <div className="stat">
              <span className="ev measured">Measured</span>
              <span className="stat-n">
                11.2<small>KB</small>
              </span>
              <span className="stat-k">
                The whole tag, gzipped — {WEIGHT.ours.bytes.toLocaleString('en-GB')} bytes.
              </span>
              <span className="stat-src">{WEIGHT.source}</span>
            </div>
            <div className="stat">
              <span className="ev measured">Measured</span>
              <span className="stat-n">
                12<small>KB</small>
              </span>
              <span className="stat-k">{WEIGHT.ceiling.note}.</span>
              <span className="stat-src">
                tracker.test.ts:1906 — byteLength &lt; 12×1024, so a build that
                crosses it does not ship
              </span>
            </div>
            {WEIGHT.others.map((o) => (
              <div className="stat" key={o.name}>
                <span className="ev indexed">Indexed</span>
                <span className="stat-n">{o.label}</span>
                <span className="stat-k">{o.name}, for comparison.</span>
                <span className="stat-src">
                  docs/TRACKING.md:205 — approximate, from the 2026-08-09 gauntlet. We
                  keep the tilde and quote no ratio.
                </span>
              </div>
            ))}
            <div className="stat">
              <span className="ev measured">Measured</span>
              <span className="stat-n">0</span>
              <span className="stat-k">
                Form values collected, ever. Not masked — never sent.
              </span>
              <span className="stat-src">docs/TRACKING.md:86-88</span>
            </div>
            <div className="stat">
              <span className="ev measured">Measured</span>
              <span className="stat-n">10</span>
              <span className="stat-k">Surfaces you can open today, listed below.</span>
              <span className="stat-src">apps/web/app/app/components/app-shell.tsx</span>
            </div>
          </div>
        </div>
      </section>

      {/* ─────────────────────────── ledger ─────────────────────────── */}
      <section className="band">
        <div className="sheet">
          <div className="kicker">
            <span className="label label-ink">The gap</span>
          </div>
          <h2>Charts tell you what happened. A team tells you what to do.</h2>
          <p className="lead">
            Ten tools in this category will show you your data beautifully. Not one of
            them will read it back to you, and none of them will show you the code
            behind the number.
          </p>

          <div className="ledger">
            <div className="lrow lrow-head">
              <span className="label">Stage</span>
              <span className="label">The usual stack</span>
              <span className="label label-stamp">Convertlyft</span>
            </div>
            {LEDGER.map((row) => (
              <div className="lrow" key={row.stage}>
                <span className="lstage">{row.stage}</span>
                <span className="lusual">{row.usual}</span>
                <span className="lours">
                  {row.ours}
                  {row.upcoming ? <span className="soon">Upcoming</span> : null}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ────────────────────────── receipts ────────────────────────── */}
      <section className="band band-heavy" id="receipts">
        <div className="sheet">
          <div className="kicker">
            <span className="label label-stamp">Receipts</span>
          </div>
          <h2>Every guarantee, and the file that enforces it.</h2>
          <p className="lead">
            We are asking you to put our code on your website, so “trust us” is not
            good enough. Each line below is made true somewhere specific, and the
            somewhere is printed next to it. Check us instead of believing us.
          </p>
          <ol className="receipts">
            {RECEIPTS.map((r, i) => (
              <li className="receipt" key={r.enforcedIn}>
                <span className="rule-n">{String(i + 1).padStart(2, '0')}</span>
                <div>
                  <p>{r.claim}</p>
                  <span className="enforced">{r.enforcedIn}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* ────────────────────────── surfaces ────────────────────────── */}
      <section className="band">
        <div className="sheet">
          <div className="kicker">
            <span className="label label-ink">The product</span>
          </div>
          <h2>Ten surfaces. Every caveat printed next to the thing it qualifies.</h2>
          <p className="lead">
            This is the whole application as it stands today — and where a surface has
            a real limitation, it is here rather than buried. The product already says
            these things on screen; a marketing page that hides them would be the only
            dishonest part of the system.
          </p>

          <div className="group-rule">
            <span className="label label-ink">Watch</span>
            <span className="label">Six places to look</span>
          </div>
          <div className="surfaces">
            {watch.map((s) => (
              <article className="surface" key={s.route}>
                <h3>
                  {s.name} <code>{s.route}</code>
                </h3>
                <p>{s.blurb}</p>
                {s.note ? (
                  <div className="caveat">
                    <b>What it does not do</b>
                    {s.note}
                  </div>
                ) : null}
              </article>
            ))}
          </div>

          <div className="group-rule">
            <span className="label label-ink">Act, then connect</span>
            <span className="label">Four places to decide</span>
          </div>
          <div className="surfaces">
            {act.map((s) => (
              <article className="surface" key={s.route}>
                <h3>
                  {s.name} <code>{s.route}</code>
                </h3>
                <p>{s.blurb}</p>
                {s.note ? (
                  <div className="caveat">
                    <b>What it does not do</b>
                    {s.note}
                  </div>
                ) : null}
              </article>
            ))}
          </div>

          {PLATES.length > 0 ? (
            <>
              <div className="group-rule">
                <span className="label label-ink">Plates</span>
                <span className="label">{PLATE_NOTE}</span>
              </div>
              <div className="plates">
                {PLATES.map((p) => (
                  <figure className="plate" key={p.src}>
                    <div className="plate-frame">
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
                      <span className="label label-stamp">Fig. {p.n}</span>
                      <p>
                        <strong>{p.surface}</strong> <span className="mono">{p.route}</span> — {p.caption}
                      </p>
                    </figcaption>
                  </figure>
                ))}
              </div>
            </>
          ) : null}
        </div>
      </section>

      {/* ─────────────────────────── install ─────────────────────────── */}
      <section className="band">
        <div className="sheet">
          <div className="kicker">
            <span className="label label-ink">Getting started</span>
          </div>
          <h2>Four steps, and the two that are actually work.</h2>
          <p className="lead">
            We wrote an internal evidence log testing whether this really is a
            paste-and-done install. It is not, quite — so here is the honest version,
            including the two places a human still has to look.
          </p>

          <div className="steps">
            {INSTALL.map((step) => (
              <div className="step" key={step.n}>
                <span className="step-n">{ROMAN[step.n]}</span>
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
                <div>
                  <p>{step.body}</p>
                  {step.caveat ? (
                    <div className="caveat">
                      <b>Where a human is needed</b>
                      {step.caveat}
                    </div>
                  ) : null}
                </div>
              </div>
            ))}
          </div>

          <div className="snippet">
            {'<script src="'}
            <span className="t">{TRACKER_SRC}</span>
            {'"\n        data-workspace-key="'}
            <span className="a">your key</span>
            {'" defer></script>'}
          </div>
          <p className="snippet-note">{SNIPPET_NOTE}</p>
        </div>
      </section>

      {/* ───────────────────────── live demo ───────────────────────── */}
      <section className="band" id="demo">
        <div className="sheet">
          <div className="kicker">
            <span className="label label-ink">Live demo</span>
          </div>
          {showcase ? (
            <>
              <h2>Have a look at ours first.</h2>
              <p className="lead">
                Convertlyft tracking its own site. Real visitors, real stages, no
                mock-up — read through the same public share link any workspace can
                mint from its settings.
              </p>
              <div className="funnel">
                <div className="funnel-head">
                  <h3>{showcase.funnel_name}</h3>
                  <span className="label">All time · internal traffic excluded</span>
                  <span className="spacer" />
                  <a className="masthead-link" href={DOGFOOD_PUBLIC_URL}>
                    Open it
                  </a>
                </div>
                <div className="funnel-body">
                  {showcase.stages.map((stage) => {
                    const conversion = pct(stage.conversion_from_previous);
                    return (
                      <div key={stage.stage_key}>
                        <div className="frow">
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
                  Aggregate visitor counts only. A shared funnel carries no identities,
                  no properties and no revenue — apps/web/lib/public-funnel.ts
                </p>
              </div>
            </>
          ) : (
            /* The gate is closed. The incumbent page deletes this section
               silently; that is the one place the site is less honest than the
               product, which everywhere else says what it cannot measure. */
            <>
              <h2>We cannot show you this yet.</h2>
              <div className="cannot">
                <p>
                  This is where our own funnel goes — Convertlyft measuring
                  convertlyft.example, read through the same public share link any
                  workspace can mint. It is not switched on yet, so rather than
                  showing you a mock-up of it, here is the empty space where it
                  belongs.
                </p>
                <p>
                  The share link is a shipped feature — it is minted from Settings and
                  returns stage names, visitor counts and conversion only. What is
                  missing is our own tag on our own site, and the day it is on, this
                  section fills itself in. A claim and its numbers arrive together or
                  not at all.
                </p>
              </div>
            </>
          )}
        </div>
      </section>

      {/* ───────────────────────── roadmap ───────────────────────── */}
      <section className="band">
        <div className="sheet">
          <div className="kicker">
            <span className="label label-ink">Today and next</span>
          </div>
          <div className="horizon">
            <div>
              <h3>Today</h3>
              <p className="lead" style={{ marginTop: 0 }}>
                {ROADMAP.today}
              </p>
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
              <p className="horizon-note">{ROADMAP.nextNote}</p>
            </div>
          </div>
        </div>
      </section>

      {/* ─────────────────────────── faq ─────────────────────────── */}
      <section className="band">
        <div className="sheet">
          <div className="kicker">
            <span className="label label-ink">Fair questions</span>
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
      <section className="cta">
        <div className="sheet cta-in">
          <div>
            <h2>{CTA.heading}</h2>
            <p className="lead">{CTA.body}</p>
            <a className="cta-demo" href="#demo">
              {CTA.demo}
            </a>
          </div>
          <SubscribeForm
            id="a-cta"
            label="Work email"
            cta="Request a seat"
            fine={CTA.fine}
            classes={FORM_CLASSES}
          />
        </div>
      </section>

      <footer className="sheet colophon">
        <span className="wordmark">
          <Stamp />
          convertlyft
        </span>
        <span className="spacer" />
        <span className="label">
          Candidate A · The Briefing · {DOGFOOD_LIVE ? 'dogfood live' : 'dogfood gate closed'}
        </span>
        <span className="label">© 2026 Convertlyft</span>
      </footer>
    </div>
  );
}
