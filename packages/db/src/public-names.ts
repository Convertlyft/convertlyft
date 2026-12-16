/**
 * Owner ruling 2026-10-14: the internal classifier's name — and how we classify at all — never reaches
 * anyone outside Convertlyft: the app, an email or Telegram message, an MCP result (text or
 * structuredContent), a REST response, a docs page or a skill. The database keeps its own values
 * (`owner_source = 'jev'`, the activity actor `'jev'` and kind `'jev_call'`, the `jev` run types on
 * the credit ledger); every read that leaves the server says these instead: an estimate, nothing more.
 * scripts/tests/no-internal-names.test.ts holds the line.
 */

/** What a placement by the internal classifier is called outside: our estimate. */
export const ESTIMATE_SOURCE = 'estimate';

/** `issue_groups.owner_source` / `owner_reason` as a reader outside sees it. */
export function publicOwnerSource<T extends string | null | undefined>(value: T): T {
  return (value === 'jev' ? ESTIMATE_SOURCE : value) as T;
}

/** One `issue_activity` row's actor and kind as a reader outside sees them. */
export function publicActivity<T extends { actor: string; kind: string }>(row: T): T {
  return {
    ...row,
    actor: row.actor === 'jev' ? 'system' : row.actor,
    kind: row.kind === 'jev_call' ? 'owner_estimate' : row.kind,
  };
}

const LEDGER_ACTIONS: Readonly<Record<string, string>> = {
  'run:jev_crawl': 'run:crawl_estimates',
  'run:error_owner_jev': 'run:error_owner_estimates',
};

/** A credit-ledger `action` (`run:` + the run type) as a reader outside sees it. */
export function publicLedgerAction(action: string): string {
  return LEDGER_ACTIONS[action] ?? action.replace(/jev/gi, ESTIMATE_SOURCE);
}
