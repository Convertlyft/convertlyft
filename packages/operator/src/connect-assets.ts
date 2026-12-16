import type { GoogleTransport } from './google-transport';
import type { ConnectProvider } from './connect-channels';
import { isNativeProvider, listInstallationRepositories, type NativeProvider } from './connect-native';
import { pipedreamProxyTransport } from './pipedream';
import { gscListSites } from './gsc-client';
import { ga4ListProperties } from './ga4-client';
import { adsListAccessibleCustomers } from './ads-client';
import { gbpListLocations } from './gbp-client';
import { gitlabListProjects } from './gitlab-client';

/**
 * Connect S3 (CVL-125) — the ONE per-provider asset dispatch. Both consumers
 * ride it: the reconciliation pass (auto-select at the flip to connected) and
 * the selection route (the card's choices). Read-only, always.
 *
 * An asset is what an operator acts on: a GSC site, a GA4 property, an Ads
 * customer, a GBP location. `id` is what vault.credentials hands back as
 * asset_ref; `label` is what the card shows a person.
 */

export interface ProviderAsset {
  id: string;
  label: string;
}

export async function listProviderAssets(
  provider: ConnectProvider,
  transport: GoogleTransport,
): Promise<ProviderAsset[]> {
  switch (provider) {
    case 'google_search_console':
      return (await gscListSites(transport)).map((s) => ({ id: s.siteUrl, label: s.siteUrl }));
    case 'google_analytics':
      return (await ga4ListProperties(transport)).map((p) => ({
        id: p.property,
        label: p.displayName || p.property,
      }));
    case 'google_ads':
      return (await adsListAccessibleCustomers(transport)).map((c) => ({
        id: c.customerId,
        label: c.display,
      }));
    case 'google_my_business':
      return (await gbpListLocations(transport)).map((l) => ({
        id: l.name,
        label: l.title || l.name,
      }));
    // CVL-17: a GitLab project, whose id is its `path_with_namespace` — the
    // exact string `createGitLabClient` addresses a project by, so the picker
    // stores what the push path reads with no reformatting between them.
    case 'gitlab':
      return gitlabListProjects(transport);
  }
}

/** How reconcile and the selection route reach Google for a bound account:
 *  the proxy transport (primary — Pipedream injects the tenant's creds).
 *  Injectable for tests, globalThis-pinned like the Pipedream client seam. */
export type AssetEnumerator = (
  workspaceId: string,
  /** CVL-15: native providers ride the same seam, so the injected fake in a
   *  test sees every provider the real dispatch does. */
  provider: ConnectProvider | NativeProvider,
  accountId: string,
) => Promise<ProviderAsset[]>;

const ENUMERATOR_KEY = '__convertlyftAssetEnumerator__';
const g = globalThis as Record<string, unknown>;

export function setAssetEnumeratorForTesting(fn: AssetEnumerator | null): void {
  if (fn) g[ENUMERATOR_KEY] = fn;
  else delete g[ENUMERATOR_KEY];
}

export async function enumerateAssets(
  workspaceId: string,
  provider: ConnectProvider | NativeProvider,
  accountId: string,
): Promise<ProviderAsset[]> {
  const injected = g[ENUMERATOR_KEY] as AssetEnumerator | undefined;
  if (injected) return injected(workspaceId, provider, accountId);
  // CVL-15: a native provider has no Pipedream proxy to ride. The dispatch
  // stays HERE rather than forking the route, so the card's picker, its
  // fresh-enumeration validation and the auto-select at bind are one code path
  // for every provider — which is the whole reason this module exists.
  if (isNativeProvider(provider)) return listInstallationRepositories(accountId);
  return listProviderAssets(provider, pipedreamProxyTransport(workspaceId, accountId));
}
