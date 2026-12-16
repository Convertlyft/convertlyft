/**
 * The landing's "Fair questions." section (CVL-72 / S9), lifted out of
 * app/page.tsx when CVL-83 / T8 added the reconciliation answer and pushed
 * that file past the repo's 500-line budget. Structure, classes and copy are
 * unchanged from the binding design draft's Home view — this is a move, not a
 * redesign — plus the one new entry T8 ships.
 *
 * It is also a claims surface, so tests/43 scans it with the same A8 gate as
 * app/page.tsx: nothing here may describe a Phase-3 agent as acting today.
 */

function Chevron() {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M6 9l6 6 6-6" />
    </svg>
  );
}

export default function LandingFaq({
  dogfoodLive,
  showcase,
}: {
  /* [removed when published: a note that named a real site or a private business detail] */
  dogfoodLive: boolean;
  /** The live dogfood funnel rendered above this section. */
  showcase: boolean;
}) {
  return (
    <div className="sect" id="faq">
      <h2>Fair questions.</h2>
      <div className="faq">
        <details>
          <summary>
            What exactly do I install?
            <Chevron />
          </summary>
          <p className="a">
            One script tag on every page. It captures visits, clicks, scrolls, form activity,
            errors and page speed on its own — there&apos;s nothing else to configure. The tag is
            strictly read-only: it observes your pages and can never change them.
          </p>
        </details>
        <details>
          <summary>
            How do you show heatmaps if my site blocks embedding?
            <Chevron />
          </summary>
          <p className="a">
            We photograph your pages from our side and draw real click positions on top. Most
            modern sites (rightly) refuse to be iframed — so we never rely on it. Captures appear
            within a day.
          </p>
        </details>
        <details>
          <summary>
            I run a service business, not a shop. Does the funnel still work?
            <Chevron />
          </summary>
          <p className="a">
            Yes — pick the Lead-gen template. Calls, WhatsApp taps and form submits count as
            intent, and when a deal closes off-site you can report it with a single server request.
            Until then, a funnel that ends at &quot;contacted you&quot; is expected, not broken.
          </p>
        </details>
        {/*
          CVL-83 / T8 — the reconciliation question, the most predictable
          evaluation objection and the one nothing answered. Every mechanism
          named below is one this pipeline actually runs, and tests/62 pins
          each sentence to the code that implements it — three of them by
          driving a real request through the real route — so a claim here
          cannot outlive its implementation:
            bot filter      app/api/ingest/route.ts (isBotUserAgent -> 202 with
                            nothing stored) + db/ua-denylist.ts
            one id, once    db/events-store.ts insertEvent — the event_ids
                            ledger claim; a repeat writes no row
            clock clamp     app/api/ingest/route.ts — occurred_at pulled into
                            [now-30d, now+5min] and flagged in properties
            server-side     db/stage-rules.ts — the `secret_key` rule; a
                            purchase posted with the secret key resolves with
                            no browser involved
            session rule    tracker SESSION_MAX_IDLE_MS (30 min) and
                            db/reports.ts kpiTotals (converted SESSIONS)
            your own visits app/api/ingest/route.ts is_internal, excluded by
                            every report unless asked for
          No number here is invented and none is a comparison: we cannot see
          another tool's data, so the page never states a gap size (BRAND.md).
        */}
        <details id="ga4">
          <summary>
            Why don&apos;t your numbers match Google Analytics?
            <Chevron />
          </summary>
          <p className="a">
            They won&apos;t, and neither of us is lying. A handful of real differences explain most
            of it. We drop known bots and automation at the door — on our server, before anything
            is stored. Every event carries an id and we record each id once, so a retry or a
            double-fired tag counts once. We don&apos;t trust a clock we can&apos;t see: a
            timestamp from far in the past or future is pulled back into a sane range and flagged
            rather than believed. Any tag that runs in a browser can be blocked, and blockers
            don&apos;t treat every tool the same way, so neither of us sees exactly what the other
            sees — conversions you post from your own server with your secret key never touch a
            browser at all. And a &quot;session&quot; is a definition, not a fact: ours is a visit
            that goes quiet for thirty minutes, and our conversion rate is the share of those
            sessions that contain a purchase. Your own visits are marked internal and left out by
            default, too. If you need one figure to reconcile against, use your order system — that
            is the only place a sale is a fact instead of a measurement.
          </p>
        </details>
        <details>
          <summary>
            What does it cost?
            <Chevron />
          </summary>
          <p className="a">
            Free while access is invite-only. Pricing isn&apos;t set yet — we&apos;ll tell you
            what it is before anything changes for you.
          </p>
        </details>
        <details>
          <summary>
            Who&apos;s behind this?
            <Chevron />
          </summary>
          <p className="a">
            {dogfoodLive
              ? 'An operator who runs his own ecommerce and service sites on Convertlyft every day — the same install, the same daily digest, no private build.'
              : 'An operator building Convertlyft in the open. No logo walls, no invented testimonials — we’re new; judge the product.'}
            {showcase
              ? ' The funnel above is this site, tracked by the product itself; nothing on this page is mocked up.'
              : ''}
          </p>
        </details>
      </div>
    </div>
  );
}
