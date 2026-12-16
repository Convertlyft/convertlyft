// [removed when published: a note that named a real site or a private business detail]
//
// [removed when published: a note that named a real site or a private business detail]
// marketing site and signed in with Google as an existing member. The callback
// claims only for a new signup, so the SEO room's first-load claim did it — into
// [removed when published: a note that named a real site or a private business detail]
// [removed when published: a note that named a real site or a private business detail]
// scan was of.
//
// THE RULE, asked before the claim's first write:
//   * the workspace IS the scan's site (seo-url-list.mjs `onSite`: the same
//     host, `www.` and scheme aside, or a subdomain of it) — claim here;
//   * the person has another workspace for that site — claim nothing here and
//     name it, and the room claims again there, through that workspace's own
//     role gate (so nothing here ever writes to a workspace the request was
//     not authorized for);
//   * this workspace has no site on record, has never crawled one, and they
//     have none for the scan's site — claim here. That is a new signup's
//     workspace (provisioned with no address), exactly where S34 puts its scan.
//     Its first claim does not write an address either, so from then on the
//     site it crawled stands in for one: a no-address workspace that holds a
//     crawl of A is A's, and a later scan of B is not claimed into it;
//   * otherwise — claim nothing, and the room offers to add the site.
//
// WHOSE WORKSPACES is the verified account's id from the role gate, never
// anything in the request body. Only live seats that may run a paid scan
// there (owner, or the `ai_spend` right — the gate's own rule) are offered,
// because a seat that cannot claim there would be sent somewhere to fail.

import { onSite, siteHostOf } from './seo-url-list.mjs';

/** The workspace, among the account's own seats, whose site the scan is of —
 *  that exact host first, then one the scan's host is a subdomain of. A
 *  workspace with no address on record is the site its newest crawl was of. */
async function workspaceForSite(pool, userId, scanUrl) {
  const { rows } = await pool.query(
    `select m.workspace_id::text as id,
            coalesce(nullif(btrim(w.site_url), ''),
                     (select r.summary -> 'run' ->> 'startUrl' from seo_audit_runs r
                       where r.workspace_id = w.id and r.source <> 'list'
                         and r.summary -> 'run' ->> 'startUrl' is not null
                       order by r.started_at desc limit 1)) as site_url
       from workspace_members m join workspaces w on w.id = m.workspace_id
      where m.user_id = $1 and m.removed_at is null
        and (m.role = 'owner' or (m.role in ('admin', 'member') and 'ai_spend' = any(m.rights)))
      order by m.created_at, m.workspace_id`,
    [userId],
  );
  const sites = rows.filter((r) => onSite(scanUrl, r.site_url));
  const host = siteHostOf(scanUrl);
  return (sites.find((r) => siteHostOf(r.site_url) === host) ?? sites[0])?.id ?? null;
}

/** The site a workspace with no address on record has crawled: the start
 *  address of its newest crawl of the site (never a list crawl), or ''. */
async function crawledSite(pool, ws) {
  const { rows } = await pool.query(
    `select summary -> 'run' ->> 'startUrl' as url from seo_audit_runs
      where workspace_id = $1 and source <> 'list' and summary -> 'run' ->> 'startUrl' is not null
      order by started_at desc limit 1`,
    [ws],
  );
  return String(rows[0]?.url ?? '').trim();
}

/**
 * Null when the scan may be claimed into `ws`; otherwise the answer
 * `claim-scan` gives instead of writing: `other_site`, the scan's site, and
 * the account's own workspace for it (or null).
 */
export async function claimSiteRefusal(pool, { ws, scanUrl, userId }) {
  const { rows } = await pool.query(`select site_url from workspaces where id = $1`, [ws]);
  const own = String(rows[0]?.site_url ?? '').trim() || (await crawledSite(pool, ws));
  if (own && onSite(scanUrl, own)) return null;
  const elsewhere = userId && scanUrl ? await workspaceForSite(pool, userId, scanUrl) : null;
  if (!own && !elsewhere) return null;
  const site = siteHostOf(scanUrl);
  return {
    status: 'other_site',
    site,
    workspaceId: elsewhere,
    reason: `That scan is of ${site ?? 'another site'}, not this workspace’s site, so it was not added here.`,
  };
}

/**
 * CVL-567 (Orch 2026-11-01; owner question Q9, open): ONE ACCOUNT PER FREE SCAN. Behind CLAIM_EXCLUSIVE_FLAG,
 * default OFF, so merging changes no live sign-up door: off, a second workspace claims a shared scan as it always has.
 * On, a scan is never claimed into this workspace while another workspace in which the caller holds no live seat
 * already has it. The callback passes no caller, so for it any other holder refuses. The refusal is silent in the room
 * (CrawlKeep drops a refused claim), and the first claim wins.
 * ponytail: check-then-write; two first claims by two accounts in the same instant can both land. A unique index on
 * claimed_scan_id alone closes it, once production's duplicates (if any) are read.
 */
export const CLAIM_EXCLUSIVE_FLAG = 'scan_claim_exclusive';

/** True when another workspace, without a live seat of `userId`, holds a claim of this scan. */
export async function claimHeldElsewhere(pool, { scanId, ws, userId }) {
  const { rows } = await pool.query(
    `select 1 from seo_audit_runs r
      where r.claimed_scan_id = $1 and r.workspace_id <> $2
        and not exists (select 1 from workspace_members m
                         where m.workspace_id = r.workspace_id and m.user_id = $3 and m.removed_at is null)
      limit 1`,
    [scanId, ws, userId],
  );
  return Boolean(rows[0]);
}

/** CVL-567, behind CLAIM_EXCLUSIVE_FLAG (default off: owner Q9): true only while the flag is on and another account holds
 *  the scan (claimHeldElsewhere). Lives here so the claim in seo-actions-audit.mjs stays one line (its 500-line cap). */
export async function claimExclusiveHeld(isFlagOn, pool, { scanId, ws, userId }) {
  return Boolean((await isFlagOn(pool, CLAIM_EXCLUSIVE_FLAG)) && (await claimHeldElsewhere(pool, { scanId, ws, userId })));
}

/** The claim's answer then: refused, and said plainly. */
export const heldElsewhereRefusal = (scanId) => ({ status: 'refused', scanId, reason: 'That scan is already in another account, so it was not claimed here.' });
