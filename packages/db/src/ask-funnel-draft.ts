/**
 * CVL-770 ITEM 5a — THE FUNNEL ASK DRAFTED, HANDED TO THE OWNER TO SAVE (owner, 3 Nov: "Why can't it create a funnel?
 * Instead of solving the problem you just cancelled it").
 *
 * Ask may not save a funnel from the pane: SEC-02 refuses a change once the conversation read others' text, and the
 * step credential reads only (0534). So the funnel it drafted (the arguments of its refused cvl_create_funnel call) is
 * put on that step's owner line, `visible.funnel_draft`, by the worker that ran the step (ask-loop-worker.ts). The
 * pane offers "Create this funnel", which opens Funnels, Make your own, filled in; the owner checks it and presses the
 * room's own Save (POST /connect/funnels: their session, their `experiments` right). Nothing here writes a funnel.
 *
 * ALL OR NOTHING, BY THE STORE'S OWN RULES: the arguments go through funnels.ts normaliseFunnelName and normaliseSteps,
 * the rules every saved funnel passes, plus a new funnel's two-step floor (funnelStore.js savePlan). An invalid proposal
 * is no draft at all, never a partial one, and the answer then says where to make it, as before.
 *
 * Only the tool's own fields are read (event, path, method). The draft may come from a conversation that read
 * stranger text (that is why SEC-02 refused the save); it is shown to the owner field by field before anything is
 * saved, exactly as if they had typed it.
 */
import type { FunnelDraft, StepVisible } from './ask-runner-contract';
import { normaliseFunnelName, normaliseSteps } from './funnels';

/** A new funnel needs two steps to show where people drop out (funnelStore.js savePlan, the tool's own schema). */
export const MIN_DRAFT_STEPS = 2;

const textOrNone = (v: unknown) => v === undefined || v === null || typeof v === 'string';

/**
 * Hidden text in a name or a page filter refuses the draft (the press card's rule, the Orch's security pass of #2142):
 * control (Cc, except tab and newline), format (Cf: zero-width and right-to-left marks), private-use (Co), unassigned
 * (Cn) and lone surrogate (Cs) characters. An owner may still type them by hand; only what Ask drafted is refused.
 */
const HIDDEN = /(?![\t\n])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}]/u;
const hidden = (v: unknown) => typeof v === 'string' && HIDDEN.test(v);

/** The funnel in cvl_create_funnel's arguments ({ name, steps: [{ event, path?, method? }] }), or null. */
export function funnelDraft(args: unknown): FunnelDraft | null {
  if (typeof args !== 'object' || args === null || Array.isArray(args)) return null;
  const { name, steps } = args as { name?: unknown; steps?: unknown };
  if (!Array.isArray(steps) || steps.length < MIN_DRAFT_STEPS || hidden(name)) return null;
  const rows: Array<{ eventKey: string; pathContains: string | null; method: string | null }> = [];
  for (const raw of steps) {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const { event, path, method } = raw as { event?: unknown; path?: unknown; method?: unknown };
    if (typeof event !== 'string' || !textOrNone(path) || !textOrNone(method) || hidden(path)) return null;
    rows.push({ eventKey: event, pathContains: (path as string | null | undefined) ?? null, method: (method as string | null | undefined) ?? null });
  }
  try {
    const clean = normaliseSteps(rows);
    return { name: normaliseFunnelName(name), steps: clean.map((s) => ({ eventKey: s.eventKey, pathContains: s.pathContains, method: s.method })) };
  } catch {
    return null;
  }
}

interface CallLike { tool?: unknown; ok?: unknown; args_from_model?: unknown; card?: unknown }

/**
 * The draft of a step's refused cvl_create_funnel call (the last one), from the step's tool calls as the trail records
 * them (ask-loop-call.ts CallTrail), or null: no such call, or one that ran (the funnel exists; nothing to hand over), or
 * one that became a press card (CVL-770, Apply live 4 Nov: Apply offers it; 5a beside it offered the same change twice).
 */
export function refusedFunnelDraft(output: unknown): FunnelDraft | null {
  const calls = (output as { tool_calls?: unknown } | null)?.tool_calls;
  if (!Array.isArray(calls)) return null;
  const mine = (calls as CallLike[]).filter((c) => c?.tool === 'cvl_create_funnel');
  if (mine.length === 0 || mine.some((c) => c.ok === true || c.card === true)) return null;
  return funnelDraft(mine[mine.length - 1]!.args_from_model);
}

/** A step's result with its funnel draft on the owner line, or the same result when it has none. */
export function withFunnelDraft<R extends { visible: StepVisible | null; output: unknown }>(result: R): R {
  if (result.visible === null) return result;
  const draft = refusedFunnelDraft(result.output);
  return draft ? { ...result, visible: { ...result.visible, funnel_draft: draft } } : result;
}
