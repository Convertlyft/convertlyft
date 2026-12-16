/**
 * WHAT A SITE'S CONNECTED AI APPS DID — CVL-910 (owner, 14 Nov): the read behind "What they did" in the AI apps room.
 *
 * The dashboard role holds nothing on the API audit table (0211). This reads through the one function 0592 gives it,
 * dashboard.ai_app_calls, which hands back when, which app, which tool and how it ended for one workspace, and never
 * a call's arguments (only a digest of them is kept anywhere), its credential, or another site's rows.
 *
 * BOUNDED: the last AI_APP_CALLS_DAYS days, the newest AI_APP_CALLS_LIMIT calls, one query, and
 * AI_APP_CALLS_TIMEOUT_MS on the server. The time limit is the read's own (`set local`, in its own transaction): the
 * route that serves this runs on the process's own connection, whose role carries no statement_timeout, and a site
 * with very many audit rows and few connected-app calls makes the function read 30 days of them.
 *
 * `tool` IS THE RAW TOOL NAME. It is for the server to turn into words (.archive/web/lib/ai-app-activity.ts);
 * the route never sends it to the browser (owner, 14 Nov: plain words, no raw tool names).
 */
import { CONNECTED_APP_SUFFIX } from './api-tokens';
import type { McpOutcome } from './api-audit';
import type { PgDriver } from './driver';

export const AI_APP_CALLS_DAYS = 30;
export const AI_APP_CALLS_LIMIT = 50;
/** cvl_dashboard's own limit (0211), set here so it holds on any connection. */
export const AI_APP_CALLS_TIMEOUT_MS = 8_000;

/** The database cancelled the read, or the driver stopped waiting for it. Not "no calls": the caller says it failed. */
export class AiAppCallsTimeout extends Error {
  constructor() {
    super('the read of AI app calls timed out');
    this.name = 'AiAppCallsTimeout';
  }
}

/** What a line says about how a call ended. null: nothing to say (it answered, or we do not know how it ended). */
export type AiAppCallMark = 'refused' | 'failed' | null;

export interface AiAppCall {
  at: string;
  /** The app as its token names it, without " (connected app)". */
  app: string;
  tool: string;
  mark: AiAppCallMark;
}

/**
 * The admin MCP usage view's own two groups (staging/api/_lib/admin-mcp-usage-store.mjs REFUSED and FAILED): refused
 * is the door saying no to the request as it was asked; failed is ours. Typed by McpOutcome, so an outcome the door
 * starts writing fails the typecheck here until it is placed.
 */
const MARKS: Record<McpOutcome, AiAppCallMark> = {
  ok: null,
  invalid_arguments: 'refused', unknown_tool: 'refused', refused: 'refused', too_large: 'refused', bad_fields: 'refused',
  scope: 'refused', not_executed: 'refused',
  failed: 'failed', busy: 'failed', timeout: 'failed',
};

/** undefined_function, invalid_schema_name: a database 0592 has not reached yet. */
const NOT_APPLIED = new Set(['42883', '3F000']);

/** Postgres's statement timeout (57014), or the driver's own cap on the wait. */
const timedOut = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === '57014' ||
  /Query read timeout|statement timeout/i.test(error instanceof Error ? error.message : String(error));

type Row = { at: string | Date; app: string; tool: string; outcome: string | null };

/**
 * The newest calls this workspace's connected AI apps made, newest first. null when the database has no
 * dashboard.ai_app_calls yet (a preview, a restore, the minutes between a deploy and its migration): the caller says
 * "not available", never an empty list that would read as "your AI apps did nothing". Throws AiAppCallsTimeout when
 * the read was cut off.
 */
export async function listAiAppCalls(db: Pick<PgDriver, 'transaction'>, workspaceId: string, now: Date = new Date()): Promise<AiAppCall[] | null> {
  const since = new Date(now.getTime() - AI_APP_CALLS_DAYS * 86_400_000);
  let rows: Row[];
  try {
    rows = await db.transaction(async (tx) => {
      await tx.exec(`set local statement_timeout = '${AI_APP_CALLS_TIMEOUT_MS}ms'`);
      return tx.query<Row>('select at, app, tool, outcome from dashboard.ai_app_calls($1, $2, $3)', [
        workspaceId, since.toISOString(), AI_APP_CALLS_LIMIT,
      ]);
    });
  } catch (error) {
    if (NOT_APPLIED.has(String((error as { code?: unknown } | null)?.code))) return null;
    if (timedOut(error)) throw new AiAppCallsTimeout();
    throw error;
  }
  return rows.map((r) => ({
    at: new Date(r.at).toISOString(),
    app: r.app.endsWith(CONNECTED_APP_SUFFIX) ? r.app.slice(0, -CONNECTED_APP_SUFFIX.length) : r.app,
    tool: r.tool,
    mark: (r.outcome !== null && Object.hasOwn(MARKS, r.outcome) ? MARKS[r.outcome as McpOutcome] : null),
  }));
}
