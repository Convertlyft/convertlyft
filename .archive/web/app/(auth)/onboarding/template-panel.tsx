'use client';

import { useState } from 'react';
import type { OnboardingStatus } from './types';

/**
 * The design draft's "What kind of site is it?" panel (v-onboard), copy
 * verbatim. Picking seeds S3's TEMPLATE_MAPPINGS through
 * POST /api/onboarding/template — the funnel is mapped from minute one and
 * stays editable in the stage-mapping UI.
 */
export default function TemplatePanel({
  status,
  onPicked,
}: {
  status: OnboardingStatus;
  onPicked: () => void;
}) {
  const [busy, setBusy] = useState<'ecommerce' | 'lead_gen' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const picked = status.workspace.template;

  async function pick(template: 'ecommerce' | 'lead_gen') {
    if (busy) return;
    setBusy(template);
    setError(null);
    try {
      const res = await fetch('/api/onboarding/template', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ template }),
      });
      setBusy(null);
      if (!res.ok) {
        // A 403 is a seat problem — no amount of retrying fixes it.
        setError(
          res.status === 403
            ? 'Only the workspace owner can change this — you have a read-only seat.'
            : 'We could not set that up. Please try again.',
        );
        return;
      }
      onPicked();
    } catch {
      setError("We couldn't reach the server — check your connection and try again.");
      setBusy(null);
    }
  }

  return (
    <div className="panel">
      <div className="panel-h">
        <h2>What kind of site is it?</h2>
        <span className="sub">this maps your whole funnel — you can adjust it any time</span>
      </div>
      <div className="panel-b">
        <div className="choices">
          <button
            className="choice"
            type="button"
            aria-pressed={picked === 'ecommerce'}
            onClick={() => void pick('ecommerce')}
          >
            <h3>Ecommerce</h3>
            <p>You sell products people buy on the site.</p>
            <ul>
              <li>
                <b>Interest</b>viewed a product
              </li>
              <li>
                <b>Considering</b>came back to products this visit
              </li>
              <li>
                <b>Intent</b>added to cart or started checkout
              </li>
              <li>
                <b>Purchase</b>placed an order
              </li>
            </ul>
            {busy === 'ecommerce' ? <p>Setting up…</p> : null}
          </button>
          <button
            className="choice"
            type="button"
            aria-pressed={picked === 'lead_gen'}
            onClick={() => void pick('lead_gen')}
          >
            <h3>Lead-gen</h3>
            <p>People contact you; deals close off the site.</p>
            <ul>
              <li>
                <b>Interest</b>viewed a service
              </li>
              <li>
                <b>Considering</b>checked pricing or contact
              </li>
              <li>
                <b>Intent</b>called, messaged or sent a form
              </li>
              <li>
                <b>Purchase</b>you report the closed deal
              </li>
            </ul>
            {busy === 'lead_gen' ? <p>Setting up…</p> : null}
          </button>
        </div>
        {error ? (
          <p style={{ marginTop: 12, fontSize: 13.5, color: 'var(--red)' }}>{error}</p>
        ) : null}
        <UnreachableStages wiring={status.funnel_wiring} />
      </div>
    </div>
  );
}

/**
 * CVL-313 — the stages nothing can ever stamp, said to the OWNER.
 *
 * `cvl_workspaces_list` has told an agent this since CVL-280 seam 2. The
 * person who owns the site was shown the same six steps with four of them
 * empty and no word about which are structurally unreachable — and empty reads
 * as "no traffic yet", which is a different sentence and the only one of the
 * two that is about their visitors.
 *
 * It lives in the TEMPLATE panel because the template state is what makes the
 * list readable, and `.claude/rules/voice.md` requires the limit in the same
 * breath as the finding: with no template the workspace is still on the
 * default mapping and the fix is one click above this line; with a template
 * applied, the same list means a mapping was removed and the fix is in the
 * funnel settings. Two causes, two sentences.
 *
 * NEVER A PERCENTAGE AND NEVER ABOUT TRAFFIC (CVL-318 settled the wording one
 * surface over): "stays empty however many people visit", not "you have no
 * visitors". `--amber` is the dark palette's leak/warn token — an unfinished
 * step is a leak, not a break, so never red.
 *
 * SILENT ON A HEALTHY FUNNEL. Nothing unreachable renders nothing at all; this
 * must not become a banner every workspace carries forever.
 */
function UnreachableStages({ wiring }: { wiring: OnboardingStatus['funnel_wiring'] }) {
  const keys = wiring.unreachable_stages;
  if (keys.length === 0) return null;

  // The field carries stage KEYS, which are the product's own words for the
  // steps — Awareness, Interest, Consideration, Intent, Purchase, Loyalty.
  // CEILING, said out loud: a workspace that RENAMED a step (`renameStage`)
  // sees the key here, not its own name, because adding the name to this
  // payload means a second read and CVL-313 adds no query. No production
  // workspace has renamed one.
  const names = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' }).format(
    keys.map((key) => key.charAt(0).toUpperCase() + key.slice(1)),
  );
  const one = keys.length === 1;
  const stays = one ? 'that step stays empty' : 'those steps stay empty';

  // A PROMISE THE PRODUCT CANNOT ALWAYS KEEP, so it is not made. The first
  // draft ended "Pick a site type above and we'll map them for you", about
  // every key in the list. Neither template maps `loyalty`
  // (`TEMPLATE_MAPPINGS`, `packages/db/src/stage-rules.ts`) — it is reachable
  // only through the `referral`/`review` rows in `DEFAULT_MAPPINGS`, which an
  // owner can remove through `DELETE /api/mappings`. That workspace would be
  // told to pick a site type, pick one, and watch Loyalty stay exactly as
  // unreachable as before. "We'll map your funnel" is what picking actually
  // does and is true for every list; naming the covered stages instead would
  // mean this component deciding what a template maps, which is a second copy
  // of `TEMPLATE_MAPPINGS`.
  return (
    <p style={{ marginTop: 12, fontSize: 13.5, color: 'var(--amber)' }}>
      {wiring.template === null
        ? `You haven't picked a site type yet, so this funnel is on our default mapping. Nothing sends people to ${names} — ${stays} however many people visit. Pick a site type above and we'll map your funnel.`
        : `Nothing sends people to ${names} — ${stays} however many people visit. Your ${wiring.template === 'lead_gen' ? 'lead-gen' : 'ecommerce'} mapping is applied, so ${one ? 'this one has' : 'these have'} no event mapped to ${one ? 'it' : 'them'}. You can add ${one ? 'one' : 'them'} in your funnel settings.`}
    </p>
  );
}
