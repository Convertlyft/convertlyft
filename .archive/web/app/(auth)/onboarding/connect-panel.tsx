'use client';

import ChannelCards from '../../app/channels/channel-cards';

/**
 * Connect S5 (CVL-127) — the wizard's "Connect your channels" step, shown
 * after snippet confirmation. DECLARED DEVIATION from the design draft: the
 * draft's wizard draws three rungs and no connect step; per the PRD (owner
 * fold-back, CVL-122) this step composes only shipped primitives — the drawn
 * wizard panel as the intro, the shipped channel cards beneath it — and the
 * drawn rail is untouched. Skippable by construction: the live-check panel
 * above keeps its "Open your dashboard →" link, and nothing here blocks
 * tracking or later connection (the same cards live at /app/channels).
 */
export default function ConnectPanel() {
  return (
    <>
      {/* CVL-202 seam 5. This intro is ported in the SAME seam as the cards it
          introduces. `ChannelCards` carries its own `.v9` scope so both of its
          consumers get the framework — and leaving this panel on the legacy
          layer would have put a 12px-radius bordered panel directly above five
          8px-radius shadowed cards, two card shapes in one column. Porting the
          cards without porting what sits on top of them is not a port. */}
      <div className="v9">
        <div className="card">
          <div className="cardhead">
            <h2>Connect your channels</h2>
            <span className="sub">optional — you can do this any time</span>
          </div>
          <p className="body">
            Your site is sending data. Connecting the tools you already use lets your
            reports quote your own numbers — each card says exactly what access you
            would be granting, and you approve on the provider&apos;s own screen.
          </p>
        </div>
      </div>
      <ChannelCards />
    </>
  );
}
