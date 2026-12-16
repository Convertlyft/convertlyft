import type { Metadata } from 'next';
import { COMPARE, HEIGHTS } from './compare';
import { PLATES } from './plates';
import { RECEIPTS, SURFACES } from './content';
import { DOGFOOD_LIVE } from './showcase';
import './chooser.css';

/**
 * THE CHOOSER — a genuine side-by-side, not a description of one.
 *
 * Three competing brand directions for the 2026-08-14 overhaul, compared at the
 * same three moments so the owner judges design rather than prose. Every
 * candidate imports one shared content module (./content.ts), so the sentences,
 * figures and receipts are byte-identical across all three; if each page carried
 * its own copy this comparison would quietly measure whichever page got written
 * best rather than which direction is right.
 *
 * The winner is promoted to `/`. Deleted with the losers: this whole /preview
 * tree, public/preview-shots/, the '/preview/' entry in middleware.ts's
 * PUBLIC_PREFIXES, and every font file in public/fonts that the winner does not
 * use.
 */
export const metadata: Metadata = {
  title: 'Three brand directions — Convertlyft',
  robots: { index: false, follow: false },
};

type Key = 'a' | 'b' | 'c';

const CANDIDATES: ReadonlyArray<{
  key: Key;
  name: string;
  line: string;
  thesis: string;
  wins: string;
  costs: string;
  type: string;
  mark: string;
  receiptsAs: string;
  swatches: ReadonlyArray<[string, string]>;
}> = [
  {
    key: 'a',
    name: 'The Briefing',
    line: 'A publication, not a product page',
    thesis:
      'The thing this product delivers is a written morning briefing, so the brand is a publication: masthead instead of logo, dateline, standfirst, hairline rules, numbered plates with captions, a colophon. Warm newsprint, high-contrast display serif, every figure in tabular mono with its source printed underneath.',
    wins:
      'The only direction that leaves the whole category in one move — all ten incumbents are dark dashboard sites. The apparatus does the positioning for free: a page that puts a source line under every number looks like somebody who counts carefully, which is the actual claim.',
    costs:
      'Contradicts the 2026-08-12 “dark is primary” decision for the marketing surface. The app and the briefing specimen stay dark, so dark is demoted rather than abandoned — but it is a reversal and you should decide it deliberately.',
    type: 'Instrument Serif · Newsreader · JetBrains Mono',
    mark: 'Ink-stamped square, 45° rise knocked out of it',
    receiptsAs: 'A printed appendix — numbered 01–20, two columns, column rule',
    swatches: [
      ['#f4f1e9', 'paper'],
      ['#14130f', 'ink'],
      ['#14543c', 'lift'],
      ['#ad3823', 'stamp'],
      ['#8a5a11', 'leak'],
    ],
  },
  {
    key: 'b',
    name: 'The Instrument',
    line: 'Dark, but colder than the neighbourhood',
    thesis:
      'Dark stays — that decision was right and just under-executed. What goes is the specific dark: navy with mint is the default developer-tool palette. This is true near-black with a visible measurement rail down the page, hairlines as structure, tick marks under every bar, and one high-chroma signal accent.',
    wins:
      'Honours dark-is-primary while escaping the navy-and-mint default, and lime is a colour nobody in analytics owns. The receipts render as a passing test report — a form no competitor can copy without owning the tests.',
    costs:
      'Stays in the developer-tool neighbourhood, which is the harder place to reassure a non-technical owner who is being asked for access to their site. Shortest of the three on desktop, longest on mobile.',
    type: 'Space Grotesk · JetBrains Mono',
    mark: 'A riser: floor rule, diagonal climb, ceiling ending in a solid node',
    receiptsAs: 'A passing test report — PASS, the enforcing file as subject line',
    swatches: [
      ['#08090a', 'void'],
      ['#f2f4f5', 'ink'],
      ['#c3f24a', 'signal'],
      ['#f2a83b', 'leak'],
      ['#ff6b5e', 'broken'],
    ],
  },
  {
    key: 'c',
    name: 'The Operator',
    line: 'A teammate, not a tool',
    thesis:
      'The promise is a conversion team, so the register is private practice — a firm you would hand your books to. Warm bone, soft-cornered white cards, large vertical rhythm, one italic display voice used exactly twice, deep forest green where the incumbent has mint.',
    wins:
      'Strongest on the stated #1 hurdle. Trust is earned by restraint, and this is the only direction where the briefing renders light — a document on a desk rather than a terminal, which is what a non-technical owner actually recognises.',
    costs:
      'The least technical-feeling of the three, and the nearest to a generic premium SaaS page if the craft ever slips. Longest of the three by 2,000px even after trimming its rhythm.',
    type: 'Schibsted Grotesk · Fraunces italic · JetBrains Mono',
    mark: 'A bold geometric open ring — a lowercase c, flat terminals',
    receiptsAs: 'A quiet checked list — solid marks, file path set small beneath',
    swatches: [
      ['#f1efea', 'bone'],
      ['#1a1a18', 'ink'],
      ['#17513c', 'forest'],
      ['#a05e2e', 'clay'],
      ['#9a3b2c', 'rust'],
    ],
  },
];

const MOMENTS: ReadonlyArray<{ id: 'hero' | 'brief' | 'receipts'; title: string; why: string }> = [
  {
    id: 'hero',
    title: 'The first viewport',
    why:
      'Where a direction either lands or does not. Same 1440×1000 viewport, captured in one pass.',
  },
  {
    id: 'brief',
    title: 'The morning briefing',
    why:
      'The same artefact in three registers — the clearest read on what each direction believes the product is. All six detector kinds, and no numbers in any of them.',
  },
  {
    id: 'receipts',
    title: 'Receipts',
    why:
      'The differentiator, and where the three diverge most. Twenty guarantees, each naming the file that enforces it.',
  },
];

export default function PreviewIndex() {
  return (
    <main className="cvl-choose">
      <div className="hold">
        <p className="kick">Brand overhaul · 2026-08-14 · pick one</p>
        <h1>Three directions, one truth.</h1>
        <p className="intro">
          Every candidate imports the same content module, so all {RECEIPTS.length} receipts,{' '}
          {SURFACES.length} surfaces and {PLATES.length} product screenshots are byte-identical
          across them. What differs is the design. Compare below, open each one full-size, then
          pick — the winner becomes <code>/</code> and the other two are deleted.
        </p>

        <p className={`gate ${DOGFOOD_LIVE ? 'open' : 'shut'}`}>
          {DOGFOOD_LIVE
            ? 'Dogfood gate OPEN — every candidate renders our own live funnel.'
            : 'Dogfood gate CLOSED — CONVERTLYFT_DOGFOOD_PUBLIC_KEY and _URL are unset, so all three render the honest “we cannot show you this yet” state where the live funnel goes. The incumbent page deletes that section silently instead; that is the one place the site is less honest than the product.'}
        </p>
      </div>

      {/* ── the cards ── */}
      <div className="hold cards">
        {CANDIDATES.map((c) => (
          <article className={`card ${c.key}`} key={c.key}>
            <header>
              <span className="tag">{c.key.toUpperCase()}</span>
              <h2>{c.name}</h2>
              <p className="line">{c.line}</p>
              <div className="swatches">
                {c.swatches.map(([hex, label]) => (
                  <span key={hex} className="sw" title={`${label} ${hex}`}>
                    <span style={{ background: hex }} />
                    <em>{hex}</em>
                  </span>
                ))}
              </div>
            </header>
            <p className="thesis">{c.thesis}</p>
            <dl>
              <dt className="good">Why it wins</dt>
              <dd>{c.wins}</dd>
              <dt className="bad">What it costs</dt>
              <dd>{c.costs}</dd>
              <dt>Type</dt>
              <dd className="mono">{c.type}</dd>
              <dt>Mark</dt>
              <dd>{c.mark}</dd>
              <dt>Receipts as</dt>
              <dd>{c.receiptsAs}</dd>
              <dt>Length</dt>
              <dd className="mono">
                {HEIGHTS[c.key].desktop.toLocaleString('en-GB')}px desktop ·{' '}
                {HEIGHTS[c.key].mobile.toLocaleString('en-GB')}px at 390
              </dd>
            </dl>
            <a className="open" href={`/preview/${c.key}`}>
              Open {c.name} full-size →
            </a>
          </article>
        ))}
      </div>

      {/* ── matched crops, one moment per row ── */}
      {MOMENTS.map((m) => (
        <section className="moment" key={m.id}>
          <div className="hold">
            <div className="moment-head">
              <h2>{m.title}</h2>
              <p>{m.why}</p>
            </div>
            <div className="row">
              {CANDIDATES.map((c) => {
                const crop = COMPARE[c.key][m.id];
                return (
                  <figure key={c.key}>
                    <a href={`/preview/${c.key}`}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={crop.src}
                        width={crop.width}
                        height={crop.height}
                        alt={`${c.name} — ${m.title}`}
                        /* Eager for all nine, not lazy. This is a nine-image
                           internal comparison page whose entire purpose is
                           simultaneous judgement — rows that pop in as you
                           scroll defeat it, and a full-page capture of the page
                           renders the un-scrolled rows blank. ~700 KB total. */
                        loading="eager"
                        decoding="async"
                      />
                    </a>
                    <figcaption>
                      <span className="tag">{c.key.toUpperCase()}</span> {c.name}
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          </div>
        </section>
      ))}

      <footer className="hold">
        <p>
          The incumbent is still at <a href="/">/</a> — unchanged, for comparison. Nine of its
          claims are corrected in the shared content module; the reasoning is in the header comment
          of <code>apps/web/app/preview/content.ts</code>.
        </p>
      </footer>
    </main>
  );
}
