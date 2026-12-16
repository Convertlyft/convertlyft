// The seo-server default workspace pick, moved out of seo-server.mjs when the
// SEO wave 2 merge train took that file past its 500-line ceiling. Unchanged.

// The workspace an unparameterised call answers about, when the deployment has
// not named one. A count, not a ranking — and it belongs to whoever is actually
// busiest rather than to whoever happened to be the first customer.
export async function busiestWorkspace(pool) {
  const { rows } = await pool.query(
    `select w.id from workspaces w
      order by (select count(*) from sessions s
                 where s.workspace_id = w.id and not s.is_internal) desc, w.name asc
      limit 1`,
  );
  return rows[0]?.id ?? null;
}
