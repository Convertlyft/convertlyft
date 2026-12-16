/**
 * THE REAL TOOL DOOR (CVL-648, Ask S4): Ask's tool calls, through the one tool check, on the step's own credential,
 * over HTTP to the MCP door's workspace-scoped endpoint (`<ASK_MCP_URL>/mcp/w/<workspace_id>`). The worker's database
 * role never reads an analytics table: every row Ask sees comes through here (BUILD-RULES, worker DB role).
 *
 * ONE DOOR PER STEP. The worker builds it with the step's lease and the authority it derived (ask-step-credential.ts).
 * Every call:
 *   1. checks the call's workspace and member are the step's own (epic step 14: the workspace is checked on every
 *      tool call). A mismatch is refused before anything is minted or sent.
 *   2. runs the tool check (ask-tool-gate.ts): safety fields, presses, the fetch rule, workspace figures in queries.
 *      Every search query and fetch URL lands in `record().outbound`, refused or not.
 *   3. mints the step credential on the first call (read scopes only, ending at the lease), and reuses it after.
 *      A mint the live seat refuses ends with `access_revoked` and the reason.
 *   4. calls the tool. Its result's untrusted fields are marked; a marked result marks the conversation (in memory,
 *      and on the turn through ask_mark_turn_untrusted) and every later change needs a fresh press.
 * `close()` revokes the credential. The worker calls it on every exit (ask-worker.ts runOnce also revokes the step's
 * credentials in its finally, so a handler that forgets cannot leave one live).
 *
 * The token never enters a log line, an error, a record or a result.
 */
import type { ToolRow } from './ask-figures';
import { checkCall, type OutboundEntry, type Press, type PressCard } from './ask-tool-gate';
import type { ToolDoor, ToolDoorCtx, ToolDoorLimits } from './ask-tool-door';
import { coverageLimits, type Coverage } from './ask-coverage-limits';
import { absorb, markResult, TRUSTED, type Provenance, type UntrustedMark } from './ask-untrusted-marks';
import {
  markTurnUntrusted,
  mintStepCredential,
  revokeStepCredential,
  type Authority,
  type CredentialStore,
  type StepLease,
} from './ask-step-credential';
import { safetyOf } from './ask-tool-safety';

export interface McpDoorDeps {
  db: CredentialStore;
  lease: StepLease;
  authority: Extract<Authority, { ok: true }>;
  /** The MCP door's origin, ASK_MCP_URL (https; http only for a loopback test server). */
  mcpUrl: string;
  /** The owner's question(s) in this conversation: their figures are theirs, not the site's to protect. */
  questions: string[];
  /**
   * This conversation's earlier tool rows, every step's (S3's loop carries them). Required: the model picks a step's
   * calls before it sees that step's results, so a figure can only leave in a LATER step's query or URL, and only these
   * rows let that step's door see it (review S3/S4 MEDIUM 2).
   */
  trail: ToolRow[];
  /**
   * The owner's press for this call, when S24's press card has one. None by default: changes then wait. A press runs
   * one call on this door (its id is then spent), in its own turn, within PRESS_TTL_MS (ask-tool-gate.ts).
   */
  pressFor?: (tool: string, args: Record<string, unknown>) => Press | null;
  /**
   * CVL-770 S24 (S3b, M7): set only on a turn whose first step said Apply is on. When the gate holds a press tool's call
   * for the owner's press, the card is stored (ask-press-record.ts); `callNo` numbers this door's calls in the step.
   */
  recordCard?: (card: { tool: string; args: Record<string, unknown>; why: 'always' | 'untrusted' }, callNo: number) =>
    Promise<{ ok: true; cardId: string } | { ok: false; reason: string }>;
  /** S2 (CVL-645): the step's deadline (StepContext.signal). A call in flight is aborted with it. */
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

/**
 * S3's ToolDoorResult (ask-tool-door.ts), plus what the tool check knows: the refusal's stable `code`, the press card
 * when a change waits for a press, and the result's untrusted marks. Assignable to ToolDoorResult, so this door is a
 * ToolDoor as S3 wrote it.
 */
export type McpDoorResult =
  | { ok: true; payload: unknown; marks: UntrustedMark[]; limits?: ToolDoorLimits }
  | { ok: false; refusal: string; code: string; pressCard?: PressCard; marks: UntrustedMark[] };

export interface McpDoor extends ToolDoor {
  call(tool: string, args: Record<string, unknown>, ctx: ToolDoorCtx): Promise<McpDoorResult>;
  record(): DoorRecord;
  close(): Promise<number>;
}

export interface DoorRecord {
  calls: Array<{ tool: string; ok: boolean; code?: string; marks: UntrustedMark[] }>;
  outbound: OutboundEntry[];
  conversation: Provenance;
}


/**
 * The door's settings from the worker's environment. CVL-649 S5.3: no ASK_MCP_CATALOGUE any more; production's door
 * answers every name Ask reads in the shape Ask's readers read, so no name is refused for its shape.
 */
export function mcpDoorConfig(env: Record<string, string | undefined>): { mcpUrl: string } {
  return { mcpUrl: env.ASK_MCP_URL ?? '' };
}

/** ASK_MCP_URL, checked: https anywhere, http only on loopback. Null when it is not usable. */
export function mcpOrigin(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const loopback = u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * CVL-649 S5.2 (review #2018 HIGH-1) — the readings whose figures can be counts over a window nobody watched, or a
 * conversion nobody defined. The door hands the loop what this site cannot be measured for with each of their results
 * (`limits`), as the in-process Chat applies readCoverage: production's cvl_kpi counts 0 visits for a month before
 * the first event, and that zero is missing data.
 */
export const COVERAGE_READINGS: ReadonlySet<string> = new Set(['cvl_kpi', 'cvl_sessions_summary']);

const NOT_READ: Coverage = { firstEventAt: null, neverStamped: [], unreachable: [], read: false };
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/**
 * The Coverage in production's cvl_workspaces_list answer for this workspace: its first event ever (of any kind: the
 * in-process reader's firstEventAt leaves out internal and bot-filtered events) and its funnel wiring. Anything else,
 * or no row for the workspace, is NOT read, which withholds the conversion figures (coverageLimits fails closed).
 */
export function coverageFromWorkspaces(payload: unknown, workspaceId: string): Coverage {
  const rows = (payload as { workspaces?: unknown } | null)?.workspaces;
  if (!Array.isArray(rows)) return NOT_READ;
  const row = rows.find((w) => w && typeof w === 'object' && ((w as { workspace_id?: unknown }).workspace_id ?? (w as { id?: unknown }).id) === workspaceId) as
    | { first_event_at?: unknown; funnel_wiring?: { never_stamped_stages?: unknown; unreachable_stages?: unknown } }
    | undefined;
  const wiring = row?.funnel_wiring;
  const first = row?.first_event_at;
  if (!wiring || !strings(wiring.never_stamped_stages) || !strings(wiring.unreachable_stages)) return NOT_READ;
  if (!(first === null || (typeof first === 'string' && !Number.isNaN(Date.parse(first))))) return NOT_READ;
  return { firstEventAt: first, neverStamped: wiring.never_stamped_stages, unreachable: wiring.unreachable_stages, read: true };
}

/** The window a reading counted over, when it says one (`from` and `to`); all time and no window are null. */
function windowOf(payload: unknown): { from: string; to: string } | null {
  const w = (payload as { window?: unknown } | null)?.window as { from?: unknown; to?: unknown } | undefined;
  return w && typeof w === 'object' && typeof w.from === 'string' && typeof w.to === 'string' ? { from: w.from, to: w.to } : null;
}

/**
 * One tools/call's answer. On a failure, `status` is the HTTP status (0 when the door was not reached), and `via` is
 * where it failed (CVL-770 S24's press step tells a refusal before the tool ran from an answer it cannot read):
 * `network` unreached · `http` a non-2xx · `rpc` a JSON-RPC error (`dataCode`: its data.code) · `unreadable` a 2xx with
 * neither result nor error · `tool` the tool's own isError result.
 */
export type ToolCallAnswer =
  | { ok: true; payload: unknown }
  | { ok: false; code: string; text: string; status: number; via: 'network' | 'http' | 'rpc' | 'unreadable' | 'tool'; dataCode?: string };

/**
 * One tools/call over HTTP to the MCP door: the payload, or a refusal with its code and text. Shared by this door and
 * CVL-770 S24's press step (ask-press-step.ts), which makes exactly one call with a press token.
 */
export async function mcpToolCall(o: {
  origin: string; workspaceId: string; bearer: string; tool: string; args: Record<string, unknown>; id: number;
  timeoutMs: number; signal?: AbortSignal; fetchImpl: typeof fetch;
}): Promise<ToolCallAnswer> {
  let res: Response;
  try {
    res = await o.fetchImpl(`${o.origin}/mcp/w/${o.workspaceId}`, {
      method: 'POST',
      headers: { authorization: `Bearer ${o.bearer}`, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: o.id, method: 'tools/call', params: { name: o.tool, arguments: o.args } }),
      signal: o.signal ? AbortSignal.any([AbortSignal.timeout(o.timeoutMs), o.signal]) : AbortSignal.timeout(o.timeoutMs),
    });
  } catch {
    return { ok: false, code: 'door_unreachable', text: '', status: 0, via: 'network' };
  }
  const body = (await res.json().catch(() => null)) as
    | { result?: { isError?: boolean; structuredContent?: unknown; content?: Array<{ text?: string }> }; error?: { message?: string }; code?: string }
    | null;
  if (!res.ok || !body?.result) {
    const code = body?.code ?? (body?.error ? 'door_error' : `http_${res.status}`);
    const dataCode = (body?.error as { data?: { code?: unknown } } | undefined)?.data?.code;
    const via = !res.ok ? 'http' : body?.error ? 'rpc' : 'unreadable';
    return { ok: false, code, text: '', status: res.status, via, ...(typeof dataCode === 'string' ? { dataCode } : {}) };
  }
  const text = body.result.content?.map((c) => c.text ?? '').join('\n') ?? '';
  if (body.result.isError) {
    const code = (body.result.structuredContent as { code?: unknown } | undefined)?.code;
    return { ok: false, code: typeof code === 'string' ? code : 'tool_refused', text, status: res.status, via: 'tool' };
  }
  if (body.result.structuredContent !== undefined) return { ok: true, payload: body.result.structuredContent };
  try {
    return { ok: true, payload: JSON.parse(text) };
  } catch {
    return { ok: true, payload: text };
  }
}

export function createMcpDoor(deps: McpDoorDeps): McpDoor {
  const now = deps.now ?? (() => new Date());
  const fetchImpl = deps.fetchImpl ?? fetch;
  const origin = mcpOrigin(deps.mcpUrl);
  const trail: ToolRow[] = [...deps.trail];
  const rec: DoorRecord = { calls: [], outbound: [], conversation: deps.authority.untrusted ? { untrusted: true, kinds: [] } : TRUSTED };
  // A turn already untrusted when the step began: a press must come after this step started.
  let lastMarkAt: string | null = deps.authority.untrusted ? now().toISOString() : null;
  let credential: { token: string; expiresAt: number } | null = null;
  // The presses this door has let a call through on: each runs one call.
  const spentPresses = new Set<string>();
  let minted = false;
  let siteHost: string | null | undefined;
  let coverage: Promise<Coverage> | null = null;
  let workspacesRead: ReturnType<typeof rpc> | null = null;
  let rpcId = 0;
  let cardCalls = 0;

  const refuse = (code: string, refusal: string, extra: Partial<McpDoorResult> = {}): McpDoorResult =>
    ({ ok: false, code, refusal, marks: [], ...extra }) as McpDoorResult;

  // CVL-770 cut #3: a step's plain reads start together, so two first calls can arrive at once. They share the mint in
  // flight: a second mint would revoke the token the first call is using (0534 keeps one live token per step).
  let minting: Promise<{ ok: true; token: string } | { ok: false; reason: string }> | null = null;
  function token(): Promise<{ ok: true; token: string } | { ok: false; reason: string }> {
    if (credential && credential.expiresAt - now().getTime() > 5_000) return Promise.resolve({ ok: true, token: credential.token });
    return (minting ??= (async () => {
      const m = await mintStepCredential(deps.db, deps.lease);
      if (!m.ok) return { ok: false as const, reason: m.reason };
      minted = true;
      credential = { token: m.token, expiresAt: Date.parse(m.expiresAt) };
      return { ok: true as const, token: m.token };
    })().finally(() => { minting = null; }));
  }

  /** One tools/call over HTTP. Returns the payload, or a refusal with its text. */
  function rpc(tool: string, args: Record<string, unknown>, bearer: string): Promise<ToolCallAnswer> {
    const timeoutMs = Math.max(1_000, (credential?.expiresAt ?? now().getTime()) - now().getTime());
    return mcpToolCall({ origin: String(origin), workspaceId: deps.authority.workspaceId, bearer, tool, args, id: ++rpcId, timeoutMs, signal: deps.signal, fetchImpl });
  }

  /**
   * This workspace's row in production's cvl_workspaces_list, read once per step through the door itself, on the step
   * [removed when published: a note that named a real site or a private business detail]
   */
  function workspaces(bearer: string): ReturnType<typeof rpc> {
    return (workspacesRead ??= rpc('cvl_workspaces_list', {}, bearer));
  }

  /** The site's own host, for the fetch rule. CVL-649 S5.3: production's answer names a row `workspace_id`. */
  async function resolveSite(bearer: string): Promise<string | null> {
    if (siteHost !== undefined) return siteHost;
    const r = await workspaces(bearer);
    const row = r.ok ? (r.payload as { workspaces?: Array<{ id?: string; workspace_id?: string; site_url?: string | null }> })?.workspaces
      ?.find((w) => (w.workspace_id ?? w.id) === deps.authority.workspaceId) : undefined;
    try {
      siteHost = row?.site_url ? new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(row.site_url) ? row.site_url : `https://${row.site_url}`).hostname : null;
    } catch {
      siteHost = null;
    }
    return siteHost;
  }

  /**
   * What this site cannot be measured for, read once per step through this door on the step credential (production's
   * cvl_workspaces_list), never shown to the model. A read that fails is NOT read for the rest of the step.
   */
  function coverageOf(bearer: string): Promise<Coverage> {
    return (coverage ??= workspaces(bearer).then((r) =>
      r.ok ? coverageFromWorkspaces(r.payload, deps.authority.workspaceId) : NOT_READ));
  }

  function noteMarks(marks: UntrustedMark[]): Promise<boolean> | null {
    if (marks.length === 0) return null;
    rec.conversation = absorb(rec.conversation, marks);
    lastMarkAt = now().toISOString();
    return markTurnUntrusted(deps.db, deps.lease);
  }

  return {
    record: () => ({ calls: [...rec.calls], outbound: [...rec.outbound], conversation: rec.conversation }),

    async close() {
      // Review of #2342 (Bugs Lead, Orch): a mint still in flight (a prefetch read given up at its bound) lands first, so
      // the token it makes is revoked here with the rest and never stays live until the lease ends.
      if (minting) await minting.catch(() => {});
      const n = await revokeStepCredential(deps.db, deps.lease);
      if (minted && credential && n === 0 && credential.expiresAt > now().getTime()) {
        throw new Error('ask-mcp-door: the step credential was not revoked (no live token found for this lease)');
      }
      credential = null;
      return n;
    },

    async call(tool: string, args: Record<string, unknown>, ctx: ToolDoorCtx): Promise<McpDoorResult> {
      const done = (r: McpDoorResult): McpDoorResult => {
        rec.calls.push({ tool, ok: r.ok, ...(r.ok ? {} : { code: r.code }), marks: r.marks });
        return r;
      };
      if (ctx.workspaceId !== deps.authority.workspaceId || ctx.memberId !== deps.authority.memberId) {
        return done(refuse('workspace_mismatch', 'this call is not for the workspace and member this step acts for'));
      }
      if (!origin) return done(refuse('door_unconfigured', 'ASK_MCP_URL is not set to an https address'));
      const safety = safetyOf(tool);
      let site: string | null = null;
      if (safety?.fetchArgs?.length) {
        const t = await token();
        if (!t.ok) return done(refuse('access_revoked', `the step may not act for its member: ${t.reason}`));
        site = await resolveSite(t.token);
      }
      // The press is read before the clock, so a press made just now is never dated after `at`.
      const press = deps.pressFor?.(tool, args) ?? null;
      const at = now().toISOString();
      const verdict = checkCall({
        tool,
        args,
        conversation: { untrusted: rec.conversation.untrusted, lastMarkAt },
        press,
        turnId: ctx.turnId,
        now: at,
        spentPresses,
        siteHost: site,
        trail,
        questions: deps.questions,
        today: at.slice(0, 10),
      });
      rec.outbound.push(...verdict.outbound);
      if (!verdict.ok) {
        const card = verdict.pressCard;
        const stored = card && deps.recordCard
          ? await deps.recordCard({ tool, args: card.args, why: rec.conversation.untrusted ? 'untrusted' : card.why }, ++cardCalls)
          : null;
        const reason = stored?.ok
          ? `${verdict.reason}. A card with Apply is on the owner's screen now: say what it will change, and that nothing changes until they press Apply`
          : verdict.reason;
        return done(refuse(verdict.code, reason, card ? { pressCard: { ...card, ...(stored?.ok ? { recorded: true } : {}) } } : {}));
      }
      // Spent before the call goes out: a press runs one call, even one the MCP door then refuses.
      if (verdict.pressId) spentPresses.add(verdict.pressId);
      const t = await token();
      if (!t.ok) return done(refuse('access_revoked', `the step may not act for its member: ${t.reason}`));
      // S2: past the step's deadline no call leaves. A round's plain reads start together (CVL-770 cut #3), so a call can
      // get here after the deadline fired while it waited on the shared mint.
      if (deps.signal?.aborted) return done(refuse('deadline', 'the step reached its deadline before this call left'));
      // What the tool check passed, with each fetch URL as url.href: never the raw arguments.
      const sent = verdict.args;
      const r = await rpc(tool, sent, t.token);
      if (!r.ok) {
        // A refusal's words are read by the model, and a missed name lookup lists stored names: they count as text.
        const marks: UntrustedMark[] = r.text.trim() ? [{ path: 'refusal', kind: 'stored_text' }] : [];
        await noteMarks(marks);
        trail.push({ tool, args: sent, result: r.text, error: true });
        return done({ ok: false, code: r.code, refusal: r.text || `the tool door answered ${r.code}`, marks });
      }
      const marks = markResult(verdict.safety, r.payload);
      await noteMarks(marks);
      trail.push({ tool, args: sent, result: JSON.stringify(r.payload) });
      if (!COVERAGE_READINGS.has(tool)) return done({ ok: true, payload: r.payload, marks });
      const limits = coverageLimits(await coverageOf(t.token), windowOf(r.payload));
      return done({ ok: true, payload: r.payload, marks, limits: { blocked: [...limits.blocked].sort(), lines: limits.lines } });
    },
  };
}
