import type { PgDriver } from '../../../../packages/db/src/driver';
import { fixVerdictFor, type IssueVerdict } from '../../../../packages/db/src/error-verdict-store';
import { VERDICT_WORDS } from '../../../../packages/db/src/error-verdict';
import {
  bucketsFor,
  dailyOperatorSpend,
  enqueueProposal,
  ensureScheduledRun,
  findReceiptMeta,
  getDb,
  getReceipt,
  isUuid,
  listProposals,
  operatorCostCap,
  quotaRemaining,
  checkMemory,
  recallMemory,
  rememberMemory,
  runDateFor,
  writeReceipt,
  MEMORY_KINDS,
  PROPOSAL_STATUSES,
  type ApiScope,
  type MemoryKind,
  type ProposalStatus,
  SESSION_SEARCH_FILTERS,
  SESSION_SEARCH_LIMIT,
} from '@convertlyft/db';
import { composeBehavior } from '../composers/behavior';
import { composeErrors } from '../composers/errors';
import { composeFunnels } from '../composers/funnels';
import { KpiWindowTooLarge, composeKpi } from '../composers/kpi';
import { kpiReceiptFigures } from './kpi-receipt';
import { PUBLIC_KPI_SPEC } from '../../../../packages/tools/src/public-kpi-spec';
import { KPI_FIGURES, explainKpi } from '../composers/kpi-explain';
import { checkPreviewToken, issuePreviewToken } from './preview-token';
import { whoamiExtras } from './whoami-extras';
import { buildReportScope } from '../report-scope';
import { ALL_TIME_PROPERTY, NO_DATES_WORDS, reportWindowParams } from './report-window';
import { parseWindowParam } from '../window';
import { checkParagraph, type ClaimReceipt } from './check-claim';
import { checkCopy, COPY_LIMIT } from './check-copy';
import { agentClaimCheckRow, recordAgentClaimCheck, type CheckVerdictCounts } from '../../../../packages/db/src/agent-claim-checks';
import { holdsScope } from './scopes';
import { EXTRA_PAGES_MAX, siteSource, SiteSourceUnavailable } from '../../../../apps/mcp-server/lib/tools/site-source';
import { spiderEnv } from '../../../../apps/mcp-server/lib/tools/site';
import { scanEvidence } from '../../../../apps/mcp-server/lib/tools/public';
import type { ToolClass } from '../../../../packages/tools/src/classes';
import type { ResolvedPrincipal } from '../principal';
import {
  APPLY_REFUSALS,
  CHANGE_MARKER_REVERT,
  UNDO_REFUSALS,
  applyChangeMarker,
  planChangeMarker,
  readIdempotencyKey,
  refusalFor,
  undoChangeMarker,
} from './change-writes';
import { verifyInstall } from './install-verify';
import { bridgedTools } from './catalogue-bridge';
import { BadCursor } from '../../../../apps/mcp-server/lib/paging';
import { isSetAsideIssue, ownerSourceFields } from '../../../../packages/db/src/error-doors';
import type { ErrorKind, ErrorOwner } from '../../../../packages/db/src/error-owner';
import { howSure, laneOf, PUBLIC_LANE } from '../../../../packages/db/src/error-lane';
import { latestPlace } from '../../../../packages/db/src/error-detail';
import { issueFixInstruction } from '../fix-instructions';

/**
 * CVL-180 — the MCP tool registry. Every tool this server exposes is declared
 * here and nowhere else, so "which tools exist" and "what may call them" are
 * one list rather than a convention.
 *
 * WHY THE SCHEMAS ARE HAND-WRITTEN JSON SCHEMA AND NOT ZOD. The design record
 * budgets zod as a new dependency "for MCP tool input schemas only, because the
 * SDK requires it there". This slice ships no SDK — see the transport's header
 * for why — so the reason to add zod does not apply, and this repo's existing
 * validation is hand-rolled (`lib/validate-ingest.ts`). MCP puts JSON Schema on
 * the wire either way; zod's job would have been to generate it.
 *
 * THE HONESTY CONTRACT IS STRUCTURAL HERE, not requested. `CLAUDE.md` binds
 * every agent in this repo to never invent a number and to state the evidence
 * class beside it. A third-party model has never read that file, so every tool
 * result below carries `evidence` in the payload itself. A tool that cannot say
 * where its number came from does not get to return one.
 */

export type Evidence = 'measured' | 'indexed' | 'modelled';

export interface ToolContext extends ResolvedPrincipal {
  /** Non-null only on the workspace-scoped endpoint. CVL-401 C14: nothing is
   *  hidden there any more. `cvl_workspaces_list` was, on the reasoning that a
   *  client that named the workspace in its URL does not need it; but it is the
   *  only read of `funnel_wiring`, and four skills call it first. */
  scopedWorkspaceId: string | null;
}

export interface McpTool {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  /** Empty means "authentication is enough". `cvl_whoami` is the only one, and
   *  deliberately: a credential that cannot introspect itself turns every 403
   *  into "ask a human", which is the whole reason the tool was added. */
  scopes: readonly ApiScope[];
  /** Hidden from `tools/list` when the endpoint already answers the question. */
  hiddenWhenScoped?: boolean;
  /**
   * CVL-181 — the HTTP route this tool answers the same question as.
   *
   * Declared HERE rather than in a list inside the test, so a tool cannot join
   * the catalogue without joining the parity suite. `362-composer-parity`
   * iterates the tools that carry this, and fails on a `mirrors` path it has
   * no handler for — which is what turns "assert parity per tool" from a thing
   * someone has to remember into a thing the registry enforces.
   *
   * A tool with no HTTP twin (`cvl_whoami`) leaves it out. That is a real
   * answer, not an omission: nothing on the dashboard introspects a
   * credential.
   */
  mirrors?: string;
  /**
   * CVL-183 — the arguments that make this tool's answer smaller, named in the
   * over-budget refusal.
   *
   * Declared HERE for the same reason `mirrors` is: the refusal is written by
   * the transport, which knows nothing about any tool, and a list of narrowing
   * arguments kept anywhere else is a list that goes stale the first time a
   * tool gains a filter. A tool that cannot return more than a fixed shape
   * leaves it out and the refusal offers `fields`, which every tool has.
   */
  narrowWith?: readonly string[];
  /** The consent class and opt-in scope of a bridged catalogue tool; the
   *  transport gates on them exactly as `dispatch.ts` does (S0, #442 A1).
   *  The archived tools carry neither and keep their own handlers. */
  class?: ToolClass;
  executesWithScope?: ApiScope;
  /**
   * CVL-294 — keys a `fields` selection may never drop from THIS tool's result:
   * the ones the NEXT call needs.
   *
   * Declared here for the same reason `narrowWith` is. `response-budget.ts`
   * writes the narrowing and knows nothing about any tool, and `ALWAYS_KEPT`
   * cannot carry these — `proposal_id` is meaningless on `cvl_kpi`, and one
   * global list that means different things per tool is exactly what this
   * codebase keeps removing.
   *
   * THE DEFECT THIS EXISTS FOR, measured on master before it was written:
   * `cvl_change_apply` with `fields: ['marker']` returned `evidence, marker,
   * next, tokens_used` — no `proposal_id`, which is the ONLY handle
   * `cvl_change_undo` takes. An agent that narrowed its own write had no way to
   * take it back, and no test owned that intersection because `372` narrows a
   * read tool and `371` never passes `fields`.
   *
   * A declared key the payload does not carry is a rotted declaration, and
   * `371` fails on it by name rather than silently keeping nothing.
   */
  keepFields?: readonly string[];
  /** Named in the over-ceiling refusal: the tool that answers in less. */
  alternate?: string;
  run(ctx: ToolContext, args: Record<string, unknown>): Promise<unknown>;
}

const NO_ARGS = { type: 'object' as const, properties: {} };

const DAY = 86_400_000;

/**
 * CVL-185 — the window a corrected call should ask for: a settled week in ISO
 * 8601, ending yesterday so it never asks for data that has not landed.
 *
 * It lives here rather than in `hints.ts` because `hints.ts` imports this
 * file; the other direction would be a cycle for the sake of three lines.
 */
function exampleWindow(now = new Date()): { from: string; to: string } {
  const to = new Date(now.getTime() - DAY);
  return { from: new Date(to.getTime() - 7 * DAY).toISOString(), to: to.toISOString() };
}

/**
 * `cvl_whoami` — what this credential is, what it may do, and when it stops
 * working. Added in the design's v2 catalog amendments for one measured
 * reason: a credential could not introspect itself, so every 403 and every 429
 * ended in "ask the human", including the ones the agent could have fixed by
 * asking for a different scope or waiting sixty seconds.
 */
const whoami: McpTool = {
  name: 'cvl_whoami',
  title: 'Who am I',
  description:
    'What this credential is, which workspace it reads, the scopes it holds, when it expires, and how many calls are left in the current windows; today’s limit for paid search data, new public scans left today, and which tools each missing scope blocks, and which skills name a tool it cannot call. The month’s allowances are in cvl_usage. Call this first when a tool refuses you — the answer usually says what to change.',
  inputSchema: NO_ARGS,
  scopes: [],
  async run(ctx) {
    const db = await getDb();
    // The quota answer comes from the same `bucketsFor` the enforcer spends
    // through, not from a second copy of "which counters is this credential
    // subject to" — that arithmetic living in two places is how the reported
    // ceiling and the enforced ceiling drift.
    //
    // `ip` is '' rather than the caller's address: the only buckets keyed by IP
    // belong to the demo credential, and reporting a live caller's own address
    // back to it puts an identifier in a response that needed none. A demo
    // credential therefore sees its per-IP buckets reported against '' — which
    // is the shape of the truth for it, not the count.
    const buckets = await quotaRemaining(db.rawDriver(), ctx.credential, bucketsFor(ctx.credential, ctx.workspaceId, ''));
    return {
      evidence: 'measured' satisfies Evidence,
      principal: {
        kind: ctx.principal.kind,
        // Never the credential itself. `token_id` is stored in the clear for
        // exactly this: naming a credential without holding one.
        name: ctx.principal.kind === 'pat' ? ctx.principal.name : null,
        token_id: ctx.principal.kind === 'pat' ? ctx.principal.tokenId : null,
        expires_at: ctx.principal.kind === 'pat' ? ctx.principal.expiresAt : null,
      },
      workspace_id: ctx.workspaceId,
      scopes: ctx.scopes,
      quota: buckets.map((b) => ({
        window: b.bucket,
        limit: b.limit,
        used: b.used,
        remaining: b.remaining,
      })),
      // #112: limits, balance, public scans and blocked tools (whoami-extras.ts).
      ...(await whoamiExtras(ctx, visibleTools(ctx.scopedWorkspaceId))),
    };
  },
};

/**
 * `cvl_workspaces_list` — which site this credential reads.
 *
 * The v1 catalog's first row, and the first real read: an agent handed a PAT
 * knows a secret and nothing else — not the site's name, not its URL, not
 * whether the tracker is installed on it. Every number it later reports is
 * about a site it could not previously name.
 *
 * ONE ROW, HONESTLY. A PAT and an `sk_` key are each bound to exactly one
 * workspace (`api_tokens.workspace_id` is not null; an `sk_` credential IS its
 * workspace), and `resolvePrincipal` has already narrowed a session credential
 * to the one its cookie names. So "every workspace this credential can reach"
 * is a list of one today. It is still a list, because the shape is what phase
 * 2's OAuth credential widens — not the tool.
 */
/**
 * CVL-310 — three states on one surface, said in words, because none of the
 * three can be inferred from a funnel of zeroes.
 *
 *   unreachable      nothing maps to it, so nothing can ever stamp it
 *   never stamped    it IS mapped, and not one event has arrived, ever
 *   stamped          it has fired at least once
 *
 * [removed when published: a note that named a real site or a private business detail]
 * add_to_cart and checkout_start and has never fired purchase, so Conversion
 * reads 0.00% and looks like a business result. It may equally be a purchase
 * signal that was never instrumented, and we cannot tell which — so the note
 * says what was RECORDED and stops there. "No purchase events were recorded"
 * is true; "no purchases happened" is not ours to say (`.claude/rules/voice.md`).
 *
 * Louder when the stages below it have fired, because "fires three deep and
 * stops" and "has never fired at all" are different findings and the second is
 * an install question, not a funnel one.
 */
function funnelWiringNote(wiring: {
  template: unknown;
  never_stamped_stages: string[];
  stamped_stages: string[];
}): string {
  const parts = [
    wiring.template === null
      ? 'no funnel template has been applied, so this workspace is on the default ecommerce mappings — any stage listed in unreachable_stages can never be stamped, however much traffic arrives'
      : 'a stage in unreachable_stages has no event mapping at all, so it can never be stamped — that is different from having no traffic yet',
  ];
  const never = wiring.never_stamped_stages;
  const stamped = wiring.stamped_stages;
  if (never.length > 0) {
    parts.push(
      stamped.length > 0
        ? `${never.join(', ')} ${never.length === 1 ? 'is' : 'are'} mapped and ${never.length === 1 ? 'has' : 'have'} never been stamped, not once, while ${stamped.join(', ')} ${stamped.length === 1 ? 'has' : 'have'} — this funnel fires and then stops. No events were recorded for ${never.join(', ')}; whether any occurred is not something this data can show, and the signal may simply not be instrumented on the site`
        : `nothing in this funnel has ever been stamped — no events were recorded for ${never.join(', ')} and none for anything else either, so read this as a tag that has not reported rather than as a fact about the business`,
    );
  }
  return parts.join('. ');
}

const workspacesList: McpTool = {
  name: 'cvl_workspaces_list',
  title: 'List workspaces',
  description:
    'Every workspace this credential can read, with its name, site URL, whether the tracker has ever reported from it, and which funnel stages nothing can ever stamp. Read `funnel_wiring` before reporting an empty stage: a stage with no mapping is not a stage with no traffic. events_received counts up to 100,000 and no further: when events_received_capped is true the site has at least that many. first_event_at is the first retained event to arrive. A credential reaches exactly one workspace today.',
  inputSchema: NO_ARGS,
  scopes: ['workspaces:read'],
  async run(ctx) {
    const db = await getDb();
    // `onboardingSnapshot` answers all of it in one place — name, site_url,
    // the all-time event count and the workspace's own first event. Composing
    // `getWorkspaceBundle` beside it would be two round trips for one answer
    // and a second opinion about what "this workspace" means.
    const snapshot = await db.onboardingSnapshot(ctx.workspaceId);
    if (!snapshot) {
      // The credential resolved against a workspace that no longer exists. Say
      // that, rather than returning an empty list — "you can read nothing" and
      // "the thing you can read is gone" are different answers and only one of
      // them is a bug worth reporting.
      throw new ToolFailure(
        `workspace ${ctx.workspaceId} resolved from this credential but no longer exists`,
        // Every tool refusal carries a code — docs/API.md says so, and a
        // refusal without one was the exception that made that sentence false.
        { code: 'workspace_missing' },
      );
    }
    return {
      evidence: 'measured' satisfies Evidence,
      workspaces: [
        {
          workspace_id: snapshot.workspace_id,
          name: snapshot.name,
          site_url: snapshot.site_url,
          created_at: snapshot.created_at,
          funnel_id: snapshot.funnel_id,
          // NOT "the tracker is installed and working". This is the count of
          // events ever stored for the workspace and the first one that
          // arrived — which is what we measured. The stronger claim is
          // `cvl_install_verify`'s, which CVL-188 added below.
          // [removed when published: a note that named a real site or a private business detail]
          // it ever sent); capped, the figure is a floor and says so. first_event_at: the first RETAINED event to arrive.
          events_received: snapshot.event_count,
          events_received_capped: snapshot.event_count_capped,
          ...(snapshot.event_count_capped
            ? { events_received_note: `at least ${snapshot.event_count.toLocaleString('en-US')}: counting stops there` }
            : {}),
          first_event_at: snapshot.first_event?.occurred_at ?? null,
          /**
           * CVL-280. A stage nobody has reached and a stage nothing CAN reach
           * render identically — six stages, four empty, and empty reads as
           * [removed when published: a note that named a real site or a private business detail]
           * ecommerce mappings because no template was ever applied, and on a
           * lead-gen site that leaves every `contact_click` unstamped.
           *
           * Named here rather than left for the model to infer from a funnel
           * of zeroes, because inferring it is exactly what it cannot do: the
           * zero looks the same either way.
           */
          funnel_wiring: {
            template: snapshot.funnel_wiring.template,
            unreachable_stages: snapshot.funnel_wiring.unreachable_stages,
            never_stamped_stages: snapshot.funnel_wiring.never_stamped_stages,
            stamped_stages: snapshot.funnel_wiring.stamped_stages,
            note: funnelWiringNote(snapshot.funnel_wiring),
          },
        },
      ],
    };
  },
};


/**
 * `cvl_kpi` — the same six figures the dashboard's header shows, for a window.
 *
 * IT SHARES THE ROUTE'S ARITHMETIC RATHER THAN REPEATING IT (CVL-181).
 * `buildReportScope` parses the window and the filters, `composeKpi` computes
 * the figures, and `GET /api/reports/kpi` calls both of the same two functions.
 * A second implementation here is how a product tells a dashboard and an agent
 * two different conversion rates for one window and cannot say which is right.
 *
 * THE WINDOW HANDLE IS THE POINT OF THE ARGUMENTS. Pass `from`/`to` once, keep
 * the `window.handle` that comes back, and present it on every later call: the
 * chain then reads ONE window with ONE `data_complete_through`, rather than a
 * fresh `now()` per call. That is CVL-178, and it is why a nine-call chain used
 * to span nine different windows.
 *
 * THE STATES ARE NOT DECORATION. `conversion.state: 'unmapped'` means this
 * workspace maps no event to a Purchase stage, so there IS no conversion rate —
 * not a rate of zero. `revenue.state: 'no_amount'` means purchases happened and
 * none carried a currency amount. Reporting either as 0 would be inventing a
 * number, which this server does not do.
 *
 * AND THE FIGURE HAS NO `value` KEY WHEN ITS STATE IS NOT `ok` (CVL-184). Not
 * null — absent, because a null survives `?? 0` and prints as a zero somebody
 * believes. Each figure also carries its own `previous`, `delta` and a rendered
 * `display`, so nothing downstream has to divide; `lib/composers/honesty.ts`
 * holds the closed vocabulary and where its two thresholds come from.
 */
const kpi: McpTool = {
  name: 'cvl_kpi',
  // CVL-649 S5.2: its words and arguments live in packages/tools (PUBLIC_KPI_SPEC), so Ask's loop shows the model
  // this tool, the one its door calls.
  title: PUBLIC_KPI_SPEC.title,
  description: PUBLIC_KPI_SPEC.description,
  inputSchema: PUBLIC_KPI_SPEC.inputSchema,
  scopes: ['sessions:read', 'reports:read'],
  mirrors: '/api/reports/kpi',
  // A window and two filters. Narrowing any of them narrows the answer.
  narrowWith: ['from', 'to', 'source', 'campaign'],
  async run(ctx, args) {
    // `URLSearchParams` rather than a typed options object, because that is
    // what `buildReportScope` already takes from the HTTP side. A third
    // representation of a window is a third place for it to mean something
    // slightly different.
    // CVL-863 C2: no dates, the last 30 days; all_time: true, every retained day (report-window.ts).
    const asked = reportWindowParams(args, ['window_handle', 'from', 'to', 'source', 'campaign']);
    if (!asked.ok) throw new ToolFailure(asked.error, { code: 'window_invalid' });
    const params = asked.params;

    const built = await buildReportScope(ctx.workspaceId, params);
    if (built.ok && asked.defaulted) built.scope.window.default = 'last_30_days';
    if (!built.ok) {
      // A tool error, not a protocol error: the model is the only party that
      // can act on "your handle expired, ask for a fresh window", and the text
      // says exactly that rather than a code.
      // CVL-185. The corrected call, not prose about what went wrong: the
      // model can send `example_request` verbatim and `295` proves it works.
      throw new ToolFailure(
        built.kind === 'window_handle'
          ? `${built.error} — that window handle is not usable. Call again with from and to (ISO 8601) and keep the new window.handle.`
          : built.error,
        {
          // `buildReportScope`'s window_handle branch already returns
          // `window_handle_${reason}` (report-scope.ts:168) — the exact three
          // strings docs/API.md publishes for the HTTP door — so that one is
          // reused rather than renamed. The OTHER branch is `parseWindow`'s
          // prose ("from must be an ISO8601 timestamp"), which is a sentence
          // and not a code; it gets `window_invalid` and the sentence stays in
          // the text where a reader wants it.
          code: built.kind === 'window_handle' ? built.error : built.kind === 'source' ? `unknown_${built.filter}` : 'window_invalid',
          ...(built.kind === 'source' ? { valid: built.valid } : {}),
          example_request: { name: 'cvl_kpi', arguments: exampleWindow() },
        },
      );
    }

    const db = await getDb();
    let report: Awaited<ReturnType<typeof composeKpi>>;
    try {
      report = await composeKpi(db, built.scope);
    } catch (err) {
      // CVL-388 S6-1: too big to count in time is a refusal with a way out, never a 500.
      if (err instanceof KpiWindowTooLarge) {
        throw new ToolFailure(err.message, { code: err.code, example_request: { name: 'cvl_kpi', arguments: exampleWindow() } });
      }
      throw err;
    }

    // CVL-179, on this door too. Figures only, and a write failure never fails
    // the read — `writeReceipt` fails open and `receipt_id` is simply absent
    // rather than a placeholder. The operation names the door: the same
    // figures reached through two of them are two things that happened.
    const receiptId = await writeReceipt(db.rawDriver(), {
      workspaceId: built.scope.workspaceId,
      scopes: kpi.scopes,
      operation: 'tools/call cvl_kpi',
      // The window the figures were COUNTED over — clamped to the attribution
      // start when a filter reached back past it (backlog 48).
      // previous_window too: a sentence may name the comparison window the
      // answer carried ("against 28 Sep – 4 Oct"), and cvl_check_claim reads it.
      query: { window: report.window, filters: built.scope.filters, previous_window: report.previous_window },
      figures: kpiReceiptFigures(report),
    });

    return {
      evidence: 'measured' satisfies Evidence,
      ...report,
      ...(receiptId ? { receipt_id: receiptId, receipt_url: `/api/r/${receiptId}` } : {}),
    };
  },
};

/**
 * `cvl_install_verify` — is the tag working, and if not, WHICH not.
 *
 * The one tool here whose answer is not a number. `cvl_workspaces_list`
 * deliberately returns `events_received` and refuses to call it an install (see
 * its comment); this is the tool that comment defers to.
 *
 * IT RETURNS A REASON BECAUSE A BOOLEAN CANNOT SEPARATE THE CASES. Nobody has
 * opened the site, every visit so far was a crawler, and the tag went into one
 * template instead of the shared head are three different next actions, and an
 * agent handed `{installed: false}` performs the same wrong one for all three:
 * it re-pastes a tag that was already correct.
 *
 * `installed` is TRUE for a bot-filtered site. The derivation and the sentence
 * that says so live in `install-verify.ts`; the reason they are not in this
 * file is that this one is a catalogue.
 */
const installVerify: McpTool = {
  name: 'cvl_install_verify',
  title: 'Is the Convertlyft tag working on this site?',
  description:
    'Whether this workspace’s tag has ever run, and when it is not reporting, which of the diagnosable reasons applies — nothing seen at all, only crawler traffic (which means the tag WORKS), or events from a single page path. Read `reason` and `detail`, not just `installed`: a bot-filtered site is installed. counts.real_visits is visits (sessions); counts.real_events is events. `replays` says whether visits are being recorded. Pass verbose: true for the reasons this build cannot derive, so four reasons are never mistaken for all of them.',
  inputSchema: {
    type: 'object',
    properties: {
      verbose: { type: 'boolean', description: 'true adds reasons_not_derivable — the same two entries on every call, so they are left out by default.' },
    },
  },
  // Same gate as the builder resources, and the same reason: this answers
  // "which site am I and is it reporting", which is what `workspaces:read`
  // means on this server.
  scopes: ['workspaces:read'],
  async run(ctx, args) {
    return verifyInstall(ctx.workspaceId, args.verbose === true);
  },
};

/**
 * `cvl_funnels_list` — the ids the funnel reports require, from the credential
 * that will use them.
 *
 * THE MISSING PRODUCER, on the agent door this time. `funnel_id` is required
 * by `/api/funnel-report`, `/api/funnel-report/drilldown` and
 * `/api/funnels/{id}/public-token`, and no credential-reachable producer of one
 * existed until seam 1 added the route. The only way to learn an id was to open
 * the dashboard — which is the exact property this epic exists to remove: an
 * agent holding a valid token could reach three funnel endpoints and had
 * nothing to call them with.
 *
 * IT SHARES THE ROUTE'S SHAPING RATHER THAN REPEATING IT (CVL-181).
 * `composeFunnels` caps, counts the stages and computes `truncated`, and
 * `GET /api/funnels` calls that same function. A second implementation here is
 * how one product tells a dashboard and an agent two different funnel lists and
 * cannot say which is right. `mirrors` is declared, so `361` compares the two
 * doors per call rather than trusting that sentence.
 *
 * NO ARGUMENTS, and that is a safety property rather than a simplification. The
 * workspace comes from the CREDENTIAL, so there is no `workspace_id` to point
 * at another tenant — the same reason the route needs no ownership check of its
 * own.
 *
 * `reports:read`, matching the route exactly. Listing funnel names is the same
 * class of read as the reports they key; the route already made that call, and
 * a second answer here would be a second declaration to keep in step.
 *
 * NO `narrowWith`: it takes no arguments, so there is nothing to narrow with,
 * and the over-budget refusal falls back to `fields`, which every tool has.
 *
 * No `keepFields` (MCP/API backlog item 2): `fields` is a real projection,
 * so a caller that wants `total` and `truncated` names them.
 */
const funnelsList: McpTool = {
  name: 'cvl_funnels_list',
  title: 'Which funnels does this workspace have?',
  description:
    'The funnels this credential may read — id, name, created_at, kind, and how many stages each one has. default_funnel is the main funnel set up for the site type (the one the Funnels page opens on; null until the site has a type and sends a result). needs_fixing on a funnel names the events it uses that this site has never sent, with the reason in words: such a funnel can never count anyone, so do not read its zero as a result. The id is what the funnel reports require, and this is the only credential-reachable way to learn one, so call this before any funnel report rather than guessing an id. `total` is the true count and `truncated` says whether the list was capped, so a cut list can never be mistaken for a whole one.',
  inputSchema: NO_ARGS,
  scopes: ['reports:read'],
  mirrors: '/api/funnels',
  async run(ctx) {
    // `measured`: every field here is read from the workspace's own rows —
    // the ids, the names, the stage counts and the true `total`. Nothing on
    // this payload is derived from a model or an index.
    //
    // NO RECEIPT, for the reason `cvl_explain` gives: `writeReceipt` records
    // the FIGURES an operation returned, and a list of ids is not a figure a
    // later claim could be checked against.
    return { evidence: 'measured' satisfies Evidence, ...(await composeFunnels(await getDb(), ctx.workspaceId)) };
  },
};

/**
 * `cvl_issue_detail` — one error, in full, by its fingerprint.
 *
 * THE CATALOGUE HAD NO WAY TO ASK ABOUT ONE ERROR. The two routes that name a
 * fingerprint are a `PATCH` (mark resolved) and a `POST`; both are writes, and
 * neither answers "what is this thing". So an agent could learn a fingerprint
 * and had nothing to read it with — the same missing-producer shape
 * `cvl_funnels_list` fixes for funnels, one door along.
 *
 * IT COMPOSES THE ERRORS REPORT (CVL-181). `composeErrors` computes the
 * crash-free rate, the `site_wide` rule, the status derivation and the
 * symbolicated frames, and `GET /api/reports/errors` calls that same function.
 * Selecting one row out of it is the whole of this tool — the alternative was
 * repeating four derivations here and discovering they had drifted the first
 * time anyone edited one.
 *
 * NO `mirrors`, and that is an answer rather than an omission: the HTTP door
 * has no per-fingerprint READ to compare against, so declaring a twin would
 * point `361` at a handler that does not exist. `cvl_explain` leaves it out for
 * the same reason and says so.
 *
 * AN UNKNOWN FINGERPRINT IS A REFUSAL WITH A CODE, NEVER AN EMPTY SUCCESS.
 * That is CVL-182's own criterion, and it is the half worth defending: a tool
 * answering `{issue: null}` would let a model tell an owner an error does not
 * exist when what really happened is that it asked the wrong window. So the
 * refusal carries `issue_not_found`, the window it searched, AND how many
 * issues that window did hold — the count is the difference between "no such
 * error" and "widen your window", and only one of those is worth saying.
 */
/** CVL-388 S20: an issue_groups row's lane and "How sure are we", as the API names them. */
const laneFields = (g: { kind: ErrorKind; owner: ErrorOwner; owner_source: string; status: string; has_stack: boolean | null }) => {
  const facts = { owner: g.owner, status: g.status, ownerSource: g.owner_source, kind: g.kind, hasStack: g.has_stack };
  return { lane: PUBLIC_LANE[laneOf(facts)], how_sure: howSure(facts) };
};

const joinedInto = (driver: PgDriver, ws: string, fingerprint: string) => driver.query<{ fingerprint: string; auto: boolean }>(
  `select s.fingerprint, exists (select 1 from issue_activity a where a.workspace_id = $1 and a.fingerprint = s.fingerprint
      and a.kind = 'merge' and a.actor = 'system') as auto
     from issue_groups s where s.workspace_id = $1 and s.merged_into = $2 order by s.first_seen, s.fingerprint`, [ws, fingerprint]);
const VERDICT_STATE: Record<string, string> = { quiet: 'watching', stayed_fixed: 'stayed_fixed', came_back: 'came_back', seen_after_merge: 'seen_after_merge' };
const verdictFields = (v: IssueVerdict | null) => (v === null ? null : {
  // `word`: the owner's word for it, the Errors room's and the to-do list's (Fixed — checking, Confirmed fixed, Came back).
  state: VERDICT_STATE[v.state] ?? v.state, word: VERDICT_WORDS[v.state], marked_at: v.markedAt, visits_since_fix: v.visits, seen_since_fix: v.seen,
  expected_at_old_rate: v.expected, evidence: 'modelled' as const, needed: v.needed,
});

const issueDetail: McpTool = {
  name: 'cvl_issue_detail',
  title: 'One error, in full',
  description:
    'Everything known about one error, by fingerprint: title, culprit, level, whether it is site-wide, how many people hit it, first and last seen, its status, and a symbolicated stack with a fix instruction. Fingerprints come from the errors report. An unknown fingerprint is refused with code issue_not_found and tells you how many issues the window did hold — an error outside your window is not an error that does not exist.',
  inputSchema: {
    type: 'object',
    properties: {
      fingerprint: {
        type: 'string',
        description: 'The issue fingerprint, exactly as the errors report gave it.',
      },
      window_handle: {
        type: 'string',
        description:
          'The handle from an earlier call in this chain. Present it and you get that call’s exact window back. Takes precedence over from/to.',
      },
      from: {
        type: 'string',
        // CVL-193. "ISO 8601" alone reads as permission to send `2026-01-01`,
        // and the eval watched a model do exactly that and spend a round-trip
        // on the 400. A date is a valid ISO 8601 date and not a valid
        // timestamp, so the description names the shape instead of the family.
        description:
          'Start of the window, as a full ISO 8601 TIMESTAMP: 2026-01-01T00:00:00Z. A date alone (2026-01-01) means the start of that day, UTC. ' + NO_DATES_WORDS,
      },
      to: {
        type: 'string',
        description:
          'End of the window, same full-timestamp shape: 2026-01-10T23:59:59Z. A date alone means the end of that day, UTC. Omit for now.',
      },
      all_time: ALL_TIME_PROPERTY,
    },
    required: ['fingerprint'],
  },
  // Exactly what `GET /api/reports/errors` demands, because it is the same
  // read. A second answer to "what may see an error" is a second thing to keep
  // in step.
  scopes: ['issues:read', 'sessions:read'],
  narrowWith: ['from', 'to'],
  // NO `keepFields`, and it is worth saying why rather than leaving it blank.
  // The field is for keys the NEXT call needs, and nothing on this door takes a
  // fingerprint — the two routes that do are writes on the other one. The first
  // version of this tool declared `['fingerprint', 'status']`, which are not
  // top-level keys at all (they live under `issue`), and `371` caught it
  // immediately: "declares keepFields 'fingerprint' and does not return it".
  // A declaration that is merely nice to have is the rotted declaration that
  // guard exists to stop.
  async run(ctx, args) {
    const fingerprint = typeof args.fingerprint === 'string' ? args.fingerprint.trim() : '';
    if (fingerprint === '') {
      throw new ToolFailure('fingerprint is required — take one from the errors report.', {
        code: 'fingerprint_required',
      });
    }

    // CVL-863 C2: no dates, the last 30 days; all_time: true, every retained day (report-window.ts).
    const asked = reportWindowParams(args, ['window_handle', 'from', 'to']);
    if (!asked.ok) throw new ToolFailure(asked.error, { code: 'window_invalid' });
    const params = asked.params;
    const built = await buildReportScope(ctx.workspaceId, params);
    if (built.ok && asked.defaulted) built.scope.window.default = 'last_30_days';
    if (!built.ok) {
      throw new ToolFailure(
        built.kind === 'window_handle'
          ? `${built.error} — that window handle is not usable. Call again with from and to (ISO 8601) and keep the new window.handle.`
          : built.error,
        {
          code: built.kind === 'window_handle' ? built.error : built.kind === 'source' ? `unknown_${built.filter}` : 'window_invalid',
          ...(built.kind === 'source' ? { valid: built.valid } : {}),
          example_request: { name: 'cvl_issue_detail', arguments: { fingerprint, ...exampleWindow() } },
        },
      );
    }

    const db = await getDb();
    const report = await composeErrors(db, built.scope);
    // Errors room Task 15, Ruling R9: the stored classifier and lifecycle columns for THIS issue. The
    // report above already leaves out set-aside groups and own visits (`errors.ts`), so a set-aside
    // issue asked for by name is refused as set aside — not as missing, and not as the site's problem.
    const [stored] = await db.rawDriver().query<{ kind: ErrorKind; owner: ErrorOwner; owner_source: string; status: string; has_stack: boolean | null; substatus: string | null }>(
      'SELECT kind, owner, owner_source, status, has_stack, substatus FROM issue_groups WHERE workspace_id = $1 AND fingerprint = $2',
      [ctx.workspaceId, fingerprint],
    );
    const issue = report.issues.find((row) => row.fingerprint === fingerprint);
    if (!issue && stored && isSetAsideIssue(stored)) {
      throw new ToolFailure(
        'that error is not a problem — Convertlyft’s own code, a browser or its extensions, the network, or one the owner marked not a problem — so it is not one of the site’s problems and the errors report leaves it out. cvl_error_brief reads it by name if it is needed.',
        { code: 'issue_set_aside', fingerprint, owner: stored.owner, status: stored.status },
      );
    }
    if (!issue) {
      // Backlog 56: say which window was searched — "this window" read as one
      // the caller had given when none was.
      // CVL-863 C2: no dates is now the last 30 days, said as such; all_time is the whole retained history.
      const allTime = args.all_time === true;
      const searched = asked.defaulted
        ? 'in the last 30 days (no dates were given, so the default)'
        : allTime ? 'in the whole retained history of this workspace (all_time)' : `between ${built.scope.window.from ?? 'the first event'} and ${built.scope.window.to}`;
      throw new ToolFailure(
        `no issue with that fingerprint ${searched}. That range held ${report.issues.length} issue(s) — ${allTime ? 'take a fingerprint from the errors report' : asked.defaulted ? 'widen it with from and to, or all_time: true for every retained day, or take a fingerprint from the errors report' : 'widen it with from and to, or take a fingerprint from the errors report for this window'}.`,
        {
          code: 'issue_not_found',
          fingerprint,
          window: built.scope.window,
          issues_in_window: report.issues.length,
        },
      );
    }

    // Story 11 (MCP usability): a file that failed to load is said as one, with the page and browser of
    // its latest occurrence — its event carries neither, its visit's page view does (`latestPlace`).
    const place = stored?.kind === 'resource' ? await latestPlace(db.rawDriver(), ctx.workspaceId, fingerprint, issue.last_seen) : null;
    const fixInstruction = stored?.kind === 'resource'
      ? issueFixInstruction({ ...issue, kind: 'resource', path: issue.path ?? place?.page ?? null, browser: place?.browser ?? null })
      : issue.fix_instruction;

    return {
      evidence: 'measured' satisfies Evidence,
      window: report.window,
      // `status` is the stored lifecycle status (new, ongoing, escalating, regressed, resolved), not the
      // report's older new/open/resolved derivation, which `GET /api/reports/errors` keeps for its page.
      // Final review, item 7: who placed the owner — Jev's placement is an estimate, and says so.
      issue: {
        ...issue, fix_instruction: fixInstruction, kind: stored?.kind ?? null, owner: stored?.owner ?? null, ...ownerSourceFields(stored?.owner_source),
        status: stored?.status ?? issue.status,
        // CVL-388 S20: the room's lane and "How sure are we" (error-lane.ts).
        ...(stored ? laneFields(stored) : { lane: null, how_sure: null }),
        // CVL-388 S20-3: reports joined into it (auto = we joined them; the owner can separate them in the room),
        // and a fix on the clock: watching (visits since the fix, times seen), stayed fixed or came back.
        joined: await joinedInto(db.rawDriver(), ctx.workspaceId, fingerprint),
        fix_verdict: verdictFields(await fixVerdictFor(db.rawDriver(), ctx.workspaceId, fingerprint, new Date())),
        // CVL-388 S20-4: how a closed error closed — a fix that held, or quiet on enough visits since (no fix).
        closed_as: stored?.status !== 'resolved' ? null : stored.substatus === 'quiet' ? 'went_quiet' : stored.substatus === 'stayed_fixed' ? 'stayed_fixed' : 'closed',
      },
    };
  },
};

/**
 * `cvl_explain` — how a figure on the KPI header is defined, over which
 * population, and when it is withheld.
 *
 * The design record's affordance E. "How is conversion defined here?" is the
 * second question every human asks, and a model with no answer guesses one — a
 * guessed methodology turns a correct number into a wrong answer, and it reads
 * as authoritative because the figure beside it is right.
 *
 * IT ANSWERS FROM THE SAME ROW THE FIGURE WAS COMPUTED FROM. `kpiTotals` is
 * one query returning one row, and `composeKpi` derives every KPI figure from
 * it; `explainKpi` names the FIELDS of that row rather than describing them,
 * for the same scope. So "the same denominator the figure actually used" is
 * structural here, not a promise — see `kpi-explain.ts` for the one part that
 * is necessarily prose and can drift.
 *
 * NO `mirrors`, like `cvl_whoami`. The design names an `api.explain` route;
 * `apps/web/app/api/**` is not this lane's, and `361-composer-parity` is
 * per-tool over the tools that declare a twin, so an MCP-only tool joins the
 * catalogue without joining a parity suite it has no counterpart in.
 *
 * NO RECEIPT. `writeReceipt` records the FIGURES an operation returned
 * (CVL-179) and this one returns none — a receipt over an empty figure set
 * would be a row asserting that nothing was measured.
 *
 * SAME SCOPES AS `cvl_kpi`, BY REFERENCE. The design says "same scope as the
 * figure", and `kpi.scopes` is that scope. Copying the two strings would be a
 * second declaration to keep in step.
 */
const explain: McpTool = {
  name: 'cvl_explain',
  title: 'How is this figure defined?',
  description:
    'The methodology behind one figure on the KPI header: its definition, the population it was computed over (denominator, numerator and row count), the filters in force, the condition that decides when it is withheld rather than shown, and the attribution epoch before which campaign-filtered counts are undercounted. It returns no figure value — call cvl_kpi for that, and present the same window.handle here so the explanation describes the numbers you already have. Repeat any source or campaign you passed to cvl_kpi: the handle carries the window, not the filters, so without them this describes the unfiltered population and says so in `filters`.',
  inputSchema: {
    type: 'object',
    properties: {
      figure: {
        type: 'string',
        enum: Object.keys(KPI_FIGURES),
        description: `One figure to explain: ${Object.keys(KPI_FIGURES).join(', ')}. Omit it and every figure on the header comes back.`,
      },
      verbose: {
        type: 'boolean',
        description: 'true adds each figure’s definition, when it is withheld, and why a row count is missing — the same prose on every call, so it is left out by default.',
      },
      window_handle: {
        type: 'string',
        description: 'The handle from the cvl_kpi call whose figure you are asking about.',
      },
      from: {
        type: 'string',
        // CVL-193. "ISO 8601" alone reads as permission to send `2026-01-01`,
        // and the eval watched a model do exactly that and spend a round-trip
        // on the 400. A date is a valid ISO 8601 date and not a valid
        // timestamp, so the description names the shape instead of the family.
        description:
          'Start of the window, as a full ISO 8601 TIMESTAMP: 2026-01-01T00:00:00Z. A date alone (2026-01-01) means the start of that day, UTC. ' + NO_DATES_WORDS,
      },
      to: {
        type: 'string',
        description:
          'End of the window, same full-timestamp shape: 2026-01-10T23:59:59Z. A date alone means the end of that day, UTC. Omit for now.',
      },
      all_time: ALL_TIME_PROPERTY,
      source: { type: 'string', description: 'Restrict to one utm_source a visit carried, e.g. google. A source no visit carried is refused with the ones that did; a channel such as paid is not a source.' },
      campaign: { type: 'string', description: 'Restrict to one campaign.' },
    },
  },
  scopes: kpi.scopes,
  // Plus `figure`, which is the sharpest narrowing this tool has: one figure
  // instead of the whole header.
  narrowWith: ['figure', 'from', 'to', 'source', 'campaign'],
  async run(ctx, args) {
    // Absent means "the whole header". Present and unknown is a refusal that
    // NAMES what it does explain — "unknown figure" alone sends the model back
    // to guessing, which is the failure this tool exists for.
    const figure = typeof args.figure === 'string' && args.figure !== '' ? args.figure : undefined;
    if (figure !== undefined && !(figure in KPI_FIGURES)) {
      throw new ToolFailure(
        `no figure named ${JSON.stringify(figure)} on this header. It explains: ${Object.keys(KPI_FIGURES).join(', ')}.`,
        {
          // CVL-185. A NEW code, and the only one this ticket adds: no existing
          // vocabulary covers "that figure is not on this header", and
          // `missing_scope` or a window code would be a lie about the cause.
          // Documented in docs/API.md §7 with the rest of them.
          code: 'unknown_figure',
          figures: Object.keys(KPI_FIGURES),
          // Omitting `figure` is legal and explains all of them, so the
          // corrected call is the one that always answers.
          example_request: { name: 'cvl_explain', arguments: {} },
        },
      );
    }

    // CVL-863 C2: no dates, the last 30 days; all_time: true, every retained day (report-window.ts).
    const asked = reportWindowParams(args, ['window_handle', 'from', 'to', 'source', 'campaign']);
    if (!asked.ok) throw new ToolFailure(asked.error, { code: 'window_invalid' });
    const params = asked.params;

    const built = await buildReportScope(ctx.workspaceId, params);
    if (built.ok && asked.defaulted) built.scope.window.default = 'last_30_days';
    if (!built.ok) {
      throw new ToolFailure(
        built.kind === 'window_handle'
          ? `${built.error} — that window handle is not usable. Call cvl_kpi again with from and to (ISO 8601) and present the new window.handle here.`
          : built.error,
        {
          code: built.kind === 'window_handle' ? built.error : built.kind === 'source' ? `unknown_${built.filter}` : 'window_invalid',
          ...(built.kind === 'source' ? { valid: built.valid } : {}),
          example_request: { name: 'cvl_explain', arguments: { figure, ...exampleWindow() } },
        },
      );
    }

    const db = await getDb();
    // The same read `composeKpi` makes for the same scope, so the populations
    // reported below are the ones the figure was computed from.
    const totals = await db.kpiTotals(built.scope.workspaceId, built.scope.purchaseStageId, built.scope.opts);
    return explainKpi(totals, built.scope, await db.attributionSince(), figure, args.verbose === true);
  },
};

/**
 * A tool refusing on its own terms. The transport turns this into an MCP tool
 * error the model can read, never a JSON-RPC protocol error the client eats.
 *
 * CVL-185: `detail` is the structured half — `{code, example_request, ...}` —
 * carried alongside the prose rather than instead of it. `example_request`
 * stays optional: a refusal with no corrected call to offer says so by having
 * none, which is a different claim from offering one that does not work.
 *
 * CVL-185 ROUND 2 — `code` IS REQUIRED, AND THAT IS THE FIX. It was optional,
 * and thirteen of the twenty-five throws in this file left it out, so three
 * refusals reached production as an English sentence with no
 * `structuredContent` at all: `cvl_check_claim` with no receipts, and
 * `cvl_recall` with a bad `kind`. That is the same defect the round-1 critic
 * failed this seam for, one layer down — and the guard added to prevent it
 * exercised two of the seventeen tools, so it could not see them.
 *
 * A required field makes the fourteenth impossible instead of unlikely: the
 * compiler now refuses a refusal that cannot be branched on, which is a check
 * that runs before any test does.
 */
export class ToolFailure extends Error {
  constructor(
    message: string,
    readonly detail: { code: string } & Record<string, unknown>,
  ) {
    super(message);
  }
}

/**
 * CVL-401 B13 — the refusal names the way to evidence rather than a bare "not found". Since CVL-469 B13 a free scan
 * (no receipt) is evidence by its scan_id, so the remedy names scan_ids (CVL-755: it said "cannot be certified").
 */
/** CVL-469 B13: free scans one check may read (each is a crawler read). */
const MAX_SCAN_EVIDENCE = 5;
const NO_RECEIPT_REMEDY =
  'A public, no-account scan (cvl_public_seo_scan, cvl_public_agent_readiness) is certified by its scan_id: pass it in scan_ids. To certify a site audit\u2019s figures, sign in and crawl the site in a workspace (cvl_crawl_start or cvl_run_crawl, then read it with cvl_seo_audit, whose answer carries a receipt_id).';

/** CVL-846 S25 (0589): one row per result, counts and codes only; a failed insert is logged and the verdict still goes back. */
async function recordCheck(driver: PgDriver, workspaceId: string, verdict: CheckVerdictCounts, mode: 'receipts' | 'site', evidence: number): Promise<void> {
  if (!workspaceId) return;
  try {
    await recordAgentClaimCheck(driver, workspaceId, agentClaimCheckRow(verdict, { mode, evidence }));
  } catch (error) {
    console.error(`cvl_check_claim: the check was not recorded: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/**
 * `cvl_check_claim` — CVL-186, the moat. The agent submits the sentence it is
 * about to say plus the receipts it was handed, and the server certifies or
 * refuses it. `CLAUDE.md`'s law — numbers come from scripts, the model narrates
 * — exposed as an API to a stranger's model.
 *
 * THE MATCHING IS A PURE FUNCTION AND LIVES IN `check-claim.ts`. This wrapper
 * does authorization and nothing else, which is what keeps the ten-row decision
 * table testable without a database.
 *
 * SCOPES: `[]`, and that is deliberate — the design record says this tool
 * "needs only authentication". **But the receipts it reads are not free.**
 * `corrected_sentence` substitutes the receipt's own figure into the returned
 * sentence, so a credential that could submit any receipt id would have a
 * read oracle for figures its scopes do not cover. So every submitted receipt
 * is gated exactly as `GET /api/r/{id}` gates one: the caller must be on the
 * receipt's workspace AND hold every scope the receipt's figures required at
 * write time. The tool needs no new scope; the receipts still need theirs.
 *
 * ROW 10 OF THE TABLE — an unknown or cross-workspace `receipt_id` is a 404,
 * never `ok` and never `fail`. Unknown, wrong-workspace, wrong-scope and
 * malformed all refuse with the SAME message, for the same reason the receipt
 * route does: a receipt id is not an existence oracle. One foreign id refuses
 * the whole call, so a mixed array cannot be used to probe.
 */
const checkClaimTool: McpTool = {
  name: 'cvl_check_claim',
  title: 'Check a claim against its receipts',
  description:
    'Submit the sentence you are about to say plus the evidence ids (receipt_ids) of the data you were given. Returns ok, or the exact span no evidence supports for the figure your sentence names, and a corrected sentence. A numeral is checked against the figure you NAME, so "Visitors were 41" is refused when visitors are 45 and 41 is the visit count — a real number on the wrong figure is the failure this catches, not just an invented one. A rate needs its denominator ("3.2% of 1,200 visits"), and a date or period you state ("last month", "October 10") is checked against the window of the evidence. A refusal names rule_code and rule_text, and a corrected_sentence when one can be built from the evidence. Submit a whole paragraph in one call: each sentence is checked, `sentences` carries every result, and the top level is the first refusal. Deterministic — no model reads your sentence. ' +
    'For page copy (a draft, a page’s text), add against: "site": each sentence is checked against the site’s own crawled pages (home, pricing, product, features, how it works, and any pages you name) and the owner’s site context; receipt_ids are then optional. A sentence passes when the site says it, or when the evidence you submit (receipt_ids) backs it; otherwise rule_code not_on_site, with the reason. source_pages names the pages read. It checks figures, prices, times, guarantees, superlatives, credentials and names; a claim with none of these passes unread (limit says so).',
  inputSchema: {
    type: 'object',
    properties: {
      sentence: { type: 'string', description: 'The sentence you are about to say, verbatim — or the whole paragraph, checked a sentence at a time.' },
      receipt_ids: {
        type: 'array',
        items: { type: 'string' },
        description:
          'The evidence id of every answer whose figures the sentence draws on. A numeral passes if it is present in at least one of them UNDER THE FIGURE THE SENTENCE NAMES — so name the figure ("Visitors were 45", not "The number was 45"), because a real number attached to the wrong figure is refused, and a numeral in a sentence naming no figure cannot be checked at all.',
      },
      // CVL-469 B13: a free scan's figures as evidence; the scan id is that scan's capability already.
      scan_ids: {
        type: 'array',
        items: { type: 'string' },
        maxItems: MAX_SCAN_EVIDENCE,
        description: 'The scan_id of every free scan (cvl_public_seo_scan, cvl_public_agent_readiness) whose figures the sentence draws on, beside or instead of receipt_ids. Its figures are the finished scan\u2019s result, as cvl_public_seo_scan_result and cvl_public_agent_readiness return it (evidence: indexed); a scan still running, stopped or unknown is refused like an unknown id in receipt_ids (receipt_not_found).',
      },
      // CVL-446 W1 (owner decision A): page copy against the site's own crawled pages.
      against: { type: 'string', enum: ['site'], description: 'site: check page copy against the site’s own crawled pages and site context. receipt_ids become optional.' },
      pages: { type: 'array', items: { type: 'string', maxLength: 300 }, maxItems: EXTRA_PAGES_MAX, description: 'With against: "site": more of the site’s pages to read (paths like /dpa or full addresses on the site), beside the home and key pages.' },
    },
    required: ['sentence'],
  },
  scopes: [],
  async run(ctx, args) {
    const sentence = typeof args.sentence === 'string' ? args.sentence : '';
    // CVL-547 (review of #1895): an id named twice is read once; the same evidence twice changes no verdict, only the cost.
    // An id is a uuid, read in any case (round 2), so it is lower-cased first.
    const ids = Array.isArray(args.receipt_ids) ? [...new Set(args.receipt_ids.map((x: unknown) => (typeof x === 'string' ? x.toLowerCase() : x)))] : [];
    const againstSite = args.against === 'site';
    if (!sentence.trim()) throw new ToolFailure('sentence is required and must not be empty', { code: 'sentence_required' });
    // CVL-525 (review of #1691): the check reads every numeral against every figure; a paragraph is checked whole up to
    // [removed when published: a note that named a real site or a private business detail]
    if (sentence.length > 20_000) throw new ToolFailure(`sentence is ${sentence.length} characters; send at most 20,000 at a time (a paragraph in parts).`, { code: 'sentence_too_long' });
    // CVL-469 B13: the free scans' ids, as written (a scan id is not a uuid), each read once.
    const scanIds = Array.isArray(args.scan_ids) ? [...new Set(args.scan_ids)].slice(0, MAX_SCAN_EVIDENCE) : [];
    if (!ids.length && !scanIds.length && !againstSite) throw new ToolFailure(`receipt_ids or scan_ids must name at least one evidence id. ${NO_RECEIPT_REMEDY}`, { code: 'receipt_ids_required', remedy: NO_RECEIPT_REMEDY });

    const db = await getDb();
    const driver = db.rawDriver();
    const receipts: ClaimReceipt[] = [];
    for (const raw of ids) {
      // Identical refusal for every reason — see the header. `isUuid` first so
      // a malformed id costs no query and still answers the same way.
      const id = typeof raw === 'string' ? raw : '';
      const meta = isUuid(id) ? await findReceiptMeta(driver, id) : null;
      const readable =
        meta !== null &&
        meta.scopes.length > 0 &&
        meta.workspaceId === ctx.workspaceId &&
        meta.scopes.every((s) => ctx.scopes.includes(s));
      const row = readable ? await getReceipt(driver, id) : null;
      // ONE code for every reason, matching the one sentence above it: malformed,
      // unknown, other-workspace and unreadable all answer the same, so a receipt
      // id is not an existence oracle. A code per reason would leak what the
      // prose deliberately does not.
      if (!row) throw new ToolFailure(`evidence id not found: ${id}. ${NO_RECEIPT_REMEDY}`, { code: 'receipt_not_found', remedy: NO_RECEIPT_REMEDY });
      receipts.push({ id: row.id, figures: row.figures, query: row.query });
    }
    // CVL-469 B13: the same one refusal for a scan id that is malformed, unknown, expired, stopped or still running.
    const env = scanIds.length ? await spiderEnv() : undefined;
    for (const raw of scanIds) {
      const id = typeof raw === 'string' ? raw : '';
      const scan = id ? await scanEvidence(driver, id, { env }) : null;
      if (!scan) throw new ToolFailure(`evidence id not found: ${id}. ${NO_RECEIPT_REMEDY}`, { code: 'receipt_not_found', remedy: NO_RECEIPT_REMEDY });
      receipts.push(scan);
    }
    // A crawl's figures are indexed, and so is the answer whenever one is evidence (review of #1986: a receipt beside it
    // is no proof that the figure a numeral matched was a counted one, and an seo_audit receipt is a crawl's too).
    const evidence: Evidence = scanIds.length ? 'indexed' : 'measured';

    if (againstSite) {
      // Review 5 of #1448: copy mode reads the site's pages, and a refusal can quote one (closest_site_sentence), so it
      // needs what cvl_page_content needs.
      if (!holdsScope(ctx.scopes, 'reports:read')) {
        throw new ToolFailure('against: "site" reads the site’s crawled pages, which needs the reports:read permission this connection does not have.', { code: 'insufficient_scope', missing_scope: ['reports:read'] });
      }
      const pages = Array.isArray(args.pages) ? args.pages.filter((p): p is string => typeof p === 'string') : [];
      let source;
      try {
        source = await siteSource(driver, ctx.workspaceId, pages, { env: await spiderEnv() });
      } catch (error) {
        if (!(error instanceof SiteSourceUnavailable)) throw error;
        throw new ToolFailure('The site’s crawled pages could not be read just now, so the copy was not checked. Try again in a minute.', { code: 'spider_unavailable' });
      }
      if (!source) {
        throw new ToolFailure('This site has never been crawled, so there are no pages to check the copy against. Run cvl_run_crawl first; it takes a few minutes.', { code: 'never_crawled' });
      }
      const copy = checkCopy(sentence, source.parts, receipts);
      await recordCheck(driver, ctx.workspaceId, copy, 'site', receipts.length);
      return {
        evidence: 'indexed' satisfies Evidence,
        ...copy,
        against: 'site', source_pages: source.pages, run_id: source.runId, limit: COPY_LIMIT,
        receipt_ids: receipts.map((r) => r.id),
      };
    }
    // CVL-446 W1: `sentences` on every answer, one sentence or many.
    const verdict = checkParagraph(sentence, receipts);
    await recordCheck(driver, ctx.workspaceId, verdict, 'receipts', receipts.length);
    const fromScans = new Set(scanIds);
    return {
      evidence,
      ...verdict,
      receipt_ids: receipts.filter((r) => !fromScans.has(r.id)).map((r) => r.id),
      ...(scanIds.length ? { scan_ids: receipts.filter((r) => fromScans.has(r.id)).map((r) => r.id) } : {}),
    };
  },
};

/**
 * CVL-191 / S19 — the write trio. `preview` → `apply` → `undo`, and the loop
 * an agent shipping a deploy actually needs: mark it, then read the impact
 * with the tools above.
 *
 * ALL THREE HOLD `changes:write`, INCLUDING THE PREVIEW. A preview mutates
 * nothing, so the honest question is who it is FOR — and it is for the
 * credential that is about to apply. Handing a read-only credential a
 * rehearsal of a write it can never perform would advertise a capability the
 * next call refuses, which is the "ask the human" dead end `cvl_whoami` was
 * added to end.
 *
 * NONE OF THEM CARRY `mirrors`. `POST /api/changes` writes a marker too, but
 * it is a different thing: session-only (`authorizeSessionWorkspace`, owner
 * role, same-origin), unqueued, and with no undo. A parity assertion between
 * them would be asserting that two deliberately different paths agree.
 */
const changePreview: McpTool = {
  name: 'cvl_change_preview',
  title: 'Preview a change marker',
  description:
    'Show exactly what cvl_change_apply would write, and the undo it would hand back, without writing anything. Nothing is queued and nothing is stored by this call. Returns the preview_token cvl_change_apply needs for this same change (valid 30 minutes).',
  inputSchema: {
    type: 'object',
    properties: {
      note: { type: 'string', description: 'What you changed, in your own words. Optional.' },
      marked_at: {
        type: 'string',
        description: 'When the change went live, ISO 8601. Defaults to now. May not be in the future.',
      },
    },
  },
  // #85: a preview writes nothing, so it is a read. changes:write still covers it (scopes.ts IMPLIED_BY).
  scopes: ['changes:read'],
  keepFields: ['preview_token'],
  async run(ctx, args) {
    const planned = planChangeMarker(args);
    if (!planned.ok) throw new ToolFailure(planned.reason, { code: 'change_plan_invalid' });
    return {
      evidence: 'measured' satisfies Evidence,
      mutates: false,
      // #89: apply runs only with this, for this same change.
      ...issuePreviewToken(ctx.workspaceId, args),
      // A create's diff is an absence becoming a row. Said as a diff rather
      // than as "here is your marker", because that is the question the
      // ticket asks this tool and because `after` is what undo removes. The
      // plan's own `op` is dropped: the diff describes the ROW, and `op` is
      // how the adapter is told to make it.
      diff: {
        before: null,
        after: { marked_at: planned.plan.marked_at, note: planned.plan.note, source: 'button' },
      },
      revert_plan: CHANGE_MARKER_REVERT,
    };
  },
};

/**
 * `cvl_recall` — what this workspace already concluded, before you conclude it
 * again.
 *
 * CVL-199 / S23. Every analytics MCP on the market is stateless: a fresh
 * session re-derives the same workspace from zero, and the same data reasoned
 * over twice can produce two different answers with nothing anchoring the
 * second to the first. This is the tool that makes the second session cheaper
 * AND more consistent, and the order matters — cheaper alone would be a cache.
 *
 * IT IS A LEDGER, NOT A TRANSCRIPT. One row per finding, decision, preference
 * or open question, each pinned to the receipt or the window that produced it.
 * Returning raw conversation would be cheaper to build and would recreate the
 * problem one layer down: the model would then have to read and summarise the
 * log, which is the digging this removes.
 *
 * A FINDING WHOSE RECEIPT IS GONE SAYS SO RATHER THAN VANISHING. Receipts live
 * thirty days; the ledger does not expire with them. `receipt_stale: true` is
 * the honest answer — the finding was true when it was written, and dropping it
 * would rewrite the workspace's own history behind its back. Quote a stale row
 * with its date, never as a current figure.
 *
 * THE CAP IS VISIBLE. `total` and `returned` come back beside the rows, so a
 * page is distinguishable from a full set without counting. A silent truncation
 * is how a model concludes "that is everything this workspace knows" from the
 * first fifty rows.
 */
const recall: McpTool = {
  name: 'cvl_recall',
  title: 'What this workspace already knows',
  description:
    'The decision ledger for this workspace, newest first: what was found before, with the evidence behind each and the window it was computed over, decisions that were made, stated preferences, and questions previously put to the owner that nobody answered. Call this FIRST in a conversation — anything here has already been established and does not need deriving again. total and returned are both given, so you can tell a page from the whole set. A row with receipt_stale is historical: quote it with its date, never as a current figure.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['finding', 'decision', 'preference', 'question'],
        description: 'Restrict to one kind. Omit for all four.',
      },
      since: {
        type: 'string',
        description: 'ISO 8601. Only rows recorded at or after this instant.',
      },
    },
  },
  scopes: ['memory:read'],
  mirrors: '/api/memory',
  async run(ctx, args) {
    const kind = typeof args.kind === 'string' ? args.kind : undefined;
    if (kind !== undefined && !MEMORY_KINDS.includes(kind as MemoryKind)) {
      throw new ToolFailure(`kind must be one of ${MEMORY_KINDS.join(', ')}`, { code: 'kind_invalid' });
    }
    const db = await getDb();
    const recalled = await recallMemory(db.rawDriver(), ctx.workspaceId, {
      kind: kind as MemoryKind | undefined,
      since: typeof args.since === 'string' ? args.since : null,
    });
    return {
      // `indexed`, not `measured`, and the distinction is the product's own
      // law: these rows are a record of what was measured earlier, not a
      // measurement taken now. A recalled number quoted as a current figure is
      // the failure this class of evidence exists to name.
      evidence: 'indexed' satisfies Evidence,
      ...recalled,
    };
  },
};

const changeApply: McpTool = {
  name: 'cvl_change_apply',
  title: 'Mark a change',
  description:
    'Record that the site changed, so the impact can be measured against it. Needs the preview_token from cvl_change_preview of the same note and marked_at: preview, show the person, apply only after they agree. Retry with the same idempotency_key and you get the same single marker back — never a second one. Returns the proposal id you undo with.',
  inputSchema: {
    type: 'object',
    properties: {
      idempotency_key: {
        type: 'string',
        description: 'Your own key for this change. Reuse it to retry safely; use a new one for a new change.',
      },
      note: { type: 'string', description: 'What you changed, in your own words. Optional.' },
      marked_at: {
        type: 'string',
        description: 'When the change went live, ISO 8601. Defaults to now. May not be in the future.',
      },
      preview_token: { type: 'string', description: 'What cvl_change_preview returned for this same note and marked_at. Valid 30 minutes.' },
    },
    required: ['idempotency_key', 'preview_token'],
  },
  scopes: ['changes:write'],
  // `proposal_id` is the ONLY handle `cvl_change_undo` takes, and `replayed`
  // is the whole idempotency answer. A narrowing that dropped either would
  // leave an agent holding a write it cannot undo or account for.
  keepFields: ['proposal_id', 'replayed'],
  async run(ctx, args) {
    const key = readIdempotencyKey(args);
    if (!key.ok) throw new ToolFailure(key.reason, { code: 'idempotency_key_invalid' });
    const previewed = checkPreviewToken(ctx.workspaceId, args);
    if (!previewed.ok) throw new ToolFailure(previewed.reason, { code: previewed.code, next: [{ tool: 'cvl_change_preview', args_prefilled: { note: args.note, marked_at: args.marked_at }, why: 'Preview this change, show the person, then apply with its preview_token.' }] });
    const planned = planChangeMarker(args);
    if (!planned.ok) throw new ToolFailure(planned.reason, { code: 'change_plan_invalid' });

    const db = (await getDb()).rawDriver();
    const title = planned.plan.note ?? 'A change was marked on the site';
    const { proposalId, outcome } = await applyChangeMarker(db, ctx.workspaceId, key.key, planned.plan, title);
    if (!outcome.ok) throw new ToolFailure(refusalFor(outcome, APPLY_REFUSALS), { code: 'change_apply_refused' });

    return {
      evidence: 'measured' satisfies Evidence,
      proposal_id: proposalId,
      // Straight off `ApplyOutcome`, which is the queue's own answer to "did
      // this call write". Not a count taken here — a count would be a second
      // opinion about a fact the queue already holds.
      replayed: outcome.replayed,
      marker: outcome.result,
      revert_plan: CHANGE_MARKER_REVERT,
      undo_with: 'cvl_change_undo',
    };
  },
};

const changeUndo: McpTool = {
  name: 'cvl_change_undo',
  title: 'Undo a change marker',
  description:
    'Remove a marker you wrote, using the undo computed when it was applied. Takes the proposal_id cvl_change_apply returned. Calling it twice is safe — the second call reports the same result and removes nothing.',
  inputSchema: {
    type: 'object',
    properties: {
      proposal_id: { type: 'string', description: 'The proposal_id cvl_change_apply returned.' },
    },
    required: ['proposal_id'],
  },
  scopes: ['changes:write'],
  // The id this call was given back is the id a retry needs; a narrowed undo
  // that lost it could not be repeated or reported.
  keepFields: ['proposal_id'],
  async run(ctx, args) {
    const id = typeof args.proposal_id === 'string' ? args.proposal_id.trim() : '';
    if (!id) throw new ToolFailure('proposal_id is required — it is the id cvl_change_apply returned', {
      code: 'proposal_id_required',
    });
    // An id that is not a uuid never reaches the query: the same refusal for
    // malformed, unknown and other-workspace, so a proposal id is not an
    // existence oracle.
    // The SAME code as the outcome refusal below, for the same reason the
    // sentence is the same: malformed, unknown and other-workspace must be
    // indistinguishable, and a distinct code would undo that in one field.
    if (!isUuid(id)) throw new ToolFailure(UNDO_REFUSALS.not_found!, { code: 'change_undo_refused' });

    const db = (await getDb()).rawDriver();
    const outcome = await undoChangeMarker(db, ctx.workspaceId, id);
    if (!outcome.ok) throw new ToolFailure(refusalFor(outcome, UNDO_REFUSALS), { code: 'change_undo_refused' });

    return {
      evidence: 'measured' satisfies Evidence,
      proposal_id: id,
      replayed: outcome.replayed,
      removed: outcome.result,
    };
  },
};

/**
 * `cvl_remember` — write one conclusion down, with the receipt behind it.
 *
 * THE ONLY WRITE THIS SERVER EXPOSES, and it writes nothing about the customer's
 * site: no tracking, no funnels, no data. It appends to the workspace's own
 * ledger and nothing else.
 *
 * A FINDING NAMES ITS RECEIPT OR IT IS NOT WRITTEN. That is the line between a
 * ledger and a pile of opinions, and it is why this tool refuses more often
 * than it accepts. `decision`, `preference` and `question` are claims about the
 * PEOPLE — what was decided, what is preferred, what was asked — and a receipt
 * for those would be a receipt for nothing, so they need none.
 *
 * IT CANNOT DELETE, AND THAT ASYMMETRY IS DELIBERATE. There is no tool, and no
 * credential an agent can be handed, that erases what it previously concluded —
 * only the owner, signed in, can clear this ledger. A writer that could also
 * delete would let an agent quietly remove a conclusion it now disagrees with,
 * which is the failure a ledger exists to prevent.
 */
const remember: McpTool = {
  name: 'cvl_remember',
  title: 'Record what you concluded',
  description:
    'Append one row to this workspace’s ledger so the next conversation does not derive it again. A claim about the data (kind "finding") MUST carry the receipt_id (the evidence id) of the call it came from and the window it covers — a claim with no evidence behind it is refused, by design. A decision, preference or question needs no evidence. You cannot delete anything here; only the owner can, from their settings.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['finding', 'decision', 'preference', 'question'],
        description:
          'finding = a claim about the data, needs an evidence id. decision = what was chosen. preference = how this owner wants things done. question = something you asked and nobody answered.',
      },
      statement: { type: 'string', description: 'One sentence, in the words a person would read.' },
      receipt_id: {
        type: 'string',
        description: 'Required for a claim about the data (kind "finding"): the receipt_id returned by the call the claim came from.',
      },
      from: { type: 'string', description: 'ISO 8601 start of the window the claim covers. Omit for all time.' },
      to: { type: 'string', description: 'ISO 8601 end. Required for a claim about the data (kind "finding").' },
      window_from: { type: 'string', description: 'Older name for from, still accepted.' },
      window_to: { type: 'string', description: 'Older name for to, still accepted.' },
      confirm: {
        type: 'boolean',
        description:
          'true saves. Leave it out for the preview, which saves nothing and answers the note as it would be kept: show the person that note, and save only after they said yes to it in this chat.',
      },
    },
    required: ['kind', 'statement'],
  },
  scopes: ['memory:write'],
  async run(ctx, args) {
    const kind = typeof args.kind === 'string' ? args.kind : '';
    if (!MEMORY_KINDS.includes(kind as MemoryKind)) {
      throw new ToolFailure(`kind must be one of ${MEMORY_KINDS.join(', ')}`, { code: 'kind_invalid' });
    }
    const statement = typeof args.statement === 'string' ? args.statement : '';

    // CVL-185 round 2. `receipt_id` went to the database unchecked, so a value
    // that is not a uuid raised `invalid input syntax for type uuid` inside the
    // INSERT — an unhandled throw, which the transport correctly reports as
    // `this is a fault on our side, not yours`. It was NOT our fault: the
    // caller sent a malformed id and got told it was our bug, with nothing to
    // act on. An empty string is read as "no receipt", not as a bad one, so a
    // finding sent without one still gets the queue's own refusal.
    const rawReceipt = typeof args.receipt_id === 'string' ? args.receipt_id.trim() : '';
    const receiptId = rawReceipt === '' ? null : rawReceipt;
    if (receiptId !== null && !isUuid(receiptId)) {
      throw new ToolFailure('receipt_id is not an evidence id — pass the receipt_id a report returned', {
        code: 'receipt_id_malformed',
      });
    }

    const db = await getDb();
    const input = {
      workspaceId: ctx.workspaceId,
      kind: kind as MemoryKind,
      statement,
      receiptId,
      // Backlog 108: `from` / `to`, like every other tool; the old names still read.
      windowFrom: typeof args.from === 'string' ? args.from : typeof args.window_from === 'string' ? args.window_from : null,
      windowTo: typeof args.to === 'string' ? args.to : typeof args.window_to === 'string' ? args.window_to : null,
      // CVL-770 S24 H2: a press shaped by other people's text (0560's tag) stores its note marked untrusted.
      untrusted: ctx.press?.tagUntrusted === true,
    };

    // CVL-878 (owner 2026-11-11): A PREVIEW UNLESS confirm: true, now that signing in can grant this write
    // (oauth/request.ts, the fifth box). The preview runs every rule the save runs and writes nothing, so the person
    // is shown the note before it is kept. A PRESS IS THE EXCEPTION: in Ask the owner already read the note on the
    // card and pressed Apply, so that call saves at once and answers as it always did (the card carries no confirm).
    if (!ctx.press && args.confirm !== true) {
      const checked = await checkMemory(db.rawDriver(), input);
      if (!checked.ok) throw new ToolFailure(checked.error, { code: 'memory_write_refused' });
      return {
        evidence: 'measured' satisfies Evidence,
        status: 'preview',
        kind,
        statement,
        message: 'Nothing was saved. Show the person this note as written, and send it again with confirm: true only after they said yes to it in this chat.',
      };
    }

    const written = await rememberMemory(db.rawDriver(), input);

    // The module's refusals are sentences written for a model, so they are
    // passed through rather than replaced with a status. `ToolFailure` is a
    // TOOL error, not a protocol one: the model is the only party that can act
    // on "call a report first and pass its receipt_id".
    if (!written.ok) throw new ToolFailure(written.error, { code: 'memory_write_refused' });
    return { evidence: 'measured' satisfies Evidence, ...(ctx.press ? {} : { status: 'saved' }), id: written.id, kind, statement };
  },
};

// Append, never reorder: `visibleTools` returns this order and `353` asserts
// it on the scoped endpoint. CVL-188 added installVerify, CVL-181 kpi,
// CVL-187 explain, CVL-186 checkClaimTool, CVL-191 the three write tools,
// CVL-199 recall and remember.

/**
 * `cvl_proposals_list` — the approval queue, read by the credential.
 *
 * CVL-192 / S20, and it is the tool that honestly returns `proposals:read` to
 * the advertised set. CVL-285 removed that scope from the door's
 * `WWW-Authenticate` challenge because nothing required it — correctly, since
 * the door may not advertise a permission it never asks for. This is the other
 * half of that finding: the scope comes back by a tool needing it, with no edit
 * to `resource.ts` or to `350`, which was the design.
 *
 * NO `mirrors`. `GET /api/proposals` exists and answers the same question, but
 * it is gated on `authorizeSessionWorkspace` — a browser session, not a PAT —
 * so it is not in `PAT_ROUTES` and there is no credential-reachable HTTP twin
 * for `361` to compare against. Declaring a mirror to a door this credential
 * cannot open would be a parity claim with nothing behind it.
 *
 * `vendor_error` is not returned, for the reason that route gives: a raw vendor
 * string is for the platform owner and a site owner reads `owner_note`.
 */
const proposalsList: McpTool = {
  name: 'cvl_proposals_list',
  title: 'What is queued for the owner to decide',
  description:
    'Fixes this workspace has been offered and not yet decided on, oldest first. Default is what still needs a decision (queued_for_approval); pass status to see other states. A proposal is APPLIED BY A HUMAN — listing one here is not permission to act on it, and nothing on this server lets a credential approve its own proposal.',
  inputSchema: {
    type: 'object',
    properties: {
      status: {
        type: 'array',
        items: { type: 'string', enum: [...PROPOSAL_STATUSES] },
        description: 'Which states to include. Omit for queued_for_approval only.',
      },
    },
  },
  scopes: ['proposals:read'],
  async run(ctx, args) {
    const requested = Array.isArray(args.status) ? args.status : [];
    const unknown = requested.filter(
      (value) => typeof value !== 'string' || !PROPOSAL_STATUSES.includes(value as ProposalStatus),
    );
    if (unknown.length > 0) {
      throw new ToolFailure(`unknown proposal status: ${unknown.join(', ')}`, {
        code: 'unknown_status',
        allowed: [...PROPOSAL_STATUSES],
      });
    }
    const statuses = (requested.length > 0 ? requested : ['queued_for_approval']) as ProposalStatus[];
    const db = await getDb();
    const rows = await listProposals(db.rawDriver(), ctx.workspaceId, statuses);
    return {
      evidence: 'measured' satisfies Evidence,
      total: rows.length,
      proposals: rows.map((row) => ({
        id: row.id,
        status: row.status,
        title: row.title,
        fix_identity: row.fix_identity,
        created_at: row.created_at,
        owner_note: row.owner_note,
      })),
    };
  },
};

/**
 * `cvl_propose` — add a fix to the owner's queue. NOT approve one.
 *
 * CVL-192 / S20, and this is the ticket's one judgement call, made here rather
 * than left implicit.
 *
 * The criterion says `proposals:write` must "behave per the scope vocabulary".
 * The obvious reading is approve/reject, and it is the wrong one: the approval
 * queue exists so that a HUMAN decides. That is the owner's standing answer on
 * CVL-203 — "the customer decides in the approval queue" — and a credential
 * that can approve its own proposal is an agent holding both ends of the gate.
 * `approveProposal` and `rejectProposal` therefore stay owner-only, on the
 * session-gated route where they already live.
 *
 * So `proposals:write` means: an agent may PUT a fix in front of the owner. The
 * queue's own hygiene rule still applies — `enqueueProposal` supersedes any
 * queued proposal for the same `fix_identity`, in one transaction, so an agent
 * that proposes the same fix twice does not show the owner two cards.
 *
 * BASELINE AND REVERT PLAN ARE REQUIRED, and that is not this tool being
 * strict: `EnqueueInput` marks both required because a proposal with no
 * recorded baseline cannot be staleness-checked, and applying it would mean
 * overwriting whatever is there now sight unseen. An agent that cannot say what
 * it saw and how to undo it has not finished proposing.
 *
 * If the desk wants agent approval, that is a decision and a different ticket.
 */
const propose: McpTool = {
  name: 'cvl_propose',
  title: 'Put a fix in front of the owner',
  description:
    'Queue a fix for the OWNER to approve. This does not apply anything and cannot: approval is a human act on this product, and no credential can approve a proposal, including its own. baseline is what you saw before proposing and revert_plan is how to undo it — both are required, because a proposal that cannot be staleness-checked or undone is one an owner cannot safely accept. Proposing the same fix_identity twice replaces the earlier card rather than showing two.',
  inputSchema: {
    type: 'object',
    properties: {
      fix_identity: {
        type: 'string',
        description:
          'Stable identity for this fix. Re-proposing the same identity supersedes the queued card.',
      },
      title: { type: 'string', description: 'One line the owner reads on the card.' },
      detail: { type: 'object', description: 'What you propose to change. Free shape.' },
      baseline: { description: 'The state you observed before proposing. Required.' },
      revert_plan: { description: 'How to put it back. Required.' },
    },
    required: ['fix_identity', 'title', 'baseline', 'revert_plan'],
  },
  scopes: ['proposals:write'],
  async run(ctx, args) {
    const fixIdentity = typeof args.fix_identity === 'string' ? args.fix_identity.trim() : '';
    const title = typeof args.title === 'string' ? args.title.trim() : '';
    if (fixIdentity === '' || title === '') {
      throw new ToolFailure('fix_identity and title are both required and neither may be blank', {
        code: 'proposal_incomplete',
      });
    }
    if (args.baseline === undefined || args.revert_plan === undefined) {
      throw new ToolFailure(
        'baseline and revert_plan are required: a proposal with neither cannot be staleness-checked or undone, so an owner cannot safely accept it',
        { code: 'proposal_incomplete' },
      );
    }
    const db = await getDb();
    const result = await enqueueProposal(db.rawDriver(), {
      workspaceId: ctx.workspaceId,
      fixIdentity,
      title,
      detail: args.detail ?? {},
      baseline: args.baseline,
      revertPlan: args.revert_plan,
    });
    return {
      evidence: 'measured' satisfies Evidence,
      mutates: true,
      proposal_id: result.id,
      status: 'queued_for_approval',
      superseded: result.supersededIds,
      previously_proposed_at: result.previouslyProposedAt,
      decided_by: 'the owner, in the approval queue — this call did not apply anything',
    };
  },
};

/**
 * `cvl_operator_run` — ask for today's operator run, behind the budget that
 * already exists.
 *
 * CVL-192 / S20's one spending scope, and the criterion is exact: metered by
 * the EXISTING seam, refused at the cap, no second meter and no second ledger.
 * So this reads `operatorCostCap` and `dailyOperatorSpend` — the same two
 * functions `addRunCostWithinBudget` resolves the ceiling through — and refuses
 * before queueing anything. The run's real spend is metered onto the row by
 * `runPipeline` as it is incurred; nothing here writes a cost.
 *
 * IT QUEUES, IT DOES NOT RUN. `POST /api/operator/run`'s header states the
 * binding rule: "a run NEVER executes request-scoped". `ensureScheduledRun` is
 * [removed when published: a note that named a real site or a private business detail]
 *
 * IT ALSO GIVES THAT SEAM ITS FIRST CREDENTIAL-REACHABLE CALLER. CVL-257
 * recorded that principal (a) of that route — "the owner forces a run" — has no
 * caller anywhere in `apps/web/app`, so the manual trigger the design names
 * could not be pulled by anyone. This is not that button and does not pretend
 * to be: it is the agent door onto the same row.
 */
const operatorRun: McpTool = {
  name: 'cvl_operator_run',
  title: 'Ask for today’s operator run',
  description:
    'Queue today’s operator run for this workspace. It does NOT execute here — a worker claims the row and runs it, so this returns a run id and a status, never a report. If the workspace has already spent its daily cap the call is refused and names the cap and the spend; asking twice on one day attaches to the existing row rather than starting a second run.',
  inputSchema: {
    type: 'object',
    properties: {
      run_type: {
        type: 'string',
        description:
          'Which run to queue. Lowercase, letters/digits/underscore. Defaults to seo_daily.',
      },
    },
  },
  scopes: ['operator:run'],
  async run(ctx, args) {
    const runType =
      typeof args.run_type === 'string' && args.run_type !== '' ? args.run_type : 'seo_daily';
    if (!/^[a-z][a-z0-9_]{0,49}$/.test(runType)) {
      throw new ToolFailure(`run_type must be lowercase letters, digits and underscores — got ${runType}`, {
        code: 'run_type_malformed',
      });
    }
    const db = await getDb();
    const driver = db.rawDriver();
    const runDate = runDateFor(new Date().toISOString(), 'UTC');
    // The pre-flight the route never had. Same two functions the meter resolves
    // the ceiling through, so the number refused against and the number the
    // pipeline halts on are one number.
    const [{ capUsd, isPlatformDefault }, spendUsd] = await Promise.all([
      operatorCostCap(driver, ctx.workspaceId),
      dailyOperatorSpend(driver, ctx.workspaceId, runDate),
    ]);
    if (spendUsd >= capUsd) {
      throw new ToolFailure(
        `this site has used today’s limit for paid work (${runDate}), so nothing was queued`,
        {
          code: 'budget_cap_reached',
          // CVL-446 #7: never the cap or the day's spend in dollars (the keys stay, null).
          cap_usd: null,
          spend_usd: null,
          cap_is_platform_default: isPlatformDefault,
          run_date: runDate,
        },
      );
    }
    const ensured = await ensureScheduledRun(driver, ctx.workspaceId, runType, runDate);
    return {
      evidence: 'measured' satisfies Evidence,
      mutates: true,
      run_id: ensured.id,
      status: ensured.status,
      // `attached: true` is not a failure and reads as one if it is not named:
      // the day's row already existed and this call joined it.
      attached: ensured.attached,
      run_date: runDate,
      run_type: runType,
      cap_usd: null,
      spend_usd: null,
      cap_is_platform_default: isPlatformDefault,
      executes: 'a worker claims this row and runs it; nothing ran during this call',
    };
  },
};

/**
 * `cvl_sessions_search` — CVL-182's missing middle.
 *
 * The catalogue had a totals endpoint that takes NO parameters at all
 * (`/api/sessions-summary`) and a per-session timeline keyed by an id nothing
 * produced. So "which sessions crashed on /pricing last week" had no answer,
 * and the id — the thing every session read needs — was unreachable. The same
 * missing-producer shape `cvl_funnels_list` closed for funnels.
 *
 * AN UNSUPPORTED ARGUMENT IS REFUSED BY NAME, which is this ticket's own
 * criterion and the reason the filter set is closed rather than free-form. A
 * caller that sends `chanel` must be told; served silently it gets every
 * session back and reads that as "the filter matched everything".
 *
 * It CAPS and does not paginate, like every collection on this door, so `total`
 * and `truncated` are what tell a cut list from a whole one. They are not
 * pinned (backlog item 2): a `fields` selection names them when it wants them.
 */
const sessionsSearch: McpTool = {
  name: 'cvl_sessions_search',
  title: 'Which visits match this?',
  description:
    `Visits this credential may read, filtered. Every filter is optional and they AND together: path (substring of the entry or exit path), channel, device, converted, crashed, from and to (full ISO 8601 timestamps against the visit start), limit. An argument outside that list is refused by name rather than ignored. Returns each visit's session_id — the id the timeline endpoint needs, and the only credential-reachable way to learn one — plus total and truncated, because this caps at ${SESSION_SEARCH_LIMIT} and does not paginate.`,
  inputSchema: {
    type: 'object',
    properties: {
      path: {
        type: 'string',
        description: 'Substring of the entry OR exit path — a visitor who left from /pricing touched it. Case-insensitive.',
      },
      channel: {
        type: 'string',
        description: 'Exact entry channel (paid, organic_search, direct, referral, campaign or unknown).',
      },
      device: { type: 'string', description: 'Exact entry device.' },
      converted: { type: 'boolean', description: 'Only visits that bought or got in touch, or only those that did not.' },
      crashed: { type: 'boolean', description: 'Only visits that hit an error, or only those that did not.' },
      from: {
        type: 'string',
        description: 'Visit start on or after this, as a full ISO 8601 TIMESTAMP: 2026-01-01T00:00:00Z. A date alone means the start of that day, UTC. Omit for all time.',
      },
      to: {
        type: 'string',
        description: 'Visit start on or before this, same full-timestamp shape. Omit for now.',
      },
      limit: {
        type: 'number',
        description: `At most this many, capped at ${SESSION_SEARCH_LIMIT}. total still reports every match.`,
      },
    },
  },
  scopes: ['sessions:read'],
  mirrors: '/api/sessions/search',
  narrowWith: ['path', 'channel', 'device', 'converted', 'crashed', 'from', 'to', 'limit'],
  async run(ctx, args) {
    const unknown = Object.keys(args).filter(
      (k) => k !== 'fields' && !(SESSION_SEARCH_FILTERS as readonly string[]).includes(k),
    );
    if (unknown.length > 0) {
      throw new ToolFailure(
        `no filter named ${unknown.map((u) => JSON.stringify(u)).join(' or ')} on this tool. It takes: ${SESSION_SEARCH_FILTERS.join(', ')}.`,
        { code: 'invalid_argument', argument: unknown[0], supported: [...SESSION_SEARCH_FILTERS] },
      );
    }

    for (const key of ['from', 'to'] as const) {
      const value = args[key];
      // The reports' own rule: `Date.parse("2026-02-10")` succeeds and means UTC
      // midnight, a different window from the one a caller who typed a date meant.
      if (value !== undefined && (typeof value !== 'string' || !parseWindowParam(value).ok)) {
        throw new ToolFailure(`${key} must be an ISO 8601 timestamp — a date alone is refused.`, {
          code: 'window_invalid',
          example_request: { name: 'cvl_sessions_search', arguments: exampleWindow() },
        });
      }
    }

    const input: Record<string, unknown> = {};
    for (const key of SESSION_SEARCH_FILTERS) if (args[key] !== undefined) input[key] = args[key];

    // `measured`: every row is one of the workspace's own session rows, and
    // `total` is a window function over the SAME statement as the page — so the
    // count and the rows under it can never describe different filters.
    return {
      evidence: 'measured' satisfies Evidence,
      ...(await (await getDb()).searchSessions(ctx.workspaceId, input)),
    };
  },
};

/**
 * `cvl_behavior_report` — where people struggle, through the composer the HTTP
 * door reads.
 *
 * EVERY COLLECTION IS ALWAYS PRESENT. `rage_clicks: []` is a fact ("nobody
 * rage-clicked"); an omitted key is a different one ("this tool does not report
 * that"), and a model cannot tell them apart. That is CVL-182's criterion, and
 * `composeBehavior` is where it is enforced so both doors inherit it.
 */
const behaviorReport: McpTool = {
  name: 'cvl_behavior_report',
  title: 'Where do people struggle?',
  description:
    'Where people got stuck in a window: the pages people spend time on and scroll through, the rage clicks, the dead clicks (the tag’s own, minus the ones a link or a call answered — the Stuck spots page’s count), and the form start-vs-submit funnel. Rows carry the same field names as cvl_dead_clicks, cvl_rage_clicks, cvl_page_attention and cvl_form_friction. Every collection is always present — an empty list means nobody did it, never that this tool does not report it. counts says which lists were capped, how many rows there really are, and the next_cursor that pages_cursor, rage_clicks_cursor or dead_clicks_cursor take. Medians under 30 visits and form rates under 30 starts are null. Instants are UTC.',
  inputSchema: {
    type: 'object',
    properties: {
      window_handle: {
        type: 'string',
        description: 'A handle from an earlier report, to ask about the identical window.',
      },
      from: {
        type: 'string',
        description: 'Start of the window, as a full ISO 8601 TIMESTAMP: 2026-01-01T00:00:00Z. A date alone means the start of that day, UTC. ' + NO_DATES_WORDS,
      },
      to: {
        type: 'string',
        description: 'End of the window, same full-timestamp shape. Omit for now.',
      },
      all_time: ALL_TIME_PROPERTY,
      limit: { type: 'number', description: 'Rows per list. Default 8, ceiling 200.' },
      pages_cursor: { type: 'string', description: 'counts.pages.next_cursor from the previous answer, for the pages after it.' },
      rage_clicks_cursor: { type: 'string', description: 'counts.rage_clicks.next_cursor from the previous answer.' },
      dead_clicks_cursor: { type: 'string', description: 'counts.dead_clicks.next_cursor from the previous answer.' },
    },
  },
  scopes: ['sessions:read'],
  mirrors: '/api/reports/behavior',
  narrowWith: ['window_handle', 'from', 'to', 'limit'],
  async run(ctx, args) {
    // CVL-863 C2: no dates, the last 30 days; all_time: true, every retained day (report-window.ts).
    const asked = reportWindowParams(args, ['window_handle', 'from', 'to']);
    if (!asked.ok) throw new ToolFailure(asked.error, { code: 'window_invalid' });
    const params = asked.params;
    const built = await buildReportScope(ctx.workspaceId, params);
    if (built.ok && asked.defaulted) built.scope.window.default = 'last_30_days';
    if (!built.ok) {
      throw new ToolFailure(
        built.kind === 'window_handle'
          ? `${built.error} — that window handle is not usable. Call again with from and to (ISO 8601) and keep the new window.handle.`
          : built.error,
        {
          code: built.kind === 'window_handle' ? built.error : built.kind === 'source' ? `unknown_${built.filter}` : 'window_invalid',
          ...(built.kind === 'source' ? { valid: built.valid } : {}),
          example_request: { name: 'cvl_behavior_report', arguments: exampleWindow() },
        },
      );
    }
    const cursor = (k: string) => (typeof args[k] === 'string' && args[k] !== '' ? (args[k] as string) : undefined);
    let report;
    try {
      report = await composeBehavior(await getDb(), built.scope, {
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        pages_cursor: cursor('pages_cursor'),
        rage_clicks_cursor: cursor('rage_clicks_cursor'),
        dead_clicks_cursor: cursor('dead_clicks_cursor'),
      });
    } catch (error) {
      if (!(error instanceof BadCursor)) throw error;
      throw new ToolFailure('a cursor is the next_cursor an earlier answer gave, unchanged. Leave it out for the first rows.', { code: 'bad_cursor' });
    }
    return { evidence: 'measured' satisfies Evidence, ...report };
  },
};

export const TOOLS: readonly McpTool[] = [
  whoami,
  workspacesList,
  installVerify,
  funnelsList,
  issueDetail,
  sessionsSearch,
  behaviorReport,
  kpi,
  explain,
  checkClaimTool,
  changePreview,
  changeApply,
  changeUndo,
  recall,
  remember,
  proposalsList,
  propose,
  operatorRun,
];

/**
 * WHAT THIS DOOR PUBLISHES: the archived nineteen, then every catalogue tool
 * they never had (`catalogue-bridge.ts`, 2026-09-01). `TOOLS` above stays the
 * archived list on purpose — the suites that pin its payloads iterate it — and
 * the bridge is resolved lazily so this module's import graph does not reach
 * the catalogue (and through it the turn engine) at load.
 */
let extended: readonly McpTool[] | null = null;
export function publishedTools(): readonly McpTool[] {
  if (extended === null) extended = [...TOOLS, ...bridgedTools(TOOLS)];
  return extended;
}

export function visibleTools(scopedWorkspaceId: string | null): readonly McpTool[] {
  const all = publishedTools();
  return scopedWorkspaceId === null ? all : all.filter((t) => !t.hiddenWhenScoped);
}

export function findTool(name: string, scopedWorkspaceId: string | null): McpTool | undefined {
  return visibleTools(scopedWorkspaceId).find((t) => t.name === name);
}
