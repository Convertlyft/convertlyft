import type { ProxyTransport } from './google-transport.ts';
import { gscListSites } from './gsc-client.ts';
import { gbpListLocations } from './gbp-client.ts';
import { pipedreamProxyTransport, type PipedreamDeps } from './pipedream.ts';
import { listPushableRepositories } from './github-custody.ts';
import { proxyUpstream, type BrokeredProvider } from './connect-channels.ts';

/**
 * The ONE per-provider asset dispatch, ported from the old app's
 * `lib/connect-assets.ts` and trimmed to the two brokered providers this
 * service serves. Both consumers ride it: the reconciliation pass (auto-
 * select at the flip to connected) and the asset route (the card's choices).
 * Read-only, always.
 *
 * An asset is what an operator acts on: a GSC site, a GBP location, and — S14 —
 * the ONE GitHub repository a person lets us open draft pull requests on. `id` is
 * what the row stores as asset_ref; `label` is what the card shows a person.
 */

export interface ProviderAsset {
  id: string;
  label: string;
  /** CVL-551: what the bound account may do on it (Search Console's permissionLevel); absent for other providers. */
  permission?: string;
}

export async function listProviderAssets(
  provider: BrokeredProvider,
  transport: ProxyTransport,
): Promise<ProviderAsset[]> {
  switch (provider) {
    case 'google_search_console':
      return (await gscListSites(transport)).map((s) => ({ id: s.siteUrl, label: s.siteUrl, ...(s.permissionLevel ? { permission: s.permissionLevel } : {}) }));
    case 'google_business_profile':
      return (await gbpListLocations(transport)).map((l) => ({
        id: l.name,
        label: l.title || l.name,
      }));
    case 'github':
      return listPushableRepositories(transport);
  }
}

/**
 * How reconcile and the asset route reach the vendor for a bound account: the
 * proxy transport, where Pipedream injects the tenant's credentials
 * server-side. A plain function type so a test hands a fake and never sees
 * the network.
 */
export type AssetEnumerator = (
  workspaceId: string,
  provider: BrokeredProvider,
  accountId: string,
) => Promise<ProviderAsset[]>;

export function proxyAssetEnumerator(deps: PipedreamDeps): AssetEnumerator {
  return (workspaceId, provider, accountId) =>
    listProviderAssets(
      provider,
      pipedreamProxyTransport(deps, workspaceId, accountId, proxyUpstream(provider)),
    );
}
