// The public address (https://wb.example.com) is reached through a Cloudflare tunnel, behind
// Cloudflare Access: the owner signs in there (one-time code to the owner's email) before any
// request reaches this machine. Every request that arrives under the public name must still
// carry Access's signed token, and this file checks it: RS256 against the team's published
// keys, issued by the team, for this application (aud), not expired. A request under the public
// name without a good token is refused, so the tunnel alone never opens the workbench.
// The SSH-tunnel way in (localhost) is unchanged.
//
// Settings come from the unit's environment (EnvironmentFile ~/.config/cvl-workbench/public.env):
//   WB_PUBLIC_HOST=wb.example.com  WB_ACCESS_TEAM=<team>.cloudflareaccess.com  WB_ACCESS_AUD=<application aud tag>
import { createPublicKey, verify } from 'node:crypto';

const b64 = (s) => Buffer.from(s, 'base64url');
const json = (s) => JSON.parse(b64(s).toString('utf8'));
const cookie = (req, name) => (String(req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(`${name}=`)) || '').slice(name.length + 1) || null;

/** null when no public address is set up. `certs` is for the checks: it stands in for the team's key list. */
export function createAccess({ host = process.env.WB_PUBLIC_HOST, team = process.env.WB_ACCESS_TEAM, aud = process.env.WB_ACCESS_AUD, certs = null } = {}) {
  if (!host || !team || !aud) return null;
  const issuer = `https://${team}`;
  let keys = new Map(), at = 0;
  const fetchCerts = certs || (async () => (await fetch(`${issuer}/cdn-cgi/access/certs`, { signal: AbortSignal.timeout(5000) })).json());
  async function load(force) {
    if (!force && keys.size && Date.now() - at < 3600_000) return;
    const { keys: list = [] } = await fetchCerts();
    keys = new Map(list.map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
    at = Date.now();
  }

  /** The signed-in email (or 'service' for a service token) when the request carries a good token, else null. */
  async function who(req) {
    const token = req.headers['cf-access-jwt-assertion'] || cookie(req, 'CF_Authorization');
    if (typeof token !== 'string' || token.length > 8192) return null;
    const [h, p, s] = token.split('.');
    if (!h || !p || !s) return null;
    try {
      const head = json(h);
      if (head.alg !== 'RS256') return null;
      await load(false);
      if (!keys.has(head.kid)) await load(true); // the team rotates its keys
      const key = keys.get(head.kid);
      if (!key || !verify('RSA-SHA256', Buffer.from(`${h}.${p}`), key, b64(s))) return null;
      const c = json(p), now = Date.now() / 1000;
      const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
      if (c.iss !== issuer || !auds.includes(aud) || !(c.exp > now) || (c.nbf && c.nbf > now + 60)) return null;
      return c.email || (c.common_name ? 'service' : null);
    } catch { return null; }
  }

  /** A request under the public name. Anything else (localhost over SSH) is not this file's business. */
  const isPublic = (req) => String(req.headers.host || '').toLowerCase() === host;
  return { host, origin: `https://${host}`, isPublic, who };
}
