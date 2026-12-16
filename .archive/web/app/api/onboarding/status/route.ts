import { getDb } from '@convertlyft/db';
import { detectEcommerce } from '../../../../lib/ecommerce-detect';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../../lib/auth';
import { liveCheckState } from '../../../../lib/live-check';
import { checkInstallCsp, type CspInstallCheck } from '../../../../lib/csp-install-check';
import { TRACKER_SRC } from '../../../../lib/snippet';
import {
  BUILDER_REVENUE_INSTRUCTIONS,
  builderInstallInstructions,
  installSnippet,
  SERVER_PURCHASE_INSTRUCTIONS,
} from '../../../../lib/snippet';

/**
 * GET /api/onboarding/status — everything the wizard renders, in one read
 * (CVL-66 / S2): the workspace it is set up for, the snippet + the copy-ready
 * hand-off blocks for its template, and the live-check state.
 *
 * The live-check state is computed HERE, not in the browser, so "listening /
 * help / confirmed" is a route-level fact (PRD panel v2 H9). Read-only
 * members may call it — it is a read.
 */
export async function GET(req: Request): Promise<Response> {
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) {
    return authErrorResponse(authz);
  }

  const snapshot = await (await getDb()).onboardingSnapshot(authz.workspaceId);
  if (!snapshot) {
    return Response.json({ error: 'workspace not found' }, { status: 404 });
  }

  const template = snapshot.funnel_template;

  /**
   * CVL-156 S3. Offered, never applied: detection tells the owner their site
   * looks like a store and lets them switch ecommerce autocapture on. It does
   * not change the tracker's defaults, and it does nothing at all for a
   * workspace that already picked the ecommerce template — there is nothing
   * left to suggest, and a prompt for a setting already on is noise.
   *
   * The read is best-effort by construction (`detectEcommerce` answers
   * "not detected" on every failure), so a customer site that is slow, down or
   * blocking us cannot take the onboarding wizard down with it.
   *
   * ASKED FOR, NOT ALWAYS RUN (2026-08-14). The dashboard resolves its
   * workspace through this same route on every view, and detection is an
   * outbound fetch of the customer's homepage — measured at 190-680ms and
   * [removed when published: a note that named a real site or a private business detail]
   * the wizard has any use for. `?suggest=1` is the wizard saying it wants
   * the offer; every other caller gets the route without the round trip.
   */
  const wantsSuggestion = new URL(req.url).searchParams.get('suggest') === '1';
  const ecommerce = template === 'ecommerce' || !wantsSuggestion
    ? { detected: false as const, platform: null, evidence: null }
    : await detectEcommerce(snapshot.site_url);

  /**
   * CVL-104. Asked only for a workspace that is actually STUCK — no events and
   * past the help threshold — because it is an outbound fetch of a customer's
   * site on a route the dashboard hits on every view. A workspace that is
   * merely new is still expected to be quiet, and a site that has never been
   * named cannot be looked at.
   *
   * `checkInstallCsp` answers `unavailable` on every failure, so a customer
   * site that is slow, down or refusing us cannot take this route down and
   * cannot be reported as blocked on no evidence.
   */
  const provisional = liveCheckState({
    eventCount: snapshot.event_count,
    workspaceCreatedAt: snapshot.created_at,
  });
  const installCheck: CspInstallCheck =
    provisional === 'help' && snapshot.site_url
      ? await checkInstallCsp(snapshot.site_url, new URL(TRACKER_SRC).origin, undefined, snapshot.workspace_id)
      : { status: 'skipped' };

  return Response.json({
    workspace: {
      id: snapshot.workspace_id,
      name: snapshot.name,
      site_url: snapshot.site_url,
      public_key: snapshot.public_key,
      funnel_id: snapshot.funnel_id,
      template,
    },
    /**
     * CVL-313. PASSED THROUGH, not re-derived. `onboardingSnapshot` already
     * computed this on the read above (`packages/db/src/onboarding.ts`, from
     * CVL-280 seam 2 and CVL-310) and `cvl_workspaces_list` already serves it
     * to an agent; the wizard — the surface the OWNER reads — fetched the very
     * snapshot carrying it and then built this object by hand without it, so
     * the value was computed, paid for and dropped one line later.
     *
     * A second derivation here is the one thing this field cannot survive:
     * "can this stage ever be stamped" answered twice is two places for the
     * owner's screen and the agent's payload to disagree, which is the whole
     * reason the field exists. Searched before adding it —
     * `grep -rn "unreachable\|event_mappings" packages/db/src apps/web/lib`
     * finds one owner of the question (`funnelWiringOf`), and this is a
     * projection of its answer.
     *
     * `template` is repeated here rather than left to `workspace.template`
     * above on purpose: the reader needs the template state IN THE SAME
     * OBJECT as the stage list, because a null template and an applied one
     * make an identical `unreachable_stages` mean two different things — no
     * template means the workspace is still on `DEFAULT_MAPPINGS`, an applied
     * one means a mapping was removed. Same value, and the pairing is what
     * makes it readable.
     */
    funnel_wiring: snapshot.funnel_wiring,
    snippet: {
      tag: installSnippet(snapshot.public_key, template),
      builder_install_instructions: builderInstallInstructions(snapshot.public_key, template),
      // Ecommerce autocapture counts the Purchase stage but promotes revenue
      // only with a valid amount + currency — this block is that path (A6).
      builder_revenue_instructions: template === 'ecommerce' ? BUILDER_REVENUE_INSTRUCTIONS : null,
      // Lead-gen closes off-site: the Purchase stage is a secret-key server
      // event (panel v2 H11).
      server_purchase_instructions: template === 'lead_gen' ? SERVER_PURCHASE_INSTRUCTIONS : null,
    },
    // Never auto-applied. `suggested` is the whole payload: the wizard renders
    // an offer, the owner accepts or declines, and declining changes nothing.
    ecommerce_suggestion: {
      suggested: ecommerce.detected,
      platform: ecommerce.platform,
      evidence: ecommerce.evidence,
    },
    live_check: {
      state: liveCheckState({
        eventCount: snapshot.event_count,
        workspaceCreatedAt: snapshot.created_at,
        cspBlocked: installCheck.status === 'blocked',
      }),
      install_check: installCheck,
      event_count: snapshot.event_count,
      first_event: snapshot.first_event,
      test_page_url: `/try/${snapshot.public_key}`,
    },
  });
}
