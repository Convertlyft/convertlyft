// CVL-388 unstitched orders (Orchestrator option A, 2026-10-20). The Shopify pixel sends an order with no visit to tie it
// to when the shopper's browser carried no Convertlyft visit (session_id null, properties.cvl_unstitched): a draft order
// made in Shopify admin and paid through its link, or a checkout on another device. It is still an order, so every
// surface that counts orders (Home, cvl_kpi, the Monday report) adds it, said apart as "not tied to a visit"; no RATE
// takes it (it has no visit). A draft order is told apart by its checkout address, /checkouts/do/….
export const DRAFT_PATH = '/checkouts/do/';

/** The orders and draft orders in `rows` (columns id, order_id, path), counted once per order id. */
export const unstitchedJson = (rows) => `(select json_build_object(
    'orders', count(distinct coalesce(u.order_id, u.id::text))::int,
    'draft', (count(distinct coalesce(u.order_id, u.id::text)) filter (where u.path like '${DRAFT_PATH}%'))::int)
  from ${rows} u)`;

/** The purchase-stage events with no visit, in [$from, $to) — read through (workspace_id, received_at). */
export const unstitchedRows = (ws, stage, from, to) => `(select e.id, e.properties->>'order_id' order_id, e.path from events_v2 e
    where e.workspace_id = ${ws} and not e.is_internal and e.stage_id = ${stage} and e.session_id is null
      and e.received_at >= ${from} - interval '1 day' and e.occurred_at >= ${from} and e.occurred_at < ${to})`;

/** The purchase stage of workspace $1 (summary-sql.mjs pst): the first `purchase` stage of its stage model. */
const PURCHASE_STAGE = `(select s.id from stages s join funnels f on f.id = s.funnel_id
    where f.workspace_id = $1 and f.kind = 'stage_model' and s.key = 'purchase' order by s.position asc, s.id limit 1)`;

/**
 * CVL-921 S5: /analytics' `unstitched`, the results of [from, to) with no visit to tie them to ({ orders, draft }, as
 * /summary's purchase.unstitched; null with no purchase stage), so Traffic's result tile counts what Home's does.
 * One statement for the raw and the rollup read (no visit, so no rollup holds them): the two cannot differ.
 */
export const analyticsUnstitched = (from, to) => `(select case when p.id is not null then
    ${unstitchedJson(unstitchedRows('$1', 'p.id', from, to))} end
  from (select ${PURCHASE_STAGE} id) p)`;

/** [$2, $3) as instants, the purchase stage $4: Home's order count (the visits that ordered) and the orders with no visit. */
export const ORDERS_RANGE_SQL = `select
    (select count(distinct e.session_id)::int from events_v2 e where e.workspace_id = $1 and not e.is_internal
      and e.stage_id = $4::uuid and e.session_id is not null
      and e.received_at >= $2::timestamptz - interval '1 day' and e.occurred_at >= $2::timestamptz and e.occurred_at < $3::timestamptz) visits,
    ${unstitchedJson(unstitchedRows('$1', '$4::uuid', '$2::timestamptz', '$3::timestamptz'))} u`;

/**
 * The words every door says them in (owner words; Home, cvl_kpi and the Monday report agree). CVL-572 place 6: `words`
 * [removed when published: a note that named a real site or a private business detail]
 * signup-conversion.ts), so it hears about sign-ups, never orders, and nothing about Shopify drafts.
 */
export function unstitchedNote({ orders, draft }, words) {
  if (!orders) return null;
  const one = orders === 1;
  const drafts = draft === 0 || !words.drafts ? ''
    : draft === orders ? (one ? ': a draft order made in Shopify' : ': all draft orders made in Shopify')
    : ` (${draft} of them ${draft === 1 ? 'a draft order' : 'draft orders'} made in Shopify)`;
  // CVL-959 (3), owner "labels ok": attribution asks whether the person had a visit in the lookback, so it can count fewer.
  const a = /^[aeiou]/i.test(words.unit.one) ? 'an' : 'a';
  return `${orders} ${one ? words.unit.one : words.unit.many} came with no visit to tie ${one ? 'it' : 'them'} to${drafts}. ${one ? 'It is' : 'They are'} in the ${words.unit.one} count, not in any rate. `
    + `Attribution still credits ${a} ${words.unit.one} like this to the same person’s earlier visit when there was one, so its ‘no visit’ count can be lower.`;
}

/** Every order in [fromAt, toAt): { total, visits, without_visit: { orders, draft }, note }, or null with no purchase stage. */
export async function readOrders(q, workspaceId, purchaseStageId, fromAt, toAt, words) {
  if (!purchaseStageId) return null;
  const [row] = await q(ORDERS_RANGE_SQL, [workspaceId, fromAt, toAt, purchaseStageId]);
  const u = row?.u ?? { orders: 0, draft: 0 };
  const visits = row?.visits ?? 0;
  return { total: visits + u.orders, visits, without_visit: u, note: unstitchedNote(u, words) };
}
