import { getDb, getReceipt } from '@convertlyft/db';
import { issueWindowHandle } from '../window-handle';
import { visibleTools } from './registry';
import { SKILL_READ, SKILL_TOOLS } from './skill-tools';
import { PUBLIC_SKILLS } from './skills.gen';

/**
 * CVL-185 / S14 — affordances beat documentation.
 *
 * The design record's affordance F: every non-terminal response ends with
 * `next: [{tool, args_prefilled, why}]`. Not a link to a doc — the CALL, ready
 * to send, built from the payload the model just received.
 *
 * A HINT IS OMITTED RATHER THAN INVENTED. The criterion is that each hint's
 * `args_prefilled` is a call that would validate, so a prefill that cannot be
 * built from what the tool actually returned is not guessed at. A hint naming
 * a call that 400s is worse than no hint: the model spends a turn on it and
 * learns to distrust the field. `295` sends every hint it receives and
 * requires success, which is the only way to assert that at all.
 *
 * THEY ARE FILTERED THROUGH `visibleTools`: a hint naming a tool this endpoint
 * does not expose is a dead end that reads as our bug. (Since CVL-401 C14 the
 * workspace-scoped endpoint hides nothing, `cvl_workspaces_list` included.)
 *
 * Backlog 102-104: every target is a live tool (`hints-registry` test), a hint
 * may open a skill, and the window travels as a handle so the next reading is
 * over the same window rather than all time.
 */

export interface NextHint {
  tool: string;
  args_prefilled: Record<string, unknown>;
  why: string;
}

/** What the call was given and who it answered for: some hints carry the caller's own window. */
export interface HintContext {
  args: Record<string, unknown>;
  /** The workspace the credential resolved to, for minting a window handle. */
  workspaceId: string | null;
}

type Builder = (payload: unknown, ctx: HintContext) => NextHint[] | Promise<NextHint[]>;

function windowOf(payload: unknown): { handle?: string; from?: string | null; to?: string } {
  const window = (payload as { window?: unknown } | null)?.window;
  return typeof window === 'object' && window !== null ? (window as Record<string, string>) : {};
}

const nonEmpty = (value: unknown): value is string => typeof value === 'string' && value !== '';
const listOf = (payload: unknown, key: string): unknown[] => {
  const v = (payload as Record<string, unknown> | null)?.[key];
  return Array.isArray(v) ? v : [];
};

/** `{window_handle}` for a window, minted with the one helper that issues handles. */
function handleArgs(ctx: HintContext, from: string | null | undefined, to: string | undefined): Record<string, unknown> | null {
  if (!ctx.workspaceId || !nonEmpty(to)) return null;
  return { window_handle: issueWindowHandle(ctx.workspaceId, from ?? null, to).handle };
}

/** The friction tools count whole days; a window's own bounds, as the door normalises them. */
function dayArgs(payload: unknown): Record<string, unknown> {
  const { from, to } = windowOf(payload);
  return { ...(nonEmpty(from) ? { from } : {}), ...(nonEmpty(to) ? { to } : {}) };
}

/**
 * Per tool, in the order a model would actually walk them: identify the site,
 * check it is reporting, read the figures, then ask what a figure means.
 *
 * A tool with no entry gets no hints and `295` fails for it — deliberately, so
 * the next tool added has to answer "and then what?" rather than defaulting to
 * silence.
 */
const BUILDERS: Record<string, Builder> = {
  cvl_whoami: () => [
    {
      tool: 'cvl_workspaces_list',
      args_prefilled: {},
      why: 'You know what this credential may do. This names the site it reads, which every later number is about.',
    },
    {
      // Second on purpose: if the first is ever filtered out (it was on the
      // workspace-scoped endpoint until CVL-401 C14), the first call an agent
      // makes still answers with a next step.
      tool: 'cvl_install_verify',
      args_prefilled: {},
      why: 'Whether this site is reporting at all, before any figure is quoted.',
    },
    {
      // Backlog 25: the playbook for a first connection, as a skill.
      tool: SKILL_READ,
      args_prefilled: { name: 'getting-started-with-convertlyft' },
      why: 'The getting-started skill: what Convertlyft can see and change, and which skill fits the question.',
    },
  ],
  cvl_workspaces_list: () => [
    {
      tool: 'cvl_install_verify',
      args_prefilled: {},
      why: 'Before quoting any figure, find out whether the tag is reporting — and if not, which of the diagnosable reasons applies.',
    },
  ],
  // Backlog 102: the funnel report IS a tool (cvl_funnel_report, S8). The id
  // comes from the list just returned; with no funnel there is nothing to prefill.
  cvl_funnels_list: (payload) => {
    const id = (listOf(payload, 'funnels')[0] as { id?: unknown } | undefined)?.id;
    return [
      ...(nonEmpty(id)
        ? [{ tool: 'cvl_funnel_report', args_prefilled: { funnel_id: id }, why: 'How many people got through this funnel, step by step, over the last 30 days.' }]
        : []),
      { tool: 'cvl_kpi', args_prefilled: {}, why: 'The headline figures for this same site.' },
    ];
  },
  /**
   * CVL-182. After reading one error, the useful next move is the figure it
   * costs — not another error. `cvl_kpi`'s crash-free rate is computed from the
   * SAME `kpiTotals` this issue's report used, so the two answers cannot
   * disagree about whether the site is healthy.
   */
  cvl_issue_detail: () => [
    {
      tool: 'cvl_kpi',
      args_prefilled: {},
      why: 'What this error costs: the crash-free rate over the same window, from the same figures the errors report used. One error is a bug; the rate is whether it is the site’s problem.',
    },
  ],
  /**
   * CVL-182, then backlog 102: one visit's timeline IS reachable with a token —
   * cvl_replay_moment (S8) opens a session at its first friction. The first
   * session above is the prefill; the friction report stays for "why".
   */
  cvl_sessions_search: (payload) => {
    const id = (listOf(payload, 'sessions')[0] as { session_id?: unknown } | undefined)?.session_id;
    return [
      ...(nonEmpty(id)
        ? [{ tool: 'cvl_replay_moment', args_prefilled: { session_id: id }, why: 'What happened in the first visit above, in order: pages, clicks and errors around the first moment they got stuck.' }]
        : []),
      {
        tool: 'cvl_behavior_report',
        args_prefilled: {},
        why: 'Where these people struggled: rage clicks, dead clicks and form abandonment.',
      },
    ];
  },
  cvl_behavior_report: (payload) => {
    const handle = windowOf(payload).handle;
    const days = dayArgs(payload);
    return [
      // Unconditional first, `cvl_kpi`'s own rule: a result with no hint at
      // all, for the sake of one that could not be built, is the failure mode.
      {
        tool: 'cvl_kpi',
        args_prefilled: nonEmpty(handle) ? { window_handle: handle } : {},
        why: 'What getting stuck costs: visits, sales or enquiries and revenue over this same window — whether the rage clicks above are a nuisance or the reason the numbers are down.',
      },
      // Backlog 104: the narrower reading for each kind of friction found, and none for a kind with no rows.
      ...(listOf(payload, 'rage_clicks').length
        ? [{ tool: 'cvl_rage_clicks', args_prefilled: days, why: 'The rage clicks above in full: each element, its page and how many bursts.' }]
        : []),
      ...(listOf(payload, 'dead_clicks').length
        ? [{ tool: 'cvl_dead_clicks', args_prefilled: days, why: 'The dead clicks above in full: what people clicked that gave no answer.' }]
        : []),
      ...(listOf(payload, 'forms').length
        ? [{ tool: 'cvl_form_friction', args_prefilled: days, why: 'The forms above, field by field: where people start and stop.' }]
        : []),
      ...(typeof handle === 'string' && handle !== ''
        ? [
            {
              tool: 'cvl_explain',
              args_prefilled: { window_handle: handle },
              why: 'How the figures are defined over this exact window — the population, the filters, and when a figure is withheld rather than shown.',
            },
          ]
        : []),
    ];
  },
  cvl_install_verify: () => [
    {
      tool: 'cvl_kpi',
      args_prefilled: {},
      why: 'The figures for this site. No window means the last 30 days (all_time: true for every retained day); pass from and to for a range, then keep the returned window.handle.',
    },
  ],
  cvl_kpi: (payload) => {
    const handle = windowOf(payload).handle;
    // Backlog 104: install_verify only when the figures ARE empty — offered
    // every time, it closed a loop (install_verify → kpi → install_verify).
    const sessions = (payload as { kpis?: { sessions?: { state?: unknown; value?: unknown } } } | null)?.kpis?.sessions;
    const empty = !sessions || sessions.state !== 'ok' || sessions.value === 0;
    return [
      ...(empty
        ? [
            {
              tool: 'cvl_install_verify',
              args_prefilled: {},
              why: 'The figures are empty: this separates "nobody visited" from "the tag is not reporting". They are different answers and only one is a problem to fix.',
            },
          ]
        : [
            {
              tool: 'cvl_behavior_report',
              args_prefilled: nonEmpty(handle) ? { window_handle: handle } : {},
              why: 'Where people struggled over this same window: rage clicks, dead clicks and forms.',
            },
          ]),
      // Only when there is a real handle to hand over. `buildReportScope`
      // always issues one today, so this guard is belt-and-braces rather than
      // a branch a fixture reaches — and it fails CLOSED, by omitting a hint
      // rather than by prefilling something that would not validate.
      ...(typeof handle === 'string' && handle !== ''
        ? [
            {
              tool: 'cvl_explain',
              args_prefilled: { window_handle: handle },
              why: 'How each of those figures is defined — the population behind it, the filters, and when it is withheld rather than shown. Same window, so it describes the numbers you just read.',
            },
          ]
        : []),
    ];
  },
  /**
   * CVL-186's tool, wired here by the master-red fix that followed its merge.
   *
   * NOTHING HINTS AT `cvl_check_claim`, and that is the answer to the question
   * the desk raised rather than an omission: its whole input is the sentence
   * the model is about to say, which no other tool's payload contains. A hint
   * carrying a sample sentence would be a claim nobody made — and this tool
   * writes an audit row for what it is given. `args_prefilled` that cannot be
   * built is a hint that is not offered.
   */
  /**
   * CVL-199. The ledger is where a session STARTS, so its hint points at the
   * work rather than back at itself: you have read what is already known, now
   * go and measure the thing that is not.
   */
  /**
   * CVL-192's four. The walk they belong to is the ACTION one, and it runs
   * alongside the measurement walk above rather than inside it: what is waiting
   * on this site, what has already been offered as a fix for it, and what an
   * agent may add to that queue.
   *
   * Every one of them points at `cvl_proposals_list` or at the figures, and
   * none points at approval — there is no approve tool, deliberately, and a
   * hint is the last place to imply one exists.
   */
  /**
   * CVL-388 S9. A preview's own `next` is its apply call (dry_run:false), which only the owner's yes
   * may send — so it is passed through as the tool wrote it. Applied, the walk goes back to the list.
   */
  cvl_todo_mark: (payload) => {
    const p = (payload ?? {}) as { applied?: unknown; after?: unknown; next?: unknown };
    if (p.applied !== true) return Array.isArray(p.next) ? (p.next as NextHint[]) : [];
    const tab = p.after === 'later' || p.after === 'not_a_problem' ? 'hidden' : p.after === 'fix_claimed' ? 'fixed' : 'to_do';
    return [{ tool: 'cvl_todos_list', args_prefilled: { tab }, why: 'The tab the to-do is in now, to show the owner where it went.' }];
  },
  /** CVL-388 S9-3: the same for "Add a to-do": a preview passes its apply call through; applied, back to To do. */
  cvl_todo_add: (payload) => {
    const p = (payload ?? {}) as { applied?: unknown; next?: unknown };
    if (p.applied !== true) return Array.isArray(p.next) ? (p.next as NextHint[]) : [];
    return [{ tool: 'cvl_todos_list', args_prefilled: { area: 'tasks' }, why: 'The owner’s own to-dos in What to do, with the one just added.' }];
  },
  cvl_proposals_list: () => [
    {
      tool: 'cvl_kpi',
      args_prefilled: {},
      why: 'The figures behind the queue. Whether a proposed fix is still worth making is a question about the numbers, not about the card.',
    },
  ],
  cvl_propose: () => [
    {
      tool: 'cvl_proposals_list',
      args_prefilled: {},
      why: 'The queue you just joined, including anything your proposal superseded. Nothing was applied — a human decides, and this is what they will see.',
    },
  ],
  cvl_operator_run: () => [
    {
      tool: 'cvl_proposals_list',
      args_prefilled: {},
      why: 'A run’s output arrives here as proposals for the owner. Nothing ran during your call, so check this back later rather than waiting.',
    },
  ],
  cvl_recall: () => [
    {
      tool: 'cvl_kpi',
      args_prefilled: {},
      why: 'You have what this workspace already established. Measure what it has not — anything the ledger already answers does not need deriving again.',
    },
  ],
  /**
   * And after writing one down, the same: a ledger entry is not an end state.
   * Nothing hints AT `cvl_remember`, for the same reason nothing hints at
   * `cvl_check_claim` — whether there is a conclusion worth keeping is the
   * model's judgement about its own work, not a step in a walk.
   */
  // A preview wrote nothing, so there is nothing to read back (its own message says what to do next).
  cvl_remember: (payload) => (payload as { status?: string } | null)?.status === 'preview' ? [] : [
    {
      tool: 'cvl_recall',
      args_prefilled: {},
      why: 'Read the ledger back, so what you just wrote is what the next conversation will actually see.',
    },
  ],
  // Backlog 103: re-read over the receipt's own window, not all time. A
  // receipt with no window gives no hint rather than an all-time one.
  // Backlog 84: the "refused" advice only on a failure, never on a pass.
  cvl_check_claim: async (payload, ctx) => {
    const id = listOf(payload, 'receipt_ids')[0];
    if (!nonEmpty(id) || !ctx.workspaceId) return [];
    const row = await getReceipt((await getDb()).rawDriver(), id).catch(() => null);
    const window = row && row.workspace_id === ctx.workspaceId ? (row.query.window as { from?: string | null; to?: string } | undefined) : undefined;
    const args = window ? handleArgs(ctx, window.from, window.to) : null;
    if (!args) return [];
    const passed = (payload as { ok?: unknown } | null)?.ok === true;
    return [
      {
        tool: 'cvl_kpi',
        args_prefilled: args,
        why: passed
          ? 'The sentence is certified. Check each further sentence that states a number the same way before you say it.'
          : 'The sentence was refused (rule_text says why): re-read the figures over the window of the evidence rather than rewording the sentence — the number is the thing that has to be right.',
      },
    ];
  },
  /**
   * CVL-191's write trio, and the loop it exists to close: mark the change,
   * then read the impact against it.
   *
   * `cvl_change_preview` does NOT hint at `cvl_change_apply`, which is the
   * obvious next step and is the one that cannot be offered: `apply` requires
   * an `idempotency_key` that is the CALLER's to choose, and a hint carrying
   * one we invented would be a key the agent never picked — reused on a retry
   * it would replay somebody else's write. `args_prefilled` that cannot be
   * built is a hint that is not offered; this file's rule, applied to itself.
   *
   * So the preview hints at the reading it should take FIRST, which is the
   * genuinely useful advice: a change with no before-figure has nothing to be
   * measured against, and the verdict engine reads exactly these windows.
   */
  cvl_change_preview: () => [
    {
      tool: 'cvl_kpi',
      args_prefilled: {},
      why: 'Take the before-reading now, while nothing has changed. A marker with no figures behind it has nothing to be measured against.',
    },
  ],
  cvl_change_apply: () => [
    {
      tool: 'cvl_kpi',
      args_prefilled: {},
      why: 'The change is recorded. This is the loop it exists for — read the figures now and again after the window, and the result is worked out against the date you just marked.',
    },
  ],
  cvl_change_undo: () => [
    {
      tool: 'cvl_change_preview',
      args_prefilled: {},
      why: 'The marker is gone. If it was the note or the date that was wrong rather than the change, preview a corrected one before applying it under a new key.',
    },
  ],
  // Backlog 103: the caller's own handle when it sent one, so the figures keep
  // its data_complete_through; otherwise a handle for the window explained.
  cvl_explain: (payload, ctx) => {
    const { from, to } = windowOf(payload);
    const given = ctx.args.window_handle;
    const args: Record<string, unknown> = nonEmpty(given) ? { window_handle: given } : (handleArgs(ctx, from, to) ?? {});
    if (Object.keys(args).length === 0) {
      if (typeof from === 'string') args.from = from;
      if (typeof to === 'string') args.to = to;
    }
    return [
      {
        tool: 'cvl_kpi',
        args_prefilled: args,
        why: 'The figures themselves, for the window you just had explained.',
      },
    ];
  },
};

/**
 * CVL-399 item 1 — A SKILL IS A GATE, NOT A HINT. The reads a skill is the playbook for, by that skill: their
 * `next` opens the skill FIRST and their answer names it (`skill`, appended by the transport). This door is
 * stateless (no session, transport.ts), so "already read in this conversation" cannot be known here: the gate is
 * offered on every answer, and says the agent may skip it once it has the skill. Each tool is a read this door
 * serves and is named in that skill's text (502-discover-next-hints).
 */
const RANKINGS = 'improving-search-rankings';
// CVL-597: the gate is chosen by the tool's job. The competitor reads' playbook is researching-seo-competitors (the
// door's own "who competes for a search", door-shape.ts); rankings, which decides what to fix first, comes after it.
const RANKED = [RANKINGS] as const;
const COMPETED = ['researching-seo-competitors', RANKINGS] as const;
export const SKILL_GATES: Readonly<Record<string, readonly string[]>> = {
  cvl_seo_flow: RANKED, cvl_seo_audit: RANKED, cvl_site_pages: RANKED, cvl_seo_opportunities: COMPETED,
  cvl_seo_backlinks: COMPETED, cvl_seo_rank: RANKED, cvl_seo_keywords: RANKED, cvl_seo_keyword: RANKED,
  cvl_seo_competitors: COMPETED, cvl_seo_ai: RANKED, cvl_seo_brief: RANKED, cvl_seo_agency_matrix: COMPETED,
};

/**
 * CVL-597: the reference file a skill says to load before a conclusion, read from its own pinned SKILL.md
 * (skills.gen.ts), never from a second list: the item of its reference list that says "before stating a cause or a
 * conclusion". Null when it names none, or names a file it does not ship.
 */
export function requiredReference(skill: string): string | null {
  const s = PUBLIC_SKILLS.find((p) => p.name === skill);
  const item = (s?.files['SKILL.md'] ?? '').split(/\n(?=- )|\n\n/).find((b) => /before stating a cause or a conclusion/i.test(b));
  const file = item?.match(/`(references\/[\w.-]+\.md)`/)?.[1];
  return file && s?.files[file] !== undefined ? file : null;
}

/** The reading order a gate asks for: each skill, then the reference it requires before a conclusion. */
function gateReads(toolName: string): Array<{ name: string; file?: string }> {
  return (SKILL_GATES[toolName] ?? []).flatMap((name) => {
    const file = requiredReference(name);
    return file ? [{ name }, { name, file }] : [{ name }];
  });
}

/** The `skill` field a gated tool's answer carries, or null for a tool no skill gates. */
export function skillGate(toolName: string): { name: string; read_with: string; why: string } | null {
  const [first, ...rest] = gateReads(toolName);
  if (!first) return null;
  // CVL-597: the gate names what else to read before a conclusion, so reading SKILL.md alone is never "already read".
  const then = rest.map((r) => (r.file ? `its ${r.file}` : `the ${r.name} skill`));
  return {
    name: first.name,
    read_with: SKILL_READ,
    why: `Read the ${first.name} skill first (${SKILL_READ}): it says which of these readings to trust, in what order, and what to tell the owner.`
      + (then.length ? ` Then ${then.join(', then ')} before stating a cause or a conclusion.` : '') + ' Skip each only if you have already read it in this conversation.',
  };
}

/**
 * The hints for one tool result, or `[]`. Attached at the single place every
 * tool result passes through, so a tool cannot ship without them.
 */
export async function nextHints(
  toolName: string,
  payload: unknown,
  scopedWorkspaceId: string | null,
  ctx: HintContext = { args: {}, workspaceId: null },
): Promise<NextHint[]> {
  const build = BUILDERS[toolName];
  const gate = skillGate(toolName);
  if (!build && !gate) return [];
  const visible = new Set([...visibleTools(scopedWorkspaceId).map((t) => t.name), ...SKILL_TOOLS.map((t) => t.name)]);
  // A gated tool with no builder keeps the next steps it wrote itself, after the skill.
  const own = (payload as { next?: unknown } | null)?.next;
  const rest = build ? await build(payload, ctx) : Array.isArray(own) ? (own as NextHint[]) : [];
  const first = gate
    ? gateReads(toolName).map((args, i) => ({
      tool: SKILL_READ,
      args_prefilled: args,
      why: i === 0 ? gate.why : args.file
        ? `${args.name} says to load ${args.file} before stating a cause or a conclusion. Skip it only if you have already read it in this conversation.`
        : `Then the ${args.name} skill (${SKILL_READ}). Skip it only if you have already read it in this conversation.`,
    }))
    : [];
  return [...first, ...rest].filter((hint) => visible.has(hint.tool));
}

/** The tools that have hint builders, for the registry test. */
export const HINTED_TOOLS: readonly string[] = Object.keys(BUILDERS);
