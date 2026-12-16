/**
 * Only what this function actually touches. The full `PgDriver` satisfies it,
 * and so does the connect service's smaller driver — which deliberately has no
 * `close`, because it borrows a pool it does not own. Naming the narrow
 * contract here is what lets the write-capable service call this at all
 * without either side lying about what it is.
 */
export interface MarkDriver {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string, params?: unknown[]): Promise<void>;
  transaction<T>(fn: (tx: MarkDriver) => Promise<T>): Promise<T>;
}

/**
 * The owner's own handling of a finding — dismiss, tick off, or undo either.
 *
 * WHY THIS IS NOT A CLICK COUNTER. `learn()` mutes a rule for good once
 * `ignored / fired >= 0.8`, and a muted rule is skipped in `engine.ts` BEFORE
 * `rule.fire()` — so `fired` can never grow again and the ratio can never fall.
 * A counter that only ever went up therefore turned one person changing their
 * mind on ONE card into a rule switched off for the whole workspace, forever,
 * with no way back and nothing on screen to say it had happened.
 *
 * So the counter records DECISIONS THAT STAND, and it is symmetric:
 *
 *     open|regressed -> ignored     ignored += 1
 *     ignored        -> open|acted  ignored -= 1
 *     open|regressed -> acted       acted   += 1
 *     acted          -> open|ignored acted  -= 1
 *
 * Nine dismiss/undo cycles on one finding therefore end where they started.
 * To reach `ignored = 9` a rule now has to have nine of its findings dismissed
 * AND LEFT dismissed — which is exactly the "this rule is noise" signal the
 * mute was built to read.
 *
 * ENGINE TRANSITIONS ARE NOT DECISIONS. `persistRun` writes `resolved` and
 * `regressed`, and neither touches these counters: the engine resolving a
 * finding does not retract the owner's choice to hide it. That stays honest
 * because `persistRun` PRESERVES `ignored` across a re-fire, so a row never
 * leaves the ignored state except by the owner leaving it.
 */

/** The counter a status belongs to. `open`, `regressed` and `resolved` belong
 *  to none — they are states, not decisions. */
const COUNTER: Record<string, 'acted' | 'ignored' | undefined> = {
  ignored: 'ignored',
  acted: 'acted',
};

export async function markInsight(
  db: MarkDriver,
  workspaceId: string,
  stableKey: string,
  status: 'open' | 'acted' | 'ignored',
): Promise<void> {
  await db.transaction(async (tx) => {
    // SELECT ... FOR UPDATE, not an UPDATE ... FROM self-join. The lock is
    // taken before anything is read, so a second marker of the same row waits
    // here and then reads the status this one committed. The self-join it
    // replaces could hand two concurrent callers the same "previous" status
    // under READ COMMITTED, and count one decision twice.
    const [row] = await tx.query<{ rule_id: string; status: string }>(
      `select rule_id, status from insights
        where workspace_id = $1 and stable_key = $2
        for update`,
      [workspaceId, stableKey],
    );
    // No such finding, or it is already in this state: nothing decided.
    if (!row || row.status === status) return;

    await tx.exec(
      `update insights set status = $3 where workspace_id = $1 and stable_key = $2`,
      [workspaceId, stableKey, status],
    );

    const from = COUNTER[row.status];
    const to = COUNTER[status];
    if (from === to) return;
    const delta = (c: 'acted' | 'ignored') => (to === c ? 1 : from === c ? -1 : 0);
    const acted = delta('acted');
    const ignored = delta('ignored');

    // `greatest(0, ...)` on both paths: the counters are a tally of standing
    // decisions and a negative tally is not a thing that can be true.
    await tx.exec(
      `insert into insight_rule_stats (workspace_id, rule_id, acted, ignored)
       values ($1, $2, greatest(0, $3::int), greatest(0, $4::int))
       on conflict (workspace_id, rule_id) do update
         set acted   = greatest(0, insight_rule_stats.acted   + $3::int),
             ignored = greatest(0, insight_rule_stats.ignored + $4::int),
             updated_at = now()`,
      [workspaceId, row.rule_id, acted, ignored],
    );
  });
}

/**
 * #5: the owner's [Unmute] on a muted kind of finding.
 *
 * The mute is `ignored / fired >= 0.8` over at least eight firings, recomputed
 * by `learn()` every week. Clearing the flag alone would put it straight back
 * on Monday, so the tally it was computed from is cleared with it: the rule
 * starts again from nothing, and the level it was muted at is forgotten.
 * Returns whether a muted rule was there to unmute.
 */
export async function unmuteRule(db: MarkDriver, workspaceId: string, ruleId: string): Promise<boolean> {
  const rows = await db.query<{ rule_id: string }>(
    `update insight_rule_stats
        set muted = false, muted_reason = null, muted_level = null, fired = 0, ignored = 0, updated_at = now()
      where workspace_id = $1 and rule_id = $2 and muted
      returning rule_id`,
    [workspaceId, ruleId],
  );
  return rows.length > 0;
}
