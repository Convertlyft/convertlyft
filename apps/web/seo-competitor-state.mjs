// What a pin, a hide or a clear does to the stored competitor scores at once, so the screen moves before the next
// chain run re-scores (split out of seo-room-actions.mjs `set-competitor-state` at its 500-line ceiling, CVL-482).
import { ADDED_NOT_SEEN, AUTO_INCLUDE } from './seo-flow-competitors.mjs';
import { competitorAutoSlots } from './seo-allowances.mjs';

/**
 * CVL-482 1.5: a site the owner adds that no check has seen gets a pinned placeholder row (business lane, in use, no
 * score), so it shows at once in Domains, You vs them and Rankings as "Added, not seen in your checked searches yet".
 * Dated with the market's last scoring, so adding one does not move the "scored {date}" header. A site with any row
 * already (seen in another lane) is left as it is. The chain keeps the placeholder while the pin stands
 * (seo-flow-competitors scoreCompetitors).
 */
export async function addPlaceholder(q, ws, loc, domain) {
  await q(
    `insert into seo_competitor_scores (workspace_id, location_code, domain, lane, score, shared_money, of_money, qualifies, used, state, reason, scored_at)
     select $1, $2, $3, 'business', null, 0,
            (select count(*)::int from seo_keyword_page_map where workspace_id = $1 and location_code = $2 and money), false, true, 'pinned', $4,
            coalesce((select max(scored_at) from seo_competitor_scores where workspace_id = $1 and location_code = $2), now())
      where not exists (select 1 from seo_competitor_scores where workspace_id = $1 and location_code = $2 and domain = $3)`,
    [ws, loc, domain, ADDED_NOT_SEEN]);
}

/**
 * "Used" follows the chain's rule at once: pinned, then the qualifying by score up to what the account's allowance
 * leaves (CVL-482 1.4, no hard-coded top 3). A cleared pin is not left marked used, a new pin pushes out an automatic
 * pick, and an unpinned placeholder (1.5) goes: it was only ever on the list because it was pinned.
 * The allowance is one pot per account, so the pressed site's market goes first and then every other market of every
 * site on the same billing account: each takes at most what the others leave, so the account never passes its limit
 * (only pins alone can).
 */
export async function reshuffleUsed(q, one, ws, loc, env) {
  await reshuffleOne(q, one, ws, loc, env);
  const others = await q(
    `select distinct c.workspace_id, c.location_code from seo_competitor_scores c join workspaces w2 on w2.id = c.workspace_id
      where (w2.id = $1 or w2.billing_account_id = (select billing_account_id from workspaces where id = $1))
        and not (c.workspace_id = $1 and c.location_code = $2)
      order by 1, 2`, [ws, loc]);
  for (const o of others) await reshuffleOne(q, one, o.workspace_id, o.location_code, env);
}

async function reshuffleOne(q, one, ws, loc, env) {
  await q(`delete from seo_competitor_scores where workspace_id = $1 and location_code = $2 and reason = $3 and state <> 'pinned'`, [ws, loc, ADDED_NOT_SEEN]);
  const pins = (await q(`select domain from seo_competitors where workspace_id = $1 and state = 'pinned'`, [ws])).map((r) => r.domain);
  const { slots } = await competitorAutoSlots(one, ws, loc, pins, AUTO_INCLUDE, env);
  await q(`with ranked as (
             select domain, row_number() over (order by score desc nulls last, shared_money desc, domain) as rn
               from seo_competitor_scores
              where workspace_id = $1 and location_code = $2 and lane = 'business' and qualifies and state not in ('pinned', 'dismissed'))
           update seo_competitor_scores s
              set used = s.state = 'pinned' or coalesce((select rn from ranked r where r.domain = s.domain), 2147483647) <= $3,
                  state = case when s.state in ('pinned', 'dismissed') then s.state
                               when coalesce((select rn from ranked r where r.domain = s.domain), 2147483647) <= $3 then 'auto' else 'none' end
            where s.workspace_id = $1 and s.location_code = $2 and s.lane = 'business'`, [ws, loc, slots]);
}
