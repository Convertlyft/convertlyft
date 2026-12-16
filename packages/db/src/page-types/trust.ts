import type { PageType, PageTypeStatus } from './types';

/** The columns of a store row the trust gate reads. */
export interface TrustInput {
  status: PageTypeStatus | string;
  type: PageType | string | null;
  platform_certain: boolean;
}

/**
 * THE ONE TRUST GATE (cvl-pt-work ARCHITECTURE H0). A page type may DRIVE something — hide an
 * insight, feed top products, set aside a crawl finding — only when a person or their rule
 * confirmed it, or a platform convention says it (a Shopify /products/x is a product). Every other
 * reading is shown as estimated and may only demote. Nothing else decides this.
 */
export function trustedType(row: TrustInput | null | undefined): string | null {
  if (!row || !row.type) return null;
  if (row.status === 'confirmed') return row.type;
  if (row.status === 'estimated' && row.platform_certain === true) return row.type;
  return null;
}
