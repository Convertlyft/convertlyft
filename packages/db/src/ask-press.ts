/**
 * CVL-770 item 5 (S24) S2a — A PRESS TOKEN RUNS ITS OWN CHANGE, ONCE, AND NOTHING ELSE (security review of #2141: H1 and
 * item 3). A press token is an API token whose row carries `ask_press_id` (0560: only ask_mint_press_credential sets
 * it). Both MCP doors resolve every credential at one choke point (their resolvePrincipal); there a press token is
 * refused unless the request is an MCP tools/call, and that call passes this check: the tool and the digest of its
 * arguments, as received, are the card's, and the token is spent in the same statement (ask_press_token_check). The
 * doors connect as the owner, so the database cannot make them call it: this module, and the tests and mutants of
 * both doors, are where that is enforced.
 */
import type { TokenStore } from './api-tokens';
import { presentedTokenParts } from './api-tokens';
import { argsDigest } from './ask-tool-gate';

/** ok: the call may run once; `tagUntrusted` (H2) says whether what it stores was shaped by other people's text. */
export type PressCheck = { ok: true; tagUntrusted: boolean } | { ok: false; code: string };

/**
 * The single-use check for one MCP tools/call by a press token. `args` are the call's `arguments` exactly as received,
 * before any door rewrites them (the digest is the card's, over what was sent).
 */
export async function pressTokenCheck(db: TokenStore, presented: string, tool: unknown, args: unknown): Promise<PressCheck> {
  const parts = presentedTokenParts(presented);
  const sent = args === undefined ? {} : args;
  if (!parts || typeof tool !== 'string' || typeof sent !== 'object' || sent === null || Array.isArray(sent)) {
    return { ok: false, code: 'bad_call' };
  }
  // M3 (Ask Builder, review of #2150): the live door rewrites a day-only from/to/since/until after this check
  // (checkArguments; zonedDayArgs, as a press token is a step token), so a press carrying one would run other args than
  // its card showed. An instant passes unchanged, so the card carries instants; a day is refused here, unspent.
  const dated = sent as Record<string, unknown>;
  if (shapeRefused(tool, dated)) return { ok: false, code: 'unknown_argument' };
  if (DATE_ARGS.some((k) => typeof dated[k] === 'string' && DAY_ONLY.test(dated[k] as string))) return { ok: false, code: 'day_argument' };
  const [row] = await db.query<{ code: string; tag_untrusted: boolean | null }>(
    'select code, tag_untrusted from ask_press_token_check($1, $2, $3, $4)',
    [parts.tokenId, parts.secretHash, tool, argsDigest(tool, sent as Record<string, unknown>)],
  );
  return row?.code === 'ok' ? { ok: true, tagUntrusted: row.tag_untrusted === true } : { ok: false, code: row?.code ?? 'no_answer' };
}

/** The refusal a door gives a press token outside the one call it may make. */
/**
 * Orch's security pass on #2154 (MEDIUM 1): what runs is exactly what the card showed. The live door's cvl_create_funnel
 * takes `name` and `steps` of {event, path, method} only; toFunnelSteps would read an alias (eventKey, pathContains) and
 * drop any other key, so the card could show one thing and run another. Such a call is refused here, unspent.
 */
const PRESS_SHAPES: Readonly<Record<string, { top: readonly string[]; step: readonly string[] }>> = {
  cvl_create_funnel: { top: ['name', 'steps'], step: ['event', 'path', 'method'] },
};
/** The press allow-list, as 0560's ask_press_allowed_scopes has it: the only tools a card is ever made for. */
export const PRESS_TOOLS: ReadonlySet<string> = new Set(['cvl_remember', 'cvl_create_funnel']);

/** A call's args in the exact shape its press tool takes (S3b's recordCard refuses the rest, as the door does). */
export const pressShapeOk = (tool: string, args: Record<string, unknown>): boolean => !shapeRefused(tool, args);

function shapeRefused(tool: string, args: Record<string, unknown>): boolean {
  if (!Object.hasOwn(PRESS_SHAPES, tool)) return false;
  const shape = PRESS_SHAPES[tool]!;
  if (Object.keys(args).some((k) => !shape.top.includes(k))) return true;
  const steps = args.steps;
  return !Array.isArray(steps) || steps.some((s) =>
    typeof s !== 'object' || s === null || Array.isArray(s) || Object.keys(s).some((k) => !shape.step.includes(k)));
}

/** The door's date arguments (archive door-shape.ts DATE_KEYS), and a day with no time. */
export const DATE_ARGS = ['from', 'to', 'since', 'until'] as const;
const DAY_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** apps/mcp-server refuses every press token before any check (it drafts writes; it never runs one). */
export const PRESS_WRONG_DOOR = {
  status: 403,
  error: 'this credential makes one change through Convertlyft’s live door only',
  code: 'press_wrong_door',
} as const;

export const PRESS_TOKEN_REST = {
  status: 403,
  error: 'this credential makes one change Ask was pressed for, through the MCP door only',
  code: 'press_token_rest',
} as const;

/** The refusal a door gives a press token whose call is not its card's (or was already made). */
export const pressRefused = (code: string) => ({
  status: 403,
  error: `this credential cannot make that change (${code})`,
  code: 'press_refused',
} as const);
