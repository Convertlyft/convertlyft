import type { PgDriver } from './driver';
import { RESULTS, neverStampedLine } from './owner-words';

/**
 * Has any event EVER landed on this stage, in any window (MCP/API backlog 44)?
 *
 * The question behind a conversion rate of 0.00%: a stage that is mapped and
 * has never been stamped is not a site where nobody converted, it is a site
 * where the purchase signal never arrives. Internal traffic counts here on
 * purpose — the owner's own test purchase proves the wiring works.
 */
export async function stageEverStamped(db: PgDriver, workspaceId: string, stageId: string): Promise<boolean> {
  const rows = await db.query<{ stamped: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM events_v2 WHERE workspace_id = $1 AND stage_id = $2::uuid) AS stamped`,
    [workspaceId, stageId],
  );
  return rows[0]?.stamped === true;
}

/** The sentence beside a conversion figure on a never-stamped stage: a shop's, and a site whose type is not known yet. */
export const NEVER_STAMPED_REASON =
  'Something is mapped to the purchase stage, and no event has ever landed on it, so there is no rate of sales and enquiries to report — not a rate of zero. Check that the purchase event, or the event that counts as a sale or enquiry, fires on the site (cvl_install_verify, cvl_funnels_list).';

/**
 * CVL-572 place 4: the same sentence in the site's own result (Home's word, RESULTS, as CVL-571): the stage is the step
 * set up to count it, so a sign-up or enquiry site is never told about a purchase stage or a sales rate.
 */
export function neverStampedReason(siteType: string | null): string {
  if (siteType === null || siteType === 'shop' || !(siteType in RESULTS) || siteType === 'unknown') return NEVER_STAMPED_REASON;
  return neverStampedLine(RESULTS[siteType as keyof typeof RESULTS].one);
}
