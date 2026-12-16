// AN AGENCY'S OWN DOMAIN, THROUGH VERCEL'S DOMAINS API (SEO-1 story 31).
//
// [removed when published: a note that named a real site or a private business detail]
// convertlyft.example (`convertlyft`, the project deploy-prod.yml ships to), so
// the same deployment answers it; staging/middleware.js then lets that host
// serve share links and nothing else (apps/web/report-host.mjs). This module
// is the four calls that takes, and nothing more:
//
//   add     POST   /v10/projects/{project}/domains            {name}
//   status  GET    /v9/projects/{project}/domains/{host}       ownership: verified + TXT challenge
//           GET    /v6/domains/{host}/config?projectIdOrName  routing: misconfigured + recommended record
//   verify  POST   /v9/projects/{project}/domains/{host}/verify
//   remove  DELETE /v9/projects/{project}/domains/{host}
//
// WHETHER A DOMAIN IS LIVE IS VERCEL'S ANSWER, ASKED EACH TIME. Nothing here
// caches it and no column stores it: a stored "verified" would go stale the
// day the agency changes its DNS. The records shown to the agency are the
// ones Vercel recommends for this project, its first-ranked CNAME for a
// subdomain or its first-ranked address for an apex, never a value typed into
// this file; if Vercel cannot be read, the room says so and shows none.
//
// THE CREDENTIALS ARE THE DEPLOYMENT'S OWN, AND NARROW BY NAME:
// `CVL_DOMAINS_TOKEN` (a Vercel access token), `CVL_DOMAINS_PROJECT` (the
// project id) and `CVL_DOMAINS_TEAM` (the team id, optional). It deliberately
// does NOT fall back to `VERCEL_TOKEN`, the CI deploy token with write over
// every project on the account: whether a token of that reach sits in a
// public app's runtime is the owner's decision, made by setting these three.
// Unset, every call answers "off" and the room says custom domains are not
// switched on, without calling anything.

const API = 'https://api.vercel.com';
const TIMEOUT_MS = 8000;

/** The three settings, or null when the domains API is not switched on here. */
export function domainsSettings(env = {}) {
  const token = String(env.CVL_DOMAINS_TOKEN ?? '').trim();
  const project = String(env.CVL_DOMAINS_PROJECT ?? '').trim();
  if (!token || !project) return null;
  return { token, project, team: String(env.CVL_DOMAINS_TEAM ?? '').trim() || null };
}

/** Why Vercel refused an add, in the room's own three words. */
function refusal(status) {
  if (status === 409) return 'taken';
  if (status === 400 || status === 403) return 'invalid';
  return 'unavailable';
}

const firstRanked = (list) => [...(Array.isArray(list) ? list : [])].sort((a, b) => Number(a?.rank) - Number(b?.rank))[0];
const bare = (value) => String(value ?? '').replace(/\.$/, '');

/**
 * The record that routes `host` here: a CNAME for a subdomain, an A record for
 * an apex (a CNAME is not allowed at a zone's apex). From Vercel's
 * recommendation for this project, or none.
 */
function routingRecord(host, apexName, config) {
  if (host === apexName) {
    const address = firstRanked(config?.recommendedIPv4)?.value?.[0];
    return address ? { type: 'A', name: host, value: bare(address) } : null;
  }
  const target = firstRanked(config?.recommendedCNAME)?.value;
  return target ? { type: 'CNAME', name: host, value: bare(target) } : null;
}

/** deps: { env, fetchFn } — fetchFn is the test seam. */
export function createVercelDomains({ env = {}, fetchFn = fetch } = {}) {
  const settings = domainsSettings(env);

  async function call(method, path, query = {}, body) {
    const params = new URLSearchParams(query);
    if (settings.team) params.set('teamId', settings.team);
    const response = await fetchFn(`${API}${path}?${params}`, {
      method,
      headers: { authorization: `Bearer ${settings.token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const json = await response.json().catch(() => null);
    return { status: response.status, ok: response.ok, json };
  }

  const domainPath = (host) => `/v9/projects/${encodeURIComponent(settings.project)}/domains/${encodeURIComponent(host)}`;

  async function status(host) {
    if (!settings) return { state: 'unknown', records: [] };
    try {
      const domain = await call('GET', domainPath(host));
      if (domain.status === 404) return { state: 'missing', records: [] };
      if (!domain.ok || !domain.json) return { state: 'unknown', records: [] };
      const config = await call('GET', `/v6/domains/${encodeURIComponent(host)}/config`, { projectIdOrName: settings.project });
      if (!config.ok || !config.json) return { state: 'unknown', records: [] };
      const verified = domain.json.verified === true;
      const challenges = verified ? [] : (domain.json.verification ?? [])
        .filter((v) => v?.type === 'TXT' && v.domain && v.value)
        .map((v) => ({ type: 'TXT', name: bare(v.domain), value: String(v.value) }));
      const routing = routingRecord(host, domain.json.apexName, config.json);
      const state = !verified ? 'verify' : config.json.misconfigured === false ? 'live' : 'dns';
      return { state, records: [...challenges, ...(routing ? [routing] : [])] };
    } catch (error) {
      console.error('[seo-domains] status failed:', error?.message ?? error);
      return { state: 'unknown', records: [] };
    }
  }

  return {
    configured: settings !== null,

    async add(host) {
      if (!settings) return { ok: false, reason: 'off' };
      try {
        const made = await call('POST', `/v10/projects/${encodeURIComponent(settings.project)}/domains`, {}, { name: host });
        if (made.ok) return { ok: true };
        // Logged for us; the owner reads one of three sentences.
        console.error('[seo-domains] add refused:', made.status, made.json?.error?.code ?? '');
        return { ok: false, reason: refusal(made.status) };
      } catch (error) {
        console.error('[seo-domains] add failed:', error?.message ?? error);
        return { ok: false, reason: 'unavailable' };
      }
    },

    status,

    async verify(host) {
      if (!settings) return { state: 'unknown', records: [] };
      try {
        // A refusal here is Vercel saying the TXT record is not there yet;
        // the status below says the same, with the record to add.
        await call('POST', `${domainPath(host)}/verify`);
      } catch (error) {
        console.error('[seo-domains] verify failed:', error?.message ?? error);
      }
      return status(host);
    },

    async remove(host) {
      if (!settings) return { ok: false, reason: 'off' };
      try {
        const gone = await call('DELETE', domainPath(host));
        // Already gone from the project is removed.
        if (gone.ok || gone.status === 404) return { ok: true };
        console.error('[seo-domains] remove refused:', gone.status, gone.json?.error?.code ?? '');
        return { ok: false, reason: 'unavailable' };
      } catch (error) {
        console.error('[seo-domains] remove failed:', error?.message ?? error);
        return { ok: false, reason: 'unavailable' };
      }
    },
  };
}
