import type { PgDriver } from './connections-store.ts';
import type { ConnectEnvironment } from './config.ts';
import { brokeredCredentials, isProxyAuthError, markBrokeredNeedsReauth } from './vault.ts';
import {
  pipedreamAccountScopes,
  pipedreamProxyFetch,
  pipedreamProxyTransport,
  type PipedreamDeps,
} from './pipedream.ts';
import { ProxyUpstreamError, vendorErrorToken } from './google-transport.ts';
import {
  defaultSitemapUrl,
  feedpathUnderProperty,
  hasSitemapWriteScope,
  inspectLink,
  sitemapGetRequest,
  sitemapState,
  sitemapSubmitRequest,
  sitemapsListRequest,
  type SitemapState,
} from './gsc-sitemaps.ts';

/**
 * Search Console sitemaps for one workspace — the one implementation the
 * Indexing tab (connect-server routes), `cvl_seo_sitemaps` and
 * `cvl_seo_submit_sitemap` (MCP + REST) all run. Owner decisions Q48/Q49.
 *
 * Every Google call rides the broker's Connect proxy with the tenant's own
 * account (no token enters this process). Nothing here is shown to a person
 * verbatim except `message`, which is written for them: Google and Search
 * Console are named (it is their own product); the broker never is.
 *
 * READ-ONLY IS THE DEFAULT. Listing and reading need only read access. A
 * submit is the single write, it runs only on an explicit confirm, it checks
 * the connection's granted scopes first, and every confirmed press is logged
 * (gsc_sitemap_submissions, 0316) — including the ones that sent nothing.
 */

export interface SitemapServiceDeps {
  store: PgDriver;
  pd: PipedreamDeps;
  environment: ConnectEnvironment;
}

export type SitemapActor = { kind: 'person'; userId: string } | { kind: 'token'; tokenId: string };

export interface ServiceAnswer {
  status: number;
  body: Record<string, unknown>;
}

const PROVIDER = 'google_search_console';

const MESSAGES = {
  needs_write_access:
    'Needs write access to Search Console. Your connection was granted read-only access, so nothing was sent to Google. Grant it once and press Submit again.',
  not_permitted:
    'Google refused: the Google account connected here needs Owner or Full access to this Search Console property to submit sitemaps.',
  bad_sitemap:
    'Google refused this sitemap address. Check that it opens in a browser and sits on this Search Console property.',
  unavailable: 'Google could not be reached just now, so nothing was submitted. Try again in a few minutes.',
  needs_reauth: 'The Search Console connection needs to be reconnected before Google will answer.',
};

/** What to do next once Google has been asked. Google reads a submitted
 *  sitemap on its own schedule, so the hint is a re-check, not a promise. */
export function recheckHint(feedpath: string): Record<string, unknown> {
  return {
    tool: 'cvl_seo_sitemaps',
    args_prefilled: { path: feedpath },
    why: 'Google reads a submitted sitemap on its own schedule. Check again later to see when it was read by Google.',
  };
}

async function siteOrigin(store: PgDriver, ws: string): Promise<string | null> {
  const [row] = await store.query<{ site_url: string | null }>('select site_url from workspaces where id = $1', [ws]);
  return row?.site_url ?? null;
}

async function keepStates(deps: SitemapServiceDeps, ws: string, site: string, states: SitemapState[]): Promise<void> {
  for (const s of states) {
    await deps.store.exec(
      `insert into gsc_sitemap_status (workspace_id, environment, site_url, path, state, checked_at)
       values ($1, $2, $3, $4, $5::jsonb, now())
       on conflict (workspace_id, environment, site_url, path)
       do update set state = excluded.state, checked_at = excluded.checked_at`,
      [ws, deps.environment, site, s.path, JSON.stringify(s)],
    );
  }
}

async function storedStates(
  deps: SitemapServiceDeps,
  ws: string,
  site: string,
  path?: string,
): Promise<{ states: SitemapState[]; checkedAt: string | null }> {
  const rows = await deps.store.query<{ state: SitemapState; checked_at: string | Date }>(
    `select state, checked_at from gsc_sitemap_status
      where workspace_id = $1 and environment = $2 and site_url = $3 and ($4::text is null or path = $4)
      order by path`,
    [ws, deps.environment, site, path ?? null],
  );
  const latest = rows.map((r) => new Date(r.checked_at).toISOString()).sort().pop() ?? null;
  return { states: rows.map((r) => r.state), checkedAt: latest };
}

/** The newest crawl's stored URL Inspection facts (seo-google-facts.mjs),
 *  each page with its manual Search Console link. No Google call. */
async function inspectionFacts(store: PgDriver, ws: string, site: string): Promise<Record<string, unknown> | null> {
  const [row] = await store.query<{ inspection: Record<string, any> | null }>(
    `select google_facts->'inspection' as inspection from seo_audit_runs
      where workspace_id = $1 and google_facts is not null
      order by finished_at desc nulls last limit 1`,
    [ws],
  );
  const ins = row?.inspection;
  if (!ins || ins.state !== 'connected') return null;
  const results = Array.isArray(ins.results) ? (ins.results as Array<Record<string, unknown>>) : [];
  return {
    day: typeof ins.day === 'string' ? ins.day : null,
    property: typeof ins.property === 'string' ? ins.property : site,
    pages: results.slice(0, 100).map((r) => ({
      url: String(r.url ?? ''),
      verdict: typeof r.verdict === 'string' ? r.verdict : null,
      google_says: typeof r.coverageState === 'string' ? r.coverageState : null,
      reason: typeof r.reason === 'string' ? r.reason : null,
      inspect_url: inspectLink(typeof ins.property === 'string' ? ins.property : site, String(r.url ?? '')),
    })),
  };
}

async function recentSubmissions(store: PgDriver, ws: string): Promise<Array<Record<string, unknown>>> {
  const rows = await store.query<{ feedpath: string; result: string; actor_kind: string; created_at: string | Date }>(
    `select feedpath, result, actor_kind, created_at from gsc_sitemap_submissions
      where workspace_id = $1 order by created_at desc limit 10`,
    [ws],
  );
  return rows.map((r) => ({
    feedpath: r.feedpath,
    result: r.result,
    by: r.actor_kind === 'token' ? 'agent' : 'person',
    at: new Date(r.created_at).toISOString(),
  }));
}

async function credentials(deps: SitemapServiceDeps, ws: string) {
  return brokeredCredentials(deps.store, ws, PROVIDER, deps.environment);
}

/**
 * Every sitemap Google has for the property (or the one at `path`), read live
 * and kept; when Google cannot be reached, what Google last said, marked
 * `source: 'stored'`. With the granted-scope answer and the stored inspection
 * facts, so one read fills the whole tab.
 */
export async function readSitemaps(
  deps: SitemapServiceDeps,
  ws: string,
  opts: { path?: string | null } = {},
): Promise<ServiceAnswer> {
  const vault = await credentials(deps, ws);
  if (vault.status !== 'credentials') return { status: 409, body: { status: vault.status } };
  const site = vault.asset_ref;
  const accountId = String(vault.credentials.account_id);
  const path = opts.path ?? undefined;
  if (path !== undefined && !feedpathUnderProperty(site, path)) {
    return { status: 400, body: { error: 'bad_sitemap_url', message: 'That sitemap address is not on this Search Console property.' } };
  }

  const [scopes, inspection, recent, origin] = await Promise.all([
    pipedreamAccountScopes(deps.pd, accountId),
    inspectionFacts(deps.store, ws, site),
    recentSubmissions(deps.store, ws),
    siteOrigin(deps.store, ws),
  ]);
  const common = {
    status: 'ok',
    site,
    write_access: hasSitemapWriteScope(scopes),
    suggested: defaultSitemapUrl(site, origin),
    inspection,
    recent,
  };

  const transport = pipedreamProxyTransport(deps.pd, ws, accountId);
  try {
    let states: SitemapState[];
    if (path !== undefined) {
      const one = await transport.send<Record<string, unknown>>(sitemapGetRequest(site, path));
      states = [sitemapState(one)];
    } else {
      const list = await transport.send<{ sitemap?: Array<Record<string, unknown>> }>(sitemapsListRequest(site));
      states = (list.sitemap ?? []).map(sitemapState);
    }
    await keepStates(deps, ws, site, states);
    return { status: 200, body: { ...common, source: 'google', checked_at: new Date().toISOString(), sitemaps: states } };
  } catch (error) {
    if (isProxyAuthError(error)) {
      await markBrokeredNeedsReauth(deps.store, ws, PROVIDER, deps.environment, accountId);
      return { status: 409, body: { status: 'needs_reauth', message: MESSAGES.needs_reauth } };
    }
    // A get for a sitemap Google does not have is an answer, not an outage.
    if (path !== undefined && error instanceof ProxyUpstreamError && error.status === 404) {
      return { status: 200, body: { ...common, source: 'google', checked_at: new Date().toISOString(), sitemaps: [] } };
    }
    if (!(error instanceof ProxyUpstreamError)) console.error('[gsc-sitemaps] list failed', (error as Error).name);
    const kept = await storedStates(deps, ws, site, path);
    return {
      status: 200,
      body: { ...common, source: 'stored', google: 'unavailable', checked_at: kept.checkedAt, sitemaps: kept.states },
    };
  }
}

async function logPress(
  deps: SitemapServiceDeps,
  ws: string,
  site: string,
  feedpath: string,
  actor: SitemapActor,
  result: 'submitted' | 'needs_write_access' | 'refused' | 'failed',
  detail: string | null,
): Promise<void> {
  await deps.store.exec(
    `insert into gsc_sitemap_submissions
       (workspace_id, environment, site_url, feedpath, actor_kind, actor_user_id, actor_token_id, result, detail)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      ws, deps.environment, site, feedpath, actor.kind,
      actor.kind === 'person' ? actor.userId : null,
      actor.kind === 'token' ? actor.tokenId : null,
      result, detail,
    ],
  );
}

const SCOPE_MARKERS = ['access_token_scope_insufficient', 'insufficient authentication scopes', 'insufficientpermissions'];

/**
 * Submit one sitemap. Without `confirm: true` it is a preview: what would be
 * sent, and whether the connection can send it — no Google call, no log row.
 * With it: scope check, the PUT, a fresh read of the sitemap, a log row
 * whatever the outcome, and a `next` re-check hint.
 */
export async function submitSitemap(
  deps: SitemapServiceDeps,
  ws: string,
  input: { feedpath?: string | null; confirm?: boolean; actor: SitemapActor },
): Promise<ServiceAnswer> {
  const vault = await credentials(deps, ws);
  if (vault.status !== 'credentials') return { status: 409, body: { status: vault.status } };
  const site = vault.asset_ref;
  const accountId = String(vault.credentials.account_id);
  const feedpath = input.feedpath?.trim() || defaultSitemapUrl(site, await siteOrigin(deps.store, ws));
  if (!feedpathUnderProperty(site, feedpath)) {
    return { status: 400, body: { error: 'bad_sitemap_url', message: 'That sitemap address is not on this Search Console property.' } };
  }

  const writeAccess = hasSitemapWriteScope(await pipedreamAccountScopes(deps.pd, accountId));

  if (input.confirm !== true) {
    return {
      status: 200,
      body: {
        status: 'preview',
        site,
        feedpath,
        write_access: writeAccess,
        would: `Submit ${feedpath} to Google Search Console for ${site}. Google then reads it on its own schedule. Submitting a sitemap does not put pages on Google by itself.`,
        ...(writeAccess === false ? { message: MESSAGES.needs_write_access } : {}),
        next: { tool: 'cvl_seo_submit_sitemap', args_prefilled: { feedpath, confirm: true }, why: 'Submit it, once the owner agrees.' },
      },
    };
  }

  if (writeAccess === false) {
    await logPress(deps, ws, site, feedpath, input.actor, 'needs_write_access', null);
    return { status: 409, body: { status: 'needs_write_access', feedpath, message: MESSAGES.needs_write_access } };
  }

  const proxied = pipedreamProxyFetch(deps.pd, ws, accountId);
  const req = sitemapSubmitRequest(site, feedpath);
  let res: Response;
  try {
    res = await proxied(req.url, { method: 'PUT' });
  } catch (error) {
    console.error('[gsc-sitemaps] submit could not reach Google', (error as Error).name);
    await logPress(deps, ws, site, feedpath, input.actor, 'failed', 'unreachable');
    return { status: 502, body: { status: 'failed', feedpath, message: MESSAGES.unavailable } };
  }

  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const token = vendorErrorToken(text);
    const detail = `${res.status}${token ? ` ${token}` : ''}`;
    const lowered = text.toLowerCase();
    if ((res.status === 401 || res.status === 403) && SCOPE_MARKERS.some((m) => lowered.includes(m))) {
      await logPress(deps, ws, site, feedpath, input.actor, 'needs_write_access', detail);
      return { status: 409, body: { status: 'needs_write_access', feedpath, message: MESSAGES.needs_write_access } };
    }
    const asError = new ProxyUpstreamError(res.status, token);
    if (isProxyAuthError(asError)) {
      await markBrokeredNeedsReauth(deps.store, ws, PROVIDER, deps.environment, accountId);
      await logPress(deps, ws, site, feedpath, input.actor, 'failed', detail);
      return { status: 409, body: { status: 'needs_reauth', feedpath, message: MESSAGES.needs_reauth } };
    }
    if (res.status === 403) {
      await logPress(deps, ws, site, feedpath, input.actor, 'refused', detail);
      return { status: 409, body: { status: 'refused', reason: 'not_permitted', feedpath, message: MESSAGES.not_permitted } };
    }
    if (res.status === 400 || res.status === 404) {
      await logPress(deps, ws, site, feedpath, input.actor, 'refused', detail);
      return { status: 409, body: { status: 'refused', reason: 'bad_sitemap', feedpath, message: MESSAGES.bad_sitemap } };
    }
    await logPress(deps, ws, site, feedpath, input.actor, 'failed', detail);
    return { status: 502, body: { status: 'failed', feedpath, message: MESSAGES.unavailable } };
  }

  await logPress(deps, ws, site, feedpath, input.actor, 'submitted', null);
  // The fresh state. Best-effort: the submit already happened, so a failed
  // read says "submitted" without a state rather than failing the press.
  let sitemap: SitemapState | null = null;
  try {
    const one = await pipedreamProxyTransport(deps.pd, ws, accountId).send<Record<string, unknown>>(
      sitemapGetRequest(site, feedpath),
    );
    sitemap = sitemapState(one);
    await keepStates(deps, ws, site, [sitemap]);
  } catch {
    sitemap = null;
  }
  return {
    status: 200,
    body: {
      status: 'submitted',
      site,
      feedpath,
      sitemap,
      message: 'Submitted. Google will read it soon.',
      next: recheckHint(feedpath),
    },
  };
}
