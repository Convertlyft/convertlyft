// WHERE A KEYWORD-DISCOVERY PULL IS WRITTEN DOWN (S34).
//
// Two writers share it — `suggest-keywords` in seo-actions-paid.mjs stores what
// the site already ranks for, `refresh-keyword-gap` in seo-actions-discover.mjs
// stores what its rivals rank for — so it lives beside them rather than inside
// one of them. A handler module exports its `createXActions(ctx)` factory and
// nothing else; the paid module reaching into a sibling handler for two DB
// writers was the 'ranked' lane taking a dependency on the gap lane's file.
//
// THE RULE BOTH WRITERS KEEP: a pull that failed leaves no keywords, and so
// does a pull that looked and found none. Recorded the same way they read as
// one sentence — "you rank for nothing" — which is a claim about the owner's
// site made out of our own afternoon. So the ATTEMPT is the row, its outcome
// travels with it, and the row count is stored rather than inferred from an
// absence.

/**
 * Record the attempt, whatever happened to it.
 *
 * `cost_usd` ACCUMULATES within a day, because a day may hold more than one
 * press and each one charged. `rows` is the count this pull actually stored,
 * so "we looked and found none" is read off the attempt instead of off an
 * empty table — which is also what a failed pull's table looks like.
 */
export async function recordPull(pool, ws, source, pull) {
  await pool.query(
    `insert into seo_keyword_discovery_pulls
       (workspace_id, taken_on, source, target_domain, location_code, language_code,
        rivals, status, failed_reason, rows_stored, cost_usd)
     values ($1, current_date, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (workspace_id, taken_on, source) do update set
       target_domain = excluded.target_domain,
       location_code = excluded.location_code,
       language_code = excluded.language_code,
       rivals = excluded.rivals,
       status = excluded.status,
       failed_reason = excluded.failed_reason,
       rows_stored = excluded.rows_stored,
       cost_usd = seo_keyword_discovery_pulls.cost_usd + excluded.cost_usd,
       read_at = now()`,
    [
      ws,
      source,
      pull.targetDomain,
      pull.locationCode,
      pull.languageCode,
      pull.rivals ?? [],
      pull.status,
      pull.failedReason ?? null,
      pull.rows ?? 0,
      pull.costUsd ?? 0,
    ],
  );
}

/**
 * Replace today's rows for one source, in ONE transaction.
 *
 * A pull is the day's answer, not an addition to it — but the delete and the
 * inserts have to land together or not at all. Unwrapped, an insert that fails
 * half way leaves a day holding part of an answer under a pull row that says
 * `ok`, and a caller that deletes before it knows it has anything to write
 * throws away a reading the owner paid for.
 *
 * WHICH IS WHY IT REFUSES AN EMPTY WRITE. A pull that genuinely found nothing
 * says so through `rows_stored` on the attempt; it does not say it by deleting
 * yesterday's answer and leaving the table empty, because that is exactly what
 * a failure looks like from the reading end.
 *
 * CALL IT AFTER `recordPull`, always: the rows carry a foreign key to the
 * attempt, so the attempt has to exist first. The count is written back onto
 * it here, inside the same transaction as the rows themselves.
 */
export async function replaceRows(pool, ws, source, rows) {
  if (!Array.isArray(rows) || rows.length === 0) return 0;
  const client = await pool.connect();
  let broken;
  try {
    // `current_date` is fixed for the whole transaction, so a write that
    // crosses midnight cannot put half its rows under each day — and the
    // foreign key to the pull row would fail on the half it does not cover.
    await client.query('begin');
    await client.query(
      `delete from seo_keyword_discoveries
        where workspace_id = $1 and taken_on = current_date and source = $2`,
      [ws, source],
    );
    for (const row of rows) {
      await client.query(
        `insert into seo_keyword_discoveries
           (workspace_id, taken_on, source, keyword, rival_domain, volume, provider_position, url)
         values ($1, current_date, $2, $3, $4, $5, $6, $7)
         on conflict (workspace_id, taken_on, source, keyword, rival_domain) do update set
           volume = excluded.volume,
           provider_position = excluded.provider_position,
           url = excluded.url`,
        [
          ws,
          source,
          row.keyword,
          row.rivalDomain ?? '',
          row.volume,
          row.providerPosition,
          row.url,
        ],
      );
    }
    // The count lands with the rows, in the same transaction, on the attempt
    // they belong to. `rows_stored` is what "we looked and found none" is read
    // from, so it may never say a number the table does not hold.
    await client.query(
      `update seo_keyword_discovery_pulls set rows_stored = $3
        where workspace_id = $1 and taken_on = current_date and source = $2`,
      [ws, source, rows.length],
    );
    await client.query('commit');
  } catch (error) {
    // A failed transaction may leave the connection mid-transaction (a client-side
    // query_timeout does not end it): destroy it, never hand it back to the pool.
    // Incident 2026-10-16: a leftover READ ONLY transaction refused ingest INSERTs.
    broken = error;
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release(broken);
  }
  return rows.length;
}
