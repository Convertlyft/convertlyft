// Touch-ups #15 — a server-side cooldown on the presses that refresh a stored
// reading. The same reading asked for again on the same UTC day is the same
// answer bought twice, so it is refused before anything is reserved or asked.
// The screen mirrors this: the button is disabled, "Refreshed {date}", and its
// tooltip says when the next refresh is available. A refusal buys nothing.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => {
  const d = new Date(`${String(iso).slice(0, 10)}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
};

const NEXT = "((now() at time zone 'utc')::date + 1)::text as next";
export const COOLDOWN_SQL = Object.freeze({
  'refresh-backlinks': `select ${NEXT} from seo_backlink_snapshots where workspace_id = $1 and taken_on = (now() at time zone 'utc')::date limit 1`,
  'buy-backlink-list': `select ${NEXT} from seo_backlink_lists where workspace_id = $1 and kind = $2 and target = $3 and taken_on = (now() at time zone 'utc')::date limit 1`,
  'ai-brand-lookup': `select ${NEXT} from seo_ai_mention_pulls where workspace_id = $1 and query = $2 and location_code = $3 and language_code = $4 and taken_on = (now() at time zone 'utc')::date limit 1`,
  'refresh-link-gap': `select competitors, ${NEXT} from seo_link_gap_pulls where workspace_id = $1 and taken_on = (now() at time zone 'utc')::date`,
});

const sameSet = (a, b) => a.length === b.length && a.every((d) => b.includes(d));

/**
 * Null when the press may go; else the refusal. `params` follow the action's
 * SQL; for the link gap the third element is the rivals about to be asked.
 * @param {{ query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }} pool
 * @param {string} action
 * @param {unknown[]} params
 * @param {string[] | null} [rivals]
 */
export async function pressCooldown(pool, action, params, rivals = null) {
  const { rows } = await pool.query(COOLDOWN_SQL[action], params);
  const hit = action === 'refresh-link-gap' ? rows.find((r) => sameSet(r.competitors ?? [], rivals ?? [])) : rows[0];
  if (!hit) return null;
  return {
    status: 'refused',
    reason: `This was already refreshed today, so nothing was bought. Next refresh available ${day(hit.next)}.`,
    nextOn: String(hit.next).slice(0, 10),
  };
}
