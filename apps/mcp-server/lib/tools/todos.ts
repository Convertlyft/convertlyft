/**
 * WHAT TO DO, THROUGH THE MACHINE DOOR (CVL-388 S9, Appendix B).
 *
 *   cvl_todos_list   board:read   one tab of the to-dos, the count per tab, Checks delayed
 *   cvl_todo_detail  board:read   one to-do with what found it, and the "Do it with your AI" prompt
 *   cvl_todo_mark    board:write  the owner's mark: a PREVIEW unless the call says dry_run:false
 *   cvl_todo_add     board:write  the owner's own to-do (S9-3): a PREVIEW unless the call says dry_run:false
 *
 * ONE IMPLEMENTATION: packages/db/src/todos-read.ts, the reads and marks the What to do room makes
 * (apps/connect-server/lib/todo-routes.ts). A mark is only ever one of MARKS, so this door can never
 * set Confirmed fixed or Came back: those are the to-do engine's (todos.ts).
 *
 * `todoList` and `todoDetailPayload` are also what cvl_watch (area urgent) and the
 * convertlyft://todos/{id} resource answer with, on both doors.
 */
import { asUntrustedData } from '../../../../packages/db/src/untrusted';
import { TODO_WORDS as W } from '../../../../packages/db/src/owner-words';
import { MARKS, MarkContended, MarkNotOffered, TABS, addOwnTodo, listTodos, markTodo, marksFor, todoDetail, type TodoMark, type TodoRow, type TodoTab } from '../../../../packages/db/src/todos-read';
import type { MarkDriver } from '../../../../packages/db/src/insight/mark';
import { spec, ToolFailure, type McpTool, type ToolContext } from '../registry';
import { claimRecheck } from '../../../../packages/db/src/todos-confirm';
import { isFlagOn } from '../../../../packages/db/src/runtime-flags';
import { recheckClaim } from '../../../web/todo-recheck.mjs';

type Args = Record<string, unknown>;

/** At most this many to-dos in one answer; counts gives every tab's size. */
export const LIST_MAX = 20;
const ASK = 'Show the owner this preview and ask before applying. Apply only on their yes in this chat, with dry_run:false.';

/** A to-do's status in owner words (CVL-649 S5.3: Ask's citation sheet says its status in these, or not at all). */
export const TODO_STATE_WORDS: Record<string, string> = {
  to_do: W.toDo, later: W.later, not_a_problem: W.notAProblem, fix_claimed: W.fixChecking,
  confirmed_fixed: W.confirmedFixed, came_back: W.cameBack, gone: 'Gone: the last check no longer found it',
};


const rowOf = (r: TodoRow) => ({ ...r, state: TODO_STATE_WORDS[r.status] ?? r.status });

/** One tab of the to-dos, as every door answers it. */
export async function todoList(db: MarkDriver, ws: string, tab: TodoTab = 'to_do', area: string | null = null) {
  const list = await listTodos(db, ws, { tab, area });
  return { ...list, todos: list.todos.slice(0, LIST_MAX).map(rowOf) };
}

function tabOf(v: unknown): TodoTab {
  if (v === undefined || v === null) return 'to_do';
  if (!(TABS as readonly unknown[]).includes(v)) throw new ToolFailure(`tab must be one of: ${TABS.join(', ')}.`, { code: 'bad_tab', allowed: TABS });
  return v as TodoTab;
}

function areaOf(v: unknown): string | null {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string' || v.length > 40) throw new ToolFailure('area is a short name like "urgent" or "errors", at most 40 characters.', { code: 'bad_area' });
  return v;
}

function idOf(v: unknown): string {
  if (typeof v !== 'string' || v === '') throw new ToolFailure('todo_id is the id cvl_todos_list gives a to-do.', { code: 'bad_todo_id' });
  return v;
}

const notFound = (id: string) =>
  new ToolFailure(`This site has no to-do ${id}. cvl_todos_list gives the ids, tab by tab.`, { code: 'not_found', next: [{ tool: 'cvl_todos_list', args_prefilled: {} }] });

/** "Do it with your AI": fixed copy, the id, and the title fenced as data — never interpolated bare. */
export function aiPrompt(todo: { id: string; title: string | null; area: string }): string {
  return [
    `Open Convertlyft to-do ${todo.id} (area ${todo.area}) with cvl_todo_detail and read what found it.`,
    'Tell me the one change to make and how to check it worked. Convertlyft never changes the site: I make the change.',
    'When I have made it, preview cvl_todo_mark with mark fix_claimed and a note saying what changed, and apply it on my yes.',
    ...(todo.title ? ['', 'Its title, as the site gave it:', asUntrustedData('to-do title (from the site and its visitors)', todo.title)] : []),
  ].join('\n');
}

/** One to-do, as the tool and the convertlyft://todos/{id} resource answer it; null when not this site's. */
export async function todoDetailPayload(db: MarkDriver, ws: string, id: string) {
  const row = await todoDetail(db, ws, id);
  if (!row) return null;
  const marks = marksFor(row.status);
  return {
    evidence: 'indexed' as const,
    todo: rowOf(row),
    ai_prompt: aiPrompt(row),
    marks,
    ...(marks.length ? { next: [{ tool: 'cvl_todo_mark', args_prefilled: { todo_id: row.id, mark: marks[0], dry_run: true }, why: 'Preview the owner’s mark. Nothing changes until they say yes and you send dry_run:false.' }] } : {}),
  };
}

/** CVL-399 item 3: a to-do's playbook section ('skill#PB-ID', insight contract) as a cvl_skill_read call, or null. */
export function playbookHint(row: TodoRow) {
  const ref = row.finding?.contract?.playbook;
  const m = typeof ref === 'string' ? /^([a-z0-9-]+)#(PB-[A-Z0-9-]+)$/.exec(ref) : null;
  return m ? { tool: 'cvl_skill_read', args_prefilled: { name: m[1]!, section: m[2]! }, why: `The playbook for the first to-do (${m[1]} ${m[2]}): how to work it, read before deciding the fix.` } : null;
}

export const todosList: McpTool = {
  ...spec('cvl_todos_list'),
  async run(ctx: ToolContext, args: Args) {
    const list = await todoList(ctx.db, ctx.workspaceId, tabOf(args.tab), areaOf(args.area));
    const first = list.todos[0];
    const playbook = first ? playbookHint(first) : null;
    return {
      evidence: 'indexed' as const,
      ...list,
      shown: list.todos.length,
      ...(first ? { next: [...(playbook ? [playbook] : []), { tool: 'cvl_todo_detail', args_prefilled: { todo_id: first.id }, why: 'The first to-do in full: what found it, and what to do with your AI.' }] } : {}),
    };
  },
};

export const todoDetailTool: McpTool = {
  ...spec('cvl_todo_detail'),
  async run(ctx: ToolContext, args: Args) {
    const id = idOf(args.todo_id);
    const out = await todoDetailPayload(ctx.db, ctx.workspaceId, id);
    if (!out) throw notFound(id);
    return out;
  },
};

function sentenceFor(mark: TodoMark, days: number): string {
  if (mark === 'later') return `Hide it as ${W.later} for ${days} ${days === 1 ? 'day' : 'days'}, then back in ${W.toDo}`;
  if (mark === 'not_a_problem') return `Mark it ${W.notAProblem}: hidden, and not raised again`;
  if (mark === 'fix_claimed') return `Mark it “${W.fixClaimed}”: ${W.fixChecking} in ${W.fixed} until the next check confirms it`;
  return `Put it ${W.backToDo}`;
}

export const todoMarkTool: McpTool = {
  ...spec('cvl_todo_mark'),
  async run(ctx: ToolContext, args: Args) {
    const id = idOf(args.todo_id);
    const mark = args.mark as TodoMark;
    if (!(MARKS as readonly unknown[]).includes(mark)) {
      throw new ToolFailure(`mark must be one of: ${MARKS.join(', ')}. ${W.confirmedFixed} and ${W.cameBack} are the checks’ own.`, { code: 'bad_mark', allowed: MARKS });
    }
    const note = typeof args.note === 'string' && args.note.trim() ? args.note.slice(0, 500) : null;
    const days = Math.min(Math.max(Math.round(typeof args.snooze_days === 'number' ? args.snooze_days : 7), 1), 90);
    const row = await todoDetail(ctx.db, ctx.workspaceId, id);
    if (!row) throw notFound(id);
    const offered = marksFor(row.status);
    if (!offered.includes(mark)) throw notOffered(row.status, offered);
    const head = { evidence: 'indexed' as const, todo_id: id, before: row.status, after: mark, sentence: sentenceFor(mark, days) };
    if (args.dry_run !== false) {
      const { fields: _fields, ...rest } = args;
      return { ...head, dry_run: true, applied: false, next: [{ tool: 'cvl_todo_mark', args_prefilled: { ...rest, dry_run: false }, why: ASK }] };
    }
    const done = await markTodo(ctx.db, ctx.workspaceId, id, mark, { snoozeDays: days, note, by: 'mcp' }).catch((error) => {
      // Marked elsewhere between the read above and this write: the module's refusal, in this door's words.
      if (error instanceof MarkNotOffered) throw notOffered(error.status, error.allowed);
      // Review of #1616: the to-do kept changing under every write; the agent's to try again, not "a fault on our side".
      if (error instanceof MarkContended) {
        throw new ToolFailure('That did not save: the to-do kept changing while it was being marked. Try again.', { code: 'mark_contended' });
      }
      throw error;
    });
    if (!done) throw notFound(id);
    // CVL-461 S10: the re-check's verdict, append-only (seo_todo_confirm_from_recheck; the dashboard's mark does the same).
    const recheck = mark === 'fix_claimed'
      ? await claimRecheck(ctx.db as never, ctx.workspaceId, id, { recheckClaim, isFlagOn: isFlagOn as never, env: process.env })
        .catch((error) => { console.error('[cvl_todo_mark] re-check after the claim failed:', (error as Error)?.message); return null; })
      : null;
    // The snooze end and the undo come from the module, as the dashboard's answer does.
    return {
      ...head, dry_run: false, applied: true,
      snooze_until: done.snooze_until,
      undo: done.undo ? { tool: 'cvl_todo_mark', args: { todo_id: id, mark: done.undo, dry_run: false } } : null,
      ...(recheck ? { recheck } : {}),
    };
  },
};

function notOffered(status: string, allowed: TodoMark[]): ToolFailure {
  return new ToolFailure(
    `This to-do is ${TODO_STATE_WORDS[status] ?? status}, so it takes ${allowed.length ? allowed.join(' or ') : 'no mark now'}.`,
    { code: 'mark_not_offered', status, allowed },
  );
}

/** S9-3, "Add a to-do": the owner's own to-do. The same trim and 300-character rule as addOwnTodo. */
export const todoAddTool: McpTool = {
  ...spec('cvl_todo_add'),
  async run(ctx: ToolContext, args: Args) {
    const title = typeof args.title === 'string' ? args.title.trim().replace(/\s+/g, ' ') : '';
    if (!title || title.length > 300) throw new ToolFailure('title is what needs doing, in a sentence of 1 to 300 characters.', { code: 'bad_title' });
    const head = { evidence: 'indexed' as const, title, sentence: `Add “${title}” to ${W.toDo} as ${W.yourTodo.toLowerCase()}` };
    if (args.dry_run !== false) {
      const { fields: _fields, ...rest } = args;
      return { ...head, dry_run: true, applied: false, next: [{ tool: 'cvl_todo_add', args_prefilled: { ...rest, dry_run: false }, why: ASK }] };
    }
    const row = await addOwnTodo(ctx.db, ctx.workspaceId, { title });
    if (!row) throw new ToolFailure('The to-do was not added. Try again.', { code: 'not_added' });
    return { ...head, dry_run: false, applied: true, todo: rowOf(row) };
  },
};
