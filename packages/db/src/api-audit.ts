import { createHash, randomUUID } from 'node:crypto';
import type { PgDriver } from './driver';

/**
 * CVL-174 — every authorization decision, recorded.
 *
 * The row answers "who asked for what, and what did we decide" — credential,
 * workspace, surface, operation, scope, status, duration. A REJECTED read
 * writes a row too, and is the more interesting one: an authorized read is
 * visible in the product, a refused one is visible nowhere else.
 */

export type ApiSurface = 'http' | 'mcp';

export interface ApiAuditEntry {
  credential: string;
  /** Null when the request was refused before a workspace resolved. */
  workspaceId: string | null;
  surface: ApiSurface;
  /** The route or tool asked for — `GET /api/reports/vitals`, `cvl_check_claim`. */
  operation: string;
  /** The scope the decision was taken against, when there was one. */
  scope: string | null;
  argsDigest: string | null;
  status: number;
  durationMs: number;
  /** S14 / D18 (0249) — which kind of client sent an MCP call. Null on the HTTP door. */
  consumer?: 'plugin' | 'skills' | 'direct' | 'anonymous' | null;
  /** CVL-859 (0578): set at write for a refusal that is its own outcome; null on a decision `finishApiAudit` completes. */
  outcome?: McpOutcome | null;
}

/** CVL-859 (0578, api_audit_outcome_check): what an MCP tool call came to, as the model would have seen it. */
export type McpOutcome =
  | 'ok' | 'invalid_arguments' | 'unknown_tool' | 'refused' | 'busy' | 'timeout' | 'too_large' | 'bad_fields'
  | 'failed' | 'scope' | 'not_executed';

/** CVL-859: an allowed call with no outcome this long after its row reads "did not finish". The archived MCP route's
 *  function limit (Vercel's 300 s default for the project) plus a margin; finishApiAudit refuses after 15 minutes. */
export const MCP_UNFINISHED_AFTER_SECONDS = 360;

export interface ApiAuditFinish {
  outcome: McpOutcome;
  /** The answer's estimated size (estimateTokens), null when nothing was sized. Never the customer's model usage. */
  answerTokens: number | null;
  fieldsUsed: boolean;
  /** The whole call, decision to answer. duration_ms keeps meaning the decision alone. */
  runMs: number;
}

/**
 * A one-way digest of the request's arguments.
 *
 * NEVER the values. A report filter carries a customer's paths and campaign
 * names, and an audit log that stored them would be a second copy of the
 * tenant's analytics living under a different access story. Keys are sorted so
 * the same arguments in a different order digest the same, and the key NAMES
 * are folded in too — `?source=x` and `?campaign=x` are different requests.
 *
 * Truncated to 16 hex chars: enough to tell two argument sets apart when
 * reading a trail, far too little to walk back to a value.
 */
export function digestArgs(params: Iterable<[string, string]>): string | null {
  const pairs = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  if (pairs.length === 0) return null;
  const canonical = pairs.map(([k, v]) => `${k}=${v}`).join('&');
  return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

/**
 * Write one audit row.
 *
 * NEVER THROWS INTO THE REQUEST. An audit trail that can fail a read turns a
 * logging outage into a product outage, and the alternative — a report that
 * 500s because the trail is unreachable — is a worse failure than a gap in the
 * trail. The gap is loud: it lands on stderr with the operation that was not
 * recorded. Same fail-open reasoning as the quota counter in `quota.ts`, and
 * for the same reason: both sit in front of every credentialed read.
 */
export async function recordApiAudit(db: PgDriver, entry: ApiAuditEntry): Promise<string | undefined> {
  const id = randomUUID();
  const params = [
    id,
    entry.credential,
    entry.workspaceId,
    entry.surface,
    entry.operation,
    entry.scope,
    entry.argsDigest,
    entry.status,
    entry.durationMs,
    entry.consumer ?? null,
  ];
  // CVL-859 (AC 10): `outcome` is sent only when the row carries one, so an allow never depends on 0578's column.
  const insert = (withOutcome: boolean) =>
    db.query(
      `insert into api_audit
         (id, credential, workspace_id, surface, operation, scope, args_digest, status, duration_ms, consumer${withOutcome ? ', outcome' : ''})
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10${withOutcome ? ', $11' : ''})`,
      withOutcome ? [...params, entry.outcome] : params,
    );
  const withOutcome = entry.outcome !== undefined && entry.outcome !== null;
  try {
    await insert(withOutcome);
    return id;
  } catch (error) {
    // A database without 0578 (a preview, a restore, a rollback) keeps the row, without its outcome.
    if (withOutcome && withoutMcpSchema(error, 'outcome')) {
      try {
        await insert(false);
        return id;
      } catch (retry) {
        console.error(`[cvl-audit] not recorded for ${entry.operation}:`, retry);
        return undefined;
      }
    }
    console.error(`[cvl-audit] not recorded for ${entry.operation}:`, error);
    return undefined;
  }
}

/** CVL-859 (AC 10, Ask Lead R2): the most a usage write may add to an answer. Past it the answer goes, and the write
 *  is left to finish or not: a row unfinished reads "did not finish", door counts stay pending for the next flush. */
export const MCP_LOG_BUDGET_MS = 250;

/** `work`, or undefined once MCP_LOG_BUDGET_MS has passed: whichever is first. Never throws (the work's own error is its
 *  own to handle; every caller here already catches). */
export async function withinLogBudget<T>(work: Promise<T>, ms = MCP_LOG_BUDGET_MS): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), ms);
    (timer as { unref?: () => void }).unref?.();
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

let warnedSchema = false;
/**
 * CVL-859 (AC 10): is this error a database that has not had 0578 yet (undefined_column / undefined_table)? Then the
 * caller carries on without the new columns, and the gap is said ONCE per instance rather than on every call.
 */
export function withoutMcpSchema(error: unknown, what: string): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code !== '42703' && code !== '42P01') return false;
  if (!warnedSchema) {
    warnedSchema = true;
    console.warn(`[cvl-audit] ${what}: this database has not had migration 0578; MCP usage fields are not recorded`);
  }
  return true;
}

/**
 * CVL-859: complete an MCP decision row once its tool has run. Narrow on purpose (Ask Lead): that row only, only once
 * (outcome still null), only an MCP row, only while recent, so it can touch neither the HTTP door's rows nor history.
 * Says whether a row changed. NEVER THROWS, same as the write it completes.
 */
export async function finishApiAudit(db: PgDriver, id: string | null | undefined, f: ApiAuditFinish): Promise<boolean> {
  if (id === null || id === undefined) return false;
  try {
    const rows = await withinLogBudget(db.query<{ id: string }>(
      `update api_audit set outcome = $2, answer_tokens = $3, fields_used = $4, run_ms = $5
        where id = $1 and outcome is null and surface = 'mcp' and at > now() - interval '15 minutes'
       returning id`, [
      id, f.outcome, f.answerTokens === null ? null : Math.max(0, Math.round(f.answerTokens)), f.fieldsUsed,
      Math.max(0, Math.round(f.runMs)),
    ]));
    return rows?.length === 1;
  } catch (error) {
    if (!withoutMcpSchema(error, 'finish')) console.error('[cvl-audit] not finished:', error);
    return false;
  }
}

/** The caller's own words, made safe to keep: control characters out, trimmed, cut to the column's limit. */
const clientText = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  // eslint-disable-next-line no-control-regex
  const s = v.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim().slice(0, max);
  return s === '' ? null : s;
};

/**
 * CVL-859: the client an authenticated MCP caller names in `initialize` (clientInfo name, version), kept on its token
 * so the stamp trigger copies it onto each row: "last client seen on this credential", UNVERIFIED (the caller chooses
 * it; one token used by two clients interleaves). Written only when it changed. NEVER THROWS.
 */
export async function noteMcpClient(db: PgDriver, credential: string, clientInfo: unknown): Promise<void> {
  if (!credential.startsWith('pat:') || typeof clientInfo !== 'object' || clientInfo === null) return;
  const info = clientInfo as { name?: unknown; version?: unknown };
  const name = clientText(info.name, 64);
  if (name === null) return;
  try {
    await withinLogBudget(db.query(
      `update api_tokens set mcp_client_name = $2, mcp_client_version = $3
        where token_id = $1 and (mcp_client_name is distinct from $2 or mcp_client_version is distinct from $3)`,
      [credential.slice(4), name, clientText(info.version, 32)],
    ));
  } catch (error) {
    if (!withoutMcpSchema(error, 'client')) console.error('[cvl-audit] client not noted:', error);
  }
}
