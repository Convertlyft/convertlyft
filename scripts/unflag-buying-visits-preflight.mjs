// CVL-1028 runner preflight (moved from the ops runner, run-1028.sh, so its list is tested with the code it covers).
// run-1028.sh runs it with `npx vite-node` from the worktree at the live sha. Reads only: the login's grants and
// rollup_state (one row per site). env: DATABASE_URL (never printed), RULE (this code's ROLLUP_SESSIONS_V under the
// flags file). stdout: one JSON line { missing: [...], ready: n, rule_match: n }.

// What the run does beyond what the rollup writer (same login) already does: read the purchase stage's keys, clear
// sessions.likely_bot, mark rollup_daily_dirty. The day redo is the writer's own deriveDays, so the writer's grants cover it.
export const NEED = [
  ['table', 'public.workspaces', 'SELECT'], ['table', 'public.funnels', 'SELECT'], ['table', 'public.stages', 'SELECT'],
  ['table', 'public.event_mappings', 'SELECT'], ['table', 'public.events_v2', 'SELECT'], ['table', 'public.sessions', 'SELECT'],
  ['column', 'public.sessions', 'likely_bot', 'UPDATE'], ['table', 'public.rollup_state', 'SELECT'],
  ['table', 'public.rollup_daily_dirty', 'SELECT'], ['column', 'public.rollup_daily_dirty', 'workspace_id', 'INSERT'],
  ['column', 'public.rollup_daily_dirty', 'day', 'INSERT'], ['column', 'public.rollup_daily_dirty', 'marked_at', 'UPDATE'],
  ['table', 'public.rollup_session_hour', 'INSERT'], ['table', 'public.rollup_session_hour', 'DELETE'],
  ['table', 'public.rollup_hour', 'INSERT'], ['table', 'public.rollup_hour', 'DELETE'],
  // CVL-994 B6 (0615): UNFLAG_SQL and REFLAG_SQL keep a visit holding a workbench edit; NOT_HELD reads
  // operator.workbench_edit_active. The view is security_invoker, so the login needs the schema, the view, the columns
  // it reads in both tables, and to see their rows (0620). 2 Dec 02:47Z the apply ended 42501 here: this list then named
  // nothing outside public. apps/web/tests/buyer-unflag-cron-role-cvl1028.test.ts holds it to every relation the run's
  // SQL names.
  ['schema', 'operator', 'USAGE'], ['table', 'operator.workbench_edit_active', 'SELECT'],
  ['column', 'operator.workbench_edits', 'id', 'SELECT'], ['column', 'operator.workbench_edits', 'kind', 'SELECT'],
  ['column', 'operator.workbench_edits', 'undone_at', 'SELECT'], ['column', 'operator.workbench_edit_rows', 'edit_id', 'SELECT'],
  ['column', 'operator.workbench_edit_rows', 'workspace_id', 'SELECT'], ['column', 'operator.workbench_edit_rows', 'session_id', 'SELECT'],
  ['rows', 'operator.workbench_edits'], ['rows', 'operator.workbench_edit_rows'],
];

// A table this login reads under row security sees every row: row security is off, or the login bypasses it, or owns
// the table (unforced), or a PERMISSIVE select policy whose USING is plain `true` reaches it (directly, by membership or
// for PUBLIC), as 0620's are, and no RESTRICTIVE select policy reaching it (ANDed on top) has a USING other than plain
// `true`. Anything less (no policy, a restrictive one, a narrower USING) could hide an edit, and
// NOT_HELD would then pass a held visit, so it is refused. By catalog names, so it answers without USAGE on the schema.
const ROWS_SQL = `select not c.relrowsecurity or r.rolbypassrls or (c.relowner = r.oid and not c.relforcerowsecurity)
         or (exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polcmd in ('r', '*') and p.polpermissive
                      and pg_get_expr(p.polqual, p.polrelid) = 'true'
                      and (p.polroles = '{0}' or exists (select 1 from unnest(p.polroles) x where pg_has_role(r.oid, x, 'MEMBER'))))
             and not exists (select 1 from pg_policy q where q.polrelid = c.oid and q.polcmd in ('r', '*') and not q.polpermissive
                      and coalesce(pg_get_expr(q.polqual, q.polrelid), '') <> 'true'
                      and (q.polroles = '{0}' or exists (select 1 from unnest(q.polroles) y where pg_has_role(r.oid, y, 'MEMBER'))))) ok
    from pg_class c join pg_namespace n on n.oid = c.relnamespace join pg_roles r on r.rolname = current_user
   where n.nspname = $1 and c.relname = $2`;

/** The grants the login lacks, each named. `query(sql, params)` resolves to the rows. */
export async function missingGrants(query, need = NEED) {
  const missing = [];
  // Without USAGE on a schema the login cannot name what is in it (has_table_privilege itself is refused), so those
  // entries are reported missing, unchecked: never passed.
  const closed = new Set();
  for (const n of need.filter((x) => x[0] === 'schema')) {
    const [r] = await query('select has_schema_privilege($1, $2) ok', [n[1], n[2]]);
    if (!r.ok) { closed.add(n[1]); missing.push(n.slice(1).join(' ')); }
  }
  for (const n of need.filter((x) => x[0] !== 'schema')) {
    const schema = n[1].split('.')[0];
    if (closed.has(schema)) { missing.push(`${n.slice(1).join(' ')} (not checked: no USAGE on schema ${schema})`); continue; }
    const [r] = n[0] === 'table' ? await query('select has_table_privilege($1, $2) ok', [n[1], n[2]])
      : n[0] === 'column' ? await query('select has_column_privilege($1, $2, $3) ok', [n[1], n[2], n[3]])
      : await query(ROWS_SQL, n[1].split('.'));
    if (n[0] === 'rows') { if (!r?.ok) missing.push(`${n[1]} rows hidden (row security on: no permissive select policy using (true) for this login, or a restrictive one narrower than true)`); }
    else if (!r.ok) missing.push(n.slice(1).join(' '));
  }
  return missing;
}

// Vitest imports the list and the check; run-1028.sh runs the file, which reads the database.
if (process.env.VITEST !== 'true') {
  const { openDriver } = await import('../packages/db/src/driver.ts');
  const driver = await openDriver();
  try {
    const missing = await missingGrants((sql, params) => driver.query(sql, params));
    const [r] = await driver.query(
      `select count(*) filter (where status = 'ready')::int ready,
              count(*) filter (where status = 'ready' and sessions_v = $1::bigint)::int rule_match from rollup_state`,
      [process.env.RULE]);
    console.log(JSON.stringify({ missing, ready: r.ready, rule_match: r.rule_match }));
  } finally {
    await driver.close();
  }
}
