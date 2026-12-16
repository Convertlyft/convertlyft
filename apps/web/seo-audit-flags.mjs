// The runtime flags GET /seo/audit stamps on its read (seo-server.mjs), one place: off, each key is left out and the
// room reads exactly as before. Out of seo-server.mjs, which holds its 500-line ceiling.
import { withoutScanFacts } from './seo-audit-poll.mjs';
import { LAYOUT_ITEMS_FLAG } from './seo-layout-items.mjs';

export async function stampAuditFlags(blob, { pool, flagOn }) {
  if (!blob || typeof blob !== 'object') return blob;
  // CVL-444 S2 / CVL-461 S15: seo_digest_audit_truth (set-aside counts), seo_so_far_card (the live "So far" card).
  if (await flagOn(pool, 'seo_digest_audit_truth')) blob.setAside = true;
  if (await flagOn(pool, 'seo_so_far_card')) blob.soFar = true; else delete blob.soFar;
  // CVL-444 S20 / CVL-461 S21: seo_alerts_split (History split); seo_change_push splits it too and adds push, the card's rules.
  if (blob.changes) {
    const push = await flagOn(pool, 'seo_change_push');
    if (push || await flagOn(pool, 'seo_alerts_split')) Object.assign(blob.changes, { split: true }, push ? { push: true } : {});
  }
  // CVL-461 S12: a template-wide finding says it is one fix in its layout.
  if (await flagOn(pool, LAYOUT_ITEMS_FLAG)) blob.layoutItems = true;
  // CVL-461 S13 (seo_shared_order): the one fix-first order on Site audit and the findings list (fix-first-order.ts).
  if (await flagOn(pool, 'seo_shared_order')) blob.sharedOrder = true;
  // CVL-444 S6: each run's scan facts only while seo_scan_stats is on (a copy without them, off).
  return await flagOn(pool, 'seo_scan_stats') ? blob : withoutScanFacts(blob);
}
