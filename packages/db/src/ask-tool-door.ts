/**
 * THE TOOL DOOR — the one way Ask's loop reads or changes a site (CVL-646, Ask S3; epic CVL-636).
 *
 * The worker (cvl_ask_worker) holds no analytics table and no member credential (Orchestrator, 10-31). Every tool the
 * loop runs goes through this interface; what is behind it is S4's (CVL-648): a door that re-derives the step's
 * authority from (workspaceId, memberId) against live seat and scope rows, mints a credential for that step only, and
 * calls the tool through the MCP door over HTTP. S3 owns this type and the fake below, and nothing else here.
 *
 *   call(tool, args, ctx) → the tool's result: its structured payload, or a refusal in our words.
 *
 * The payload is the catalogue tool's own run result (see ToolDoorResult): rows with their window, evidence and links.
 * The loop turns it into citable figures (ask-citations.ts buildCitations), so a figure in an answer is one this call
 * returned. A door never throws for a refusal; when it throws, the loop records the call as refused.
 */

/** Who is asking, and for which step: what the door derives authority from. Never a credential. */
export interface ToolDoorCtx {
  workspaceId: string;
  /** The account that asked: ask_turns.member_id, through the step's derived authority (S4), never the step's input. */
  memberId: string;
  turnId: string;
  stepNo: number;
}

/**
 * One field of a result that holds a stranger's words (S4's UntrustedMark, ask-untrusted-marks.ts): where it is, as
 * `rows[2].title`, and what kind of text it is. Structural, so S4's marks are assignable without an import.
 */
export interface ToolDoorMark {
  path: string;
  kind: string;
}

/** A change that waits for the owner's press (S4's PressCard, ask-tool-gate.ts), with the exact text it would write. */
export interface ToolDoorPressCard {
  tool: string;
  /** CVL-770 S24 (S3b): the args the card is for, exactly as sent. */
  args?: Record<string, unknown>;
  writes: Array<{ field: string; text: string }>;
  argsDigest: string;
  /** `always`: this tool always needs a press. `untrusted`: the conversation read a stranger's text. */
  why: 'always' | 'untrusted';
  /** CVL-770 S24 (S3b): a card the owner can press was stored for it (recordCard), so Apply is on screen. */
  recorded?: boolean;
}

/**
 * What this site cannot be measured for (ask-coverage.ts coverageLimits), as S4's door reads it: the citation ids that
 * must not be cited (e.g. `kpi.converted_sessions` with no purchase step set up) and the lines said in the same breath.
 * Plain JSON, so it crosses the door's HTTP hop.
 */
export interface ToolDoorLimits {
  blocked: string[];
  lines: string[];
}

/**
 * THE PAYLOAD IS THE CATALOGUE TOOL'S OWN RUN RESULT (review #3): what the tool's `run` in apps/mcp-server's catalogue
 * returns — the value runAskTools gets in process, and what S4's door returns. Tools whose MCP contract is still the
 * archived registry's are refused by S4's door until S5 makes one code path. `code`, `pressCard`, `marks` and `limits`
 * are S4's (optional here, so the fake and NO_DOOR need none of them).
 */
export type ToolDoorResult =
  | { ok: true; payload: unknown; marks?: ToolDoorMark[]; limits?: ToolDoorLimits }
  | { ok: false; refusal: string; code?: string; pressCard?: ToolDoorPressCard; marks?: ToolDoorMark[] };

export interface ToolDoor {
  call(tool: string, args: Record<string, unknown>, ctx: ToolDoorCtx): Promise<ToolDoorResult>;
}

/**
 * The door the worker runs with until S4's lands: every call refused, in plain words. Fails closed — the loop then
 * answers from nothing read, and its checks keep that answer from carrying a figure.
 */
export const NO_DOOR: ToolDoor = {
  async call(tool) {
    return { ok: false, refusal: `${tool} cannot be read yet: the tool door is not connected` };
  },
};

/** One call a fake door received, in order. */
export interface FakeDoorCall {
  tool: string;
  args: Record<string, unknown>;
  ctx: ToolDoorCtx;
}

type FakeAnswer = ToolDoorResult | ((args: Record<string, unknown>, ctx: ToolDoorCtx) => ToolDoorResult | Promise<ToolDoorResult>);

/**
 * A door for tests: each tool answers what the table says, and every call is recorded with its arguments and context.
 * A tool the table does not name is refused (fails closed), never answered with an empty payload.
 */
export function fakeToolDoor(table: Readonly<Record<string, FakeAnswer>>): ToolDoor & { calls: FakeDoorCall[] } {
  const calls: FakeDoorCall[] = [];
  return {
    calls,
    async call(tool, args, ctx) {
      calls.push({ tool, args, ctx });
      const answer = Object.hasOwn(table, tool) ? table[tool] : undefined;
      if (answer === undefined) return { ok: false, refusal: `${tool} is not a tool this door can run` };
      return typeof answer === 'function' ? answer(args, ctx) : answer;
    },
  };
}
