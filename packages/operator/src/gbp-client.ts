import { vendorUrl } from './vendor-endpoints';
import {
  InvalidPropertyRefError,
  type GoogleApiRequest,
  type GoogleTransport,
} from './google-transport';

/**
 * Connect S3 (CVL-125) — the thin Google Business Profile client: accounts,
 * then each account's locations, read-only, solely for the asset-selection
 * card. Version-pinned (v1 on both hosts) under the same panel exception as
 * ads-client; CVL-87's canary asserts the endpoints.
 *
 * QUOTA HONESTY: Business Profile API access is granted per OAuth client by
 * Google, separately from consent. A client without the grant answers these
 * reads with quota errors — the caller surfaces that as "Google hasn't let us
 * read this yet", never as a broken connection.
 */

export interface GbpLocation {
  /** Resource name, e.g. "locations/456" — the asset ref. */
  name: string;
  title: string;
}

export function gbpListAccountsRequest(): GoogleApiRequest {
  return { method: 'GET', url: vendorUrl('gbp_accounts', '/accounts') };
}

export function gbpListLocationsRequest(accountName: string): GoogleApiRequest {
  if (!/^accounts\/[^/?#\s]+$/.test(accountName)) {
    throw new InvalidPropertyRefError(`GBP account ref must be accounts/<id>: ${accountName}`);
  }
  return {
    method: 'GET',
    url:
      vendorUrl('gbp_info', `/${accountName}/locations`) +
      `?readMask=${encodeURIComponent('name,title')}&pageSize=100`,
  };
}

/** Every location across the grant's accounts, flattened. */
// ponytail: one page per account (100 locations) — add pagination when a
// tenant with more than 100 locations exists.
export async function gbpListLocations(transport: GoogleTransport): Promise<GbpLocation[]> {
  const accounts = await transport.send<{ accounts?: Array<{ name?: string }> }>(
    gbpListAccountsRequest(),
  );
  const out: GbpLocation[] = [];
  for (const account of accounts.accounts ?? []) {
    if (!account.name) continue;
    const body = await transport.send<{
      locations?: Array<{ name?: string; title?: string }>;
    }>(gbpListLocationsRequest(account.name));
    for (const location of body.locations ?? []) {
      if (!location.name) continue;
      out.push({ name: location.name, title: location.title ?? '' });
    }
  }
  return out;
}
