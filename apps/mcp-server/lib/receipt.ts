/**
 * RECEIPTS — a tool answer, stored once, so a claim about it can be checked.
 *
 * This exists because `cvl_remember` refuses to record a FINDING that cannot
 * name the receipt it came from, and that refusal is the honesty contract's
 * teeth: a figure in the ledger that no stored answer backs is a figure
 * somebody typed. Without this module every finding would be unrecordable and
 * the ledger would hold only opinions.
 *
 * FIGURES ONLY, NEVER ROWS. `receipts.ts` in the db package says the same in
 * its header and it is the same discipline `api-audit.ts` applies to arguments:
 * the receipt records the shape of the answer and the numbers in it, not the
 * customer's per-visitor detail. Attaching an unbounded payload here would turn
 * a 30-day evidence store into a second copy of the analytics tables.
 *
 * NEVER THROWS INTO THE CALLER. `writeReceipt` already fails open and returns
 * null; this returns the payload unchanged when it does. A receipt that can
 * fail the read it rides on turns an evidence trail into a product outage.
 */
import { isWriteScope, type ApiScope } from '../../../packages/db/src/api-tokens';
import { writeReceipt } from '../../../packages/db/src/receipts';
import type { PgDriver } from '../../../packages/db/src/driver';

/** What a receipt needs to know about the tool: both doors' tools fit this —
 *  the catalogue's `McpTool` here and the archived registry's on the
 *  production door (`.archive/web/lib/mcp/transport.ts`, `tool-route.ts`). */
export interface ReceiptTool {
  name: string;
  scopes: readonly string[];
  class?: string;
}

/**
 * How much of a payload a receipt may hold, in characters of JSON.
 *
 * A receipt is meant to be re-opened by a person, and a list of two hundred
 * error groups is not evidence anybody reads — it is the analytics table again,
 * stored a second time with a 30-day life. Over the cap the receipt records the
 * SHAPE and says so, which is honest, rather than storing a slice that would
 * read like the whole answer.
 */
const MAX_FIGURE_CHARS = 20_000;

export function figuresFor(payload: unknown): Record<string, unknown> {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return { value: payload };
  }
  const record = payload as Record<string, unknown>;
  const json = JSON.stringify(record) ?? '';
  if (json.length <= MAX_FIGURE_CHARS) return record;
  // CVL-399 item 5: over the cap, the numbers and the words cvl_check_claim reads first — without the prose.
  const cut = { ...(figuresOnly(record) as Record<string, unknown>), truncated: true };
  if ((JSON.stringify(cut) ?? '').length <= MAX_FIGURE_CHARS) return cut;
  return {
    truncated: true,
    reason: `the answer was ${json.length.toLocaleString('en-US')} characters, over the ${MAX_FIGURE_CHARS.toLocaleString('en-US')} we keep. The keys it carried are recorded; the rows are not.`,
    keys: Object.keys(record),
  };
}

/**
 * The words a figure is read by (check-claim.ts): its name, title and rendered forms. Every other string — a body,
 * a fix, a prompt, a date — is prose, and goes; so do booleans, except an equivalence test's `passed`.
 */
const FIGURE_WORDS: ReadonlySet<string> = new Set(['name', 'title', 'score', 'display', 'state', 'direction', 'evidence', 'model_owner', 'page_type']);

/** The answer with only its figures and their words, in the same shape; undefined when nothing is left. */
function figuresOnly(value: unknown, key = '', depth = 0): unknown {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') return FIGURE_WORDS.has(key) ? value : undefined;
  if (typeof value === 'boolean') return key === 'passed' ? value : undefined;
  if (depth > 8 || value === null || typeof value !== 'object') return undefined;
  if (Array.isArray(value)) return value.map((v) => figuresOnly(v, '', depth + 1) ?? null);
  const out: Record<string, unknown> = {};
  // A page row's title is the site's own words, not a figure (check-claim.ts quotesOf), and its url goes here.
  const page = 'url' in value;
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (page && k === 'title') continue;
    const kept = figuresOnly(v, k, depth + 1);
    if (kept !== undefined) out[k] = kept;
  }
  return out;
}

/** Is there a figure anywhere in this answer — a finite number at any depth? */
function carriesFigure(value: unknown, depth = 0): boolean {
  if (typeof value === 'number') return Number.isFinite(value);
  if (depth > 6 || value === null || typeof value !== 'object') return false;
  return Object.values(value as Record<string, unknown>).some((v) => carriesFigure(v, depth + 1));
}

/**
 * Which answers get a receipt — by what the tool IS, not by a list of names
 * (backlog 83, 2026-10-10: behaviour, clicks, forms, heatmap, funnels, paths,
 * speed and SEO reads had none, so `cvl_check_claim` could check nothing they
 * said). A read with a figure in it gets one. A write, a view, a tool that
 * already wrote its own (`cvl_kpi`), and a tool with no scope — whose receipt
 * no credential could re-open — do not.
 */
export function wantsReceipt(tool: ReceiptTool, payload: unknown): payload is Record<string, unknown> {
  if (tool.scopes.length === 0) return false;
  if (tool.scopes.some((scope) => isWriteScope(scope as ApiScope))) return false;
  if (tool.class !== undefined && tool.class !== 'read') return false;
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return false;
  if ('receipt_id' in payload) return false;
  return carriesFigure(payload);
}

/**
 * Write a receipt for this answer and return the payload carrying its id.
 *
 * WRITE TOOLS GET NO RECEIPT. A receipt is evidence for a MEASUREMENT, and
 * `cvl_remember` measures nothing — it records what somebody concluded. Handing
 * a write a receipt id would let a finding cite the act of recording a finding,
 * which is a citation loop the ledger has no way to detect.
 */
export async function attachReceipt(
  db: PgDriver,
  tool: ReceiptTool,
  resolved: { workspaceId: string },
  args: Record<string, unknown>,
  payload: unknown,
): Promise<unknown> {
  if (!wantsReceipt(tool, payload)) return payload;

  const id = await writeReceipt(db, {
    workspaceId: resolved.workspaceId,
    // The scopes a reader must hold to re-open this receipt are the TOOL's,
    // checked per row at read time rather than as a route-level constant. A
    // receipt from a tool needing `issues:read` must not be readable by a
    // credential that only holds `board:read`.
    scopes: tool.scopes as readonly ApiScope[],
    operation: `tools/call ${tool.name}`,
    // The QUERY is recorded in full and that is deliberate — unlike the audit
    // row, which stores a digest. An audit row answers "who called what, how
    // often"; a receipt answers "what exactly was asked, and what came back",
    // and a window nobody can read back makes the figures unquotable.
    query: args,
    figures: figuresFor(payload),
  });

  return id === null ? payload : { ...payload, receipt_id: id };
}
