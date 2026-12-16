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
import './instrument.css';

/**
 * ══════════════════════════════════════════════════════════════════════════
 * CANDIDATE B · "THE INSTRUMENT"
 *
 * One of three competing brand directions for the 2026-08-14 overhaul.
 *
 * THE IDEA. Dark stays — the owner's 2026-08-12 "dark is THE brand look" call
 * was right and just under-executed. What has to go is the specific dark:
 * navy #0d1520 with mint #35b287 is the default developer-tool palette, so the
 * incumbent site reads as the eleventh entrant in a category the pitch deck
 * spends a slide arguing we are not in. This candidate goes colder and denser
 * than the neighbourhood rather than lighter: true near-black, a visible
 * measurement rail down the page, hairlines as structure, tabular figures with
 * tick marks under every bar, and one high-chroma signal accent — lime, which
 * nobody in analytics owns and which reads as instrumentation, not money.
 *
 * THE ONE BIG MOVE. The receipts render as a passing test report. Those
 * guarantees genuinely are enforced by tests and code paths, so presenting
 * them the way a runner presents them is the most honest form available — and
 * it is a form no competitor can copy without owning the tests.
 *
 * COPY comes from ../content.ts unchanged, shared with candidates A and C, so
 * this comparison measures direction rather than which page got written best.
 * ══════════════════════════════════════════════════════════════════════════
 */

export const metadata: Metadata = {
  title: 'Candidate B · The Instrument — Convertlyft',
  description: SUBHEAD,
  robots: { index: false, follow: false },
};

export const revalidate = 60;

const FORM_CLASSES = {
  form: 'capture',
  label: 'm',
  row: 'caprow',
  button: 'go',
  fine: 'fine',
  ok: 'msg',
  err: 'msg bad',
};

/**
 * The mark: a riser. A floor rule, a diagonal climb, a ceiling rule ending in
 * a solid measurement node — the lift between two levels, which is what the
 * name means and what the product measures.
 *
 * It replaces the incumbent c-lift glyph, whose detached 3px chevron renders
 * as an apostrophe at its shipped 27px ("C' convertlyft" in the live header).
 * One continuous polyline cannot come apart, and it survives 16px.
 */
function Riser() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none">
      <path
        d="M2 19.5 H7.5 L15 5.5 H19"
        stroke="var(--signal)"
        strokeWidth="2.6"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <rect x="18.4" y="3.4" width="4.2" height="4.2" fill="var(--signal)" />
    </svg>
  );
}

export default async function CandidateB() {
  preload('/fonts/SpaceGrotesk-latin.woff2', {
    as: 'font',
    type: 'font/woff2',
    crossOrigin: 'anonymous',
  });
  preload('/fonts/JetBrainsMono-latin.woff2', {
    as: 'font',
    type: 'font/woff2',
    crossOrigin: 'anonymous',
  });

  const showcase = await loadShowcase();
  const max = showcase ? Math.max(1, ...showcase.stages.map((s) => s.visitors)) : 1;
  const watch = SURFACES.filter((s) => s.group === 'Watch');
  const act = SURFACES.filter((s) => s.group !== 'Watch');

  return (
    <div className="cvl-inst">
      <header className="chrome">
        <div className="wrap chrome-in">
          <a className="brandmark" href="/preview/b">
            <Riser />
            <span className="word">convertlyft</span>
          </a>
          <span className="spacer" />
          <a className="navlink" href="#report">
            Receipts
          </a>
          <a className="navlink" href="#surfaces">
            Product
          </a>
          <a className="navlink" href="#demo">
            Live demo
          </a>
          <a className="navlink keep" href="/signin">
            Sign in
          </a>
        </div>
      </header>

      {/* ───────────────────────────── hero ───────────────────────────── */}
      <div className="hero">
        <div className="wrap hero-in">
          <h1>
            Measure everything. <span>Guess nothing.</span>
          </h1>
          <div className="hero-grid">
            <div>
              <p className="sub">
                {SUBHEAD_LEAD} <strong>{SUBHEAD_EMPH}</strong>
              </p>
              <div className="kv">
                <span className="pill">11.2 KB tag</span>
                <span className="pill">6 funnel stages</span>
                <span className="pill">10 surfaces</span>
                <span className="pill">06:00 UTC daily</span>
                <span className="pill">0 form values</span>
              </div>
            </div>
            <SubscribeForm
              id="b-hero"
              label="Work email"
              cta="Request access"
              fine={CTA.fine}
              classes={FORM_CLASSES}
            />
          </div>

          {/* The readout: the six detector kinds the 06:00 cron actually
              computes (lib/digest-copy.ts). Numberless by law — the shipped
              landing's rule at apps/web/app/page.tsx:19-20 carries here. */}
          <figure className="readout" aria-label="Specimen of the morning briefing">
            <div className="readout-head">
              <span className="m m-ink">Morning briefing</span>
              <span className="m">06:00 UTC · daily · app + email</span>
              <span className="spacer" />
              <span className="tag">Specimen</span>
            </div>
            <div className="rows">
              {DETECTORS.map((d) => (
                <div className="row" key={d.kind}>
                  <span className={`kind ${d.tone}`}>{d.label}</span>
                  <div>
                    <p>{d.sample}</p>
                    <code>{d.path}</code>
                  </div>
                </div>
              ))}
            </div>
            <p className="readout-foot">{QUIET_DIGEST}</p>
          </figure>
        </div>
      </div>

      {/* ─────────────────────────── gauges ─────────────────────────── */}
      <section className="blk">
        <div className="wrap">
          <div className="blk-in">
            <span className="idx">01</span>
            <h2>Small enough that nobody has to weigh it.</h2>
            <p className="lead">
              Every figure below names the file it came from. That is not a flourish —
              it is the rule the whole product runs on, and a number without a source
              does not get published here.
            </p>
            <div className="gauges">
              <div className="gauge sig">
                <span className="cls measured">Measured</span>
                <span className="big">
                  11.2<u>KB</u>
                </span>
                <p>The whole tag, gzipped — {WEIGHT.ours.bytes.toLocaleString('en-GB')} bytes.</p>
                <span className="src">{WEIGHT.source}</span>
              </div>
              <div className="gauge">
                <span className="cls measured">Measured</span>
                <span className="big">
                  12<u>KB</u>
                </span>
                <p>{WEIGHT.ceiling.note}.</p>
                <span className="src">
                  tracker.test.ts:1906 — byteLength &lt; 12×1024, so a build over the
                  line does not ship
                </span>
              </div>
              {WEIGHT.others.map((o) => (
                <div className="gauge" key={o.name}>
                  <span className="cls indexed">Indexed</span>
                  <span className="big">{o.label}</span>
                  <p>{o.name}, for comparison.</p>
                  <span className="src">
                    docs/TRACKING.md:205 — approximate. We keep the tilde and quote no
                    ratio.
                  </span>
                </div>
              ))}
              <div className="gauge">
                <span className="cls measured">Measured</span>
                <span className="big">0</span>
                <p>Form values collected, ever. Not masked — never sent.</p>
                <span className="src">docs/TRACKING.md:86-88</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ─────────────────────── test report ─────────────────────── */}
      <section className="blk" id="report">
        <div className="wrap">
          <div className="blk-in">
            <span className="idx">02</span>
            <h2>Trust, as a test run.</h2>
            <p className="lead">
              We are asking to put our code on your site, so “trust us” is not good
              enough. Each guarantee below is made true somewhere specific, and the
              somewhere is the subject line. Check us instead of believing us.
            </p>
            <div className="report">
              <div className="report-head">
                <span>convertlyft · guarantees</span>
                <span className="spacer" />
                <span>
                  <b>{RECEIPTS.length} enforced</b> · 0 promised
                </span>
              </div>
              {RECEIPTS.map((r) => (
                <div className="tline" key={r.enforcedIn}>
                  <span className="pass">PASS</span>
                  <div>
                    <div className="tfile">{r.enforcedIn}</div>
                    <p className="tclaim">{r.claim}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ─────────────────────────── the gap ─────────────────────────── */}
      <section className="blk">
        <div className="wrap">
          <div className="blk-in">
            <span className="idx">03</span>
            <h2>Ten tools will show you the data. None will read it back.</h2>
            <p className="lead">
              Dashboards are a rendering problem and the category solved it years ago.
              What nobody shipped is the sentence at the end — and the evidence that it
              was not invented.
            </p>
            <div className="cmp">
              <div className="crow head">
                <span className="m">Stage</span>
                <span className="m">The usual stack</span>
                <span className="m m-sig">Convertlyft</span>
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
        </div>
      </section>

      {/* ─────────────────────────── surfaces ─────────────────────────── */}
      <section className="blk" id="surfaces">
        <div className="wrap">
          <div className="blk-in">
            <span className="idx">04</span>
            <h2>Ten surfaces, each with its limits on the label.</h2>
            <p className="lead">
              The whole application as it stands today. Where a surface has a real
              limitation it is printed with the surface, because the product already
              says so on screen — a marketing page that hid it would be the only
              dishonest component in the system.
            </p>

            <div className="grp">
              <span className="m m-ink">Watch</span>
              <span className="m">6 surfaces</span>
            </div>
            <div className="grid-s">
              {watch.map((s) => (
                <article className="surf" key={s.route}>
                  <div className="surf-top">
                    <h3>{s.name}</h3>
                    <code>{s.route}</code>
                  </div>
                  <p>{s.blurb}</p>
                  {s.note ? (
                    <div className="lim">
                      <b>Known limits</b>
                      {s.note}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>

            <div className="grp">
              <span className="m m-ink">Act, then connect</span>
              <span className="m">4 surfaces</span>
            </div>
            <div className="grid-s">
              {act.map((s) => (
                <article className="surf" key={s.route}>
                  <div className="surf-top">
                    <h3>{s.name}</h3>
                    <code>{s.route}</code>
                  </div>
                  <p>{s.blurb}</p>
                  {s.note ? (
                    <div className="lim">
                      <b>Known limits</b>
                      {s.note}
                    </div>
                  ) : null}
                </article>
              ))}
            </div>

            {PLATES.length > 0 ? (
              <>
                <div className="grp">
                  <span className="m m-ink">Screens</span>
                  <span className="m">{PLATE_NOTE}</span>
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
                        <span className="m m-sig">Fig {String(p.n).padStart(2, '0')}</span>
                        <p>
                          {p.surface} <code>{p.route}</code> — {p.caption}
                        </p>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </>
            ) : null}
          </div>
        </div>
      </section>

      {/* ─────────────────────────── install ─────────────────────────── */}
      <section className="blk">
        <div className="wrap">
          <div className="blk-in">
            <span className="idx">05</span>
            <h2>Four steps, and the two that are actually work.</h2>
            <p className="lead">
              We wrote an internal evidence log to test whether this really is a
              paste-and-done install. It is not, quite — so here is the version with
              the friction left in.
            </p>
            <div className="steps">
              {INSTALL.map((step) => (
                <div className="stp" key={step.n}>
                  <span className="stp-n">STEP {String(step.n).padStart(2, '0')}</span>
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
                    <div className="lim">
                      <b>Needs a human</b>
                      {step.caveat}
                    </div>
                  ) : null}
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
        </div>
      </section>

      {/* ───────────────────────── live demo ───────────────────────── */}
      <section className="blk" id="demo">
        <div className="wrap">
          <div className="blk-in">
            <span className="idx">06</span>
            {showcase ? (
              <>
                <h2>Have a look at ours first.</h2>
                <p className="lead">
                  Convertlyft measuring convertlyft.example. Real visitors, real stages, no
                  mock-up — read through the same public share link any workspace can
                  mint from its settings.
                </p>
                <div className="fun">
                  <div className="fun-head">
                    <h3>{showcase.funnel_name}</h3>
                    <span className="m">All time · internal excluded</span>
                    <span className="spacer" />
                    <a className="navlink" href={DOGFOOD_PUBLIC_URL}>
                      Open it
                    </a>
                  </div>
                  <div className="fun-body">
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
                  <p className="fun-note">
                    Aggregate visitor counts only — no identities, no properties, no
                    revenue. apps/web/lib/public-funnel.ts
                  </p>
                </div>
              </>
            ) : (
              <>
                <h2>We cannot show you this yet.</h2>
                <div className="nodata">
                  <p>
                    This is where our own funnel goes — Convertlyft measuring
                    convertlyft.example, read through the same public share link any
                    workspace can mint. It is not switched on yet, so rather than a
                    mock-up of it, here is the empty space where it belongs.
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
        </div>
      </section>

      {/* ─────────────────────────── horizon ─────────────────────────── */}
      <section className="blk">
        <div className="wrap">
          <div className="blk-in">
            <span className="idx">07</span>
            <h2>Shipped, and not yet shipped.</h2>
            <div className="hz">
              <div>
                <h3>
                  Today <span className="m m-sig">Live</span>
                </h3>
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
                <p className="note">{ROADMAP.nextNote}</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ─────────────────────────── faq ─────────────────────────── */}
      <section className="blk">
        <div className="wrap">
          <div className="blk-in">
            <span className="idx">08</span>
            <h2>Fair questions.</h2>
            <div className="qa">
              {FAQ.map((item) => (
                <div key={item.q}>
                  <h3>{item.q}</h3>
                  <p>{item.a}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* ─────────────────────────── the ask ─────────────────────────── */}
      <section className="cta">
        <div className="wrap cta-in">
          <div>
            <h2>{CTA.heading}</h2>
            <p className="lead">{CTA.body}</p>
            <a className="cta-demo" href="#demo">
              {CTA.demo}
            </a>
          </div>
          <SubscribeForm
            id="b-cta"
            label="Work email"
            cta="Request access"
            fine={CTA.fine}
            classes={FORM_CLASSES}
          />
        </div>
      </section>

      <footer className="wrap foot">
        <a className="brandmark" href="/preview/b">
          <Riser />
          <span className="word">convertlyft</span>
        </a>
        <span className="spacer" />
        <span className="m">
          Candidate B · The Instrument · {DOGFOOD_LIVE ? 'dogfood live' : 'dogfood gate closed'}
        </span>
        <span className="m">© 2026</span>
      </footer>
    </div>
  );
}
