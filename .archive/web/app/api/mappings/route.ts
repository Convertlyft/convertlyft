import {
  aboveProposalFloors,
  assignCandidates,
  candidateIntentLift,
  candidatePeople,
  deadRuleFindings,
  getDb,
  pageviewPathCounts,
  pathCandidates,
  proposalFor,
  resolveAmbiguous,
  survivingCandidates,
  thinEvidenceReason,
  validateStageRule,
  windowSessionCount,
  type ActiveStageRule,
  type DeadRuleFinding,
  type StageProposal,
  type StageRule,
} from '@convertlyft/db';
import { authErrorResponse, authorizeSessionWorkspace } from '../../../lib/auth';
import { assertSameOrigin } from '../../../lib/same-origin';

/**
 * The event_mappings write seam (CVL-65 / S3, PRD Seams). Backs the path-rule
 * editor in the stage-mapping UI.
 *
 *   GET    -> the session workspace's mappings incl. rules (member+)
 *   PUT    -> create/replace one (event_key, stage) mapping's rule (owner)
 *   DELETE -> remove one (event_key, stage) mapping                (owner)
 *
 * Writes are owner-only (CVL-64 / S1 authorizeSessionWorkspace) + same-origin
 * (CSRF). Rule shape is validated at the boundary: a malformed rule is a 400
 * and NO row changes. Edits are forward-only — stored events are never
 * re-resolved.
 */

/** The event_key the page rules hang off — the same row the editor reads. */
const PAGEVIEW_EVENT_KEY = 'pageview';

interface WriteTarget {
  workspaceId: string;
  eventKey: string;
  stageId: string;
}

function badRequest(errors: Array<{ field: string; message: string }>): Response {
  return Response.json({ errors }, { status: 400 });
}

/** Owner gate + same-origin + event_key/stage_key resolution against the funnel. */
async function resolveWriteTarget(
  req: Request,
): Promise<{ ok: true; target: WriteTarget; body: Record<string, unknown> } | { ok: false; response: Response }> {
  const csrf = assertSameOrigin(req);
  if (csrf) return { ok: false, response: csrf };

  const authz = await authorizeSessionWorkspace(req, 'experiments');
  if (!authz.ok) return { ok: false, response: authErrorResponse(authz) };

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  const parsed = (body ?? {}) as Record<string, unknown>;
  const eventKey = typeof parsed.event_key === 'string' ? parsed.event_key.trim() : '';
  const stageKey = typeof parsed.stage_key === 'string' ? parsed.stage_key.trim() : '';
  if (eventKey.length === 0 || eventKey.length > 100) {
    return {
      ok: false,
      response: badRequest([{ field: 'event_key', message: 'must be a string of 1-100 characters' }]),
    };
  }

  const db = await getDb();
  const bundle = await db.getWorkspaceBundle(authz.workspaceId);
  const stage = bundle?.funnels[0]?.stages.find((s) => s.key === stageKey);
  if (!stage) {
    return {
      ok: false,
      response: badRequest([{ field: 'stage_key', message: 'must be a stage of this workspace' }]),
    };
  }
  return {
    ok: true,
    target: { workspaceId: authz.workspaceId, eventKey, stageId: stage.id },
    body: parsed,
  };
}

export async function GET(req: Request): Promise<Response> {
  const authz = await authorizeSessionWorkspace(req, 'member');
  if (!authz.ok) return authErrorResponse(authz);
  const db = await getDb();
  const mappings = await db.listMappingsWithRules(authz.workspaceId);

  // CVL-103 S1 — THE DEAD-RULE FINDING, ON THE READ THAT ALREADY OWNS THESE
  // RULES.
  //
  // No new verb and no new endpoint: the finding is about the rows this
  // response already carries, and the editor that renders it is the one this
  // response already feeds. A separate `/proposal` route would mean two reads
  // of the same rules that can disagree with each other about what the
  // workspace has.
  //
  // MEMBER-VISIBLE, like the rules themselves. It is a statement of fact about
  // the site's own traffic and it offers no control, so there is nothing here a
  // read-only seat would be refused.
  //
  // IT NEVER FAILS THE RESPONSE. The rules are what this endpoint is for, and
  // an events query that falls over must not take the editor down with it — the
  // owner would lose the ability to FIX the very rule the finding is about.
  let deadRules: DeadRuleFinding[] = [];
  let proposal: StageProposal[] = [];
  // WHY THERE IS NO PROPOSAL, when there is no proposal. The criterion is
  // "thin evidence -> no proposal, with the reason stated", and the second
  // half of it is what stops an owner reading our silence as a broken feature.
  let proposalReason: string | null = null;
  try {
    const bundle = await db.getWorkspaceBundle(authz.workspaceId);
    const stages = bundle?.funnels[0]?.stages ?? [];
    const rules: ActiveStageRule[] = mappings
      .filter((row) => row.event_key === PAGEVIEW_EVENT_KEY && row.rule !== null)
      .map((row) => ({
        stageKey: row.stage_key,
        // The owner's own name for the step, from their funnel — never a
        // constant, which would go stale the first time they rename one.
        stageLabel: stages.find((stage) => stage.key === row.stage_key)?.name ?? row.stage_key,
        type: (row.rule as { type: string }).type,
        patterns: ((row.rule as { patterns?: string[] }).patterns ?? []) as string[],
      }));
    const driver = db.rawDriver();
    const paths = await pageviewPathCounts(driver, authz.workspaceId);
    deadRules = deadRuleFindings({ rules, paths });

    // CVL-103 S2/S3 — WHAT TO PUT THERE INSTEAD, and only where there is a
    // there to put it.
    //
    // THIN MEANS SILENT. Below any workspace floor this says nothing at all —
    // not a partial proposal, not a "we think", not an empty card explaining
    // itself. The dead-rule finding above still speaks, because it needs only
    // the pageview floor it applies itself.
    const totals = {
      pageviews: paths.reduce((sum, row) => sum + row.pageviews, 0),
      distinctPaths: paths.length,
      sessions: await windowSessionCount(driver, authz.workspaceId),
    };
    proposalReason = thinEvidenceReason(totals);
    if (aboveProposalFloors(totals)) {
      const candidates = pathCandidates(paths);
      const patterns = candidates.map((candidate) => candidate.pattern);
      // Distinct people, then the precedes-Intent join — each its own SELECT
      // because neither figure can be summed out of the per-path counts.
      const measured = survivingCandidates(
        candidates,
        await candidatePeople(driver, authz.workspaceId, patterns),
      );
      // The classifier seam, wired and unspent. `resolveAmbiguous` with no
      // classifier is the deterministic path exactly as `assignCandidates`
      // left it; S4's model is one implementation of the injected function and
      // is not in this ticket. Wiring it now is what stops it landing later as
      // a second assignment path beside this one.
      const assigned = await resolveAmbiguous(
        assignCandidates(
          measured,
          await candidateIntentLift(
            driver,
            authz.workspaceId,
            measured.map((candidate) => candidate.pattern),
          ),
        ),
      );
      proposal = proposalFor({
        assigned,
        deadStageKeys: deadRules.map((finding) => finding.stageKey),
        ruledStageKeys: rules.map((rule) => rule.stageKey),
        // The live rule's own patterns, from the rows this response already
        // carries — never a second read, which could disagree with the list
        // the editor below the card is rendering from.
        currentPatternsOf: (stageKey) =>
          rules.find((rule) => rule.stageKey === stageKey)?.patterns ?? [],
        labelOf: (stageKey) =>
          stages.find((stage) => stage.key === stageKey)?.name ?? stageKey,
      });
    }
  } catch (error) {
    // A failure here is NOT the same fact as "your traffic does not say
    // anything yet", and returning the thin-evidence sentence for it would be
    // telling the owner something we did not measure. Say the honest thing and
    // log the cause, because a silently swallowed tenant-scoping or SQL error
    // is indistinguishable from a quiet workspace.
    console.error('[CVL-103] autoconfig read failed', error);
    deadRules = [];
    proposal = [];
    proposalReason = null;
  }

  return Response.json({
    mappings,
    proposal_reason: proposalReason,
    dead_rules: deadRules.map((finding) => ({
      stage_key: finding.stageKey,
      patterns: finding.patterns,
      total_pageviews: finding.totalPageviews,
      sentence: finding.sentence,
    })),
    proposal: proposal.map((row) => ({
      stage_key: row.stageKey,
      stage_label: row.stageLabel,
      kind: row.kind,
      kept: row.kept,
      patterns: row.patterns,
      evidence: row.evidence.map((item) => ({
        pattern: item.pattern,
        pageviews: item.pageviews,
        visitors: item.visitors,
        children: item.children,
        intent_rate: item.intentRate,
      })),
    })),
  });
}

export async function PUT(req: Request): Promise<Response> {
  const resolved = await resolveWriteTarget(req);
  if (!resolved.ok) return resolved.response;

  const rawRule = resolved.body.rule;
  let rule: StageRule | null = null;
  if (rawRule !== undefined && rawRule !== null) {
    const validation = validateStageRule(rawRule);
    if (!validation.ok) {
      return badRequest(validation.errors.map((message) => ({ field: 'rule', message })));
    }
    rule = rawRule as StageRule;
  }

  const { workspaceId, eventKey, stageId } = resolved.target;
  await (await getDb()).setMappingRule(workspaceId, eventKey, stageId, rule);
  return Response.json({ event_key: eventKey, stage_id: stageId, rule });
}

export async function DELETE(req: Request): Promise<Response> {
  const resolved = await resolveWriteTarget(req);
  if (!resolved.ok) return resolved.response;

  const { workspaceId, eventKey, stageId } = resolved.target;
  await (await getDb()).deleteMapping(workspaceId, eventKey, stageId);
  return Response.json({ event_key: eventKey, stage_id: stageId, deleted: true });
}
