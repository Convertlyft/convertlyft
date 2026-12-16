// WHITE-LABEL SETTINGS AND THE AGENCY'S OWN DOMAIN (SEO-1 story 31) —
// `/seo/white-label`, owner only.
//
//   GET  /seo/white-label?ws=<id>[&status=1] -> {brand, domain, domainsAvailable}
//   POST /seo/white-label?ws=<id> {action:'save-brand', name, logo, primaryColor, accentColor}
//   POST /seo/white-label?ws=<id> {action:'add-domain', host}       start the ownership proof
//   POST /seo/white-label?ws=<id> {action:'check-domain'}           read the proof, or Vercel's status
//   POST /seo/white-label?ws=<id> {action:'remove-domain'}          drop the domain, or the proof
//
// THE OWNER'S, LIKE A SHARE LINK. These settings decide what a stranger sees
// and on which host, so every call passes the role gate at `owner` before a
// byte of the body is read (seo-share.mjs says why for links; DESIGN.md §7.2).
//
// THE BRAND (`seo_white_label`, migration 0209) is a name, a logo and two
// colours, and every link of the workspace carries it (`brandOf` below, which
// the public read in seo-share.mjs uses too). Each is checked here before it is
// stored, and the column CHECKs hold the same shapes:
//   - the name: 1 to 80 characters on one line;
//   - the logo: a data URL whose BYTES are a PNG, JPEG or WebP image (the
//     declared type must match the magic number), at most LOGO_MAX_BYTES.
//     SVG is refused: it is a document that can carry script;
//   - the colours: `#rrggbb`, stored lower-case. Any colour is allowed: the
//     report picks black or white text for whatever the agency chose, so its
//     text always meets AA contrast (src/report/brand.js).
//
// THE DOMAIN, IN TWO STEPS, BECAUSE VERCEL WILL NOT TELL AGENCIES APART.
// Every agency's host is added to the one project that serves convertlyft.example,
// so Vercel never asks one workspace to prove a host against another: whoever
// typed it first would get it. That lets a squatter claim an agency's host
// before the agency does, or take over a host whose CNAME still points at us
// after its agency removed it here. So:
//   1. `add-domain` only records the host as PENDING, with a random token, and
//      shows a TXT record to publish at `_report-domain.<host>`. Nothing is
//      reserved and Vercel is not called: anyone may start a proof.
//   2. `check-domain` reads that TXT record from the DNS (`resolveTxt`). Only
//      when it holds this workspace's token is the host RESERVED — the unique
//      index on `seo_white_label.domain` arbitrates, so a host names one
//      workspace at most and the public read serves only its links there — and
//      THEN added to Vercel, whose own DNS record (the CNAME) and status are
//      shown from then on. If Vercel refuses, the reservation is let go and the
//      proof stays, to try again.
//   3. `remove-domain` removes the host from Vercel FIRST, then the row, so a
//      host Vercel still routes here never belongs to no workspace. A pending
//      proof is simply dropped.
//
// VERCEL IS ASKED ONLY WHEN THE ANSWER IS WANTED. A plain GET returns what is
// stored (the room's PDF needs the brand, not the domain's status); the
// white-label card asks with `status=1`, and the domain actions ask as part of
// their answer. Each status is two Vercel calls, so it is never on a hot path.
//
// NEVER ONE OF OURS. convertlyft.example and every subdomain of it, our deployment
// addresses and anything that is an IP address are refused: an agency's host
// is served as "share links and nothing else" (apps/web/report-host.mjs), and
// one of ours handed to an agency would be ours no longer.

import { randomBytes } from 'node:crypto';
import { resolveTxt as dnsResolveTxt } from 'node:dns/promises';
import { readJsonBody } from './seo-guards.mjs';
import { createVercelDomains } from './seo-domains.mjs';
import { isOwnHost } from './report-host.mjs';
// CVL-463 (#28): every SEO JSON writer leaves scrubbed like the room's (seo-money-scrub.mjs).
import { scrubMoney } from './seo-money-scrub.mjs';
import { pricingV2On } from './seo-allowances.mjs';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The most a logo may weigh, as an image. Its data URL is a third larger. */
export const LOGO_MAX_BYTES = 64 * 1024;
/** A request carrying a logo: the data URL, and room for the rest. */
const BODY_MAX_BYTES = 128 * 1024;

const COLOR_RE = /^#[0-9a-f]{6}$/i;
const LOGO_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+=*)$/;
const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const DNS_TIMEOUT_MS = 5000;

/** Where the ownership proof lives, and what it says. */
export const proofName = (host) => `_report-domain.${host}`;
export const proofValue = (token) => `report-domain-verify=${token}`;

/** What the image's own first bytes say it is. */
function sniff(bytes) {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

const blank = (v) => v === undefined || v === null || v === '';

/**
 * What of the workspace a shared report carries: its brand, or null. Read off
 * `seo_white_label`'s own column names, which is how both this module and the
 * public read (seo-share.mjs LINK_SQL) select them.
 */
export function brandOf(row) {
  const brand = {
    name: row?.name ?? null,
    logo: row?.logo ?? null,
    primaryColor: row?.primary_color ?? null,
    accentColor: row?.accent_color ?? null,
  };
  return Object.values(brand).some((v) => v) ? brand : null;
}

/**
 * The brand to store, or the sentence that says why not:
 * { brand: {name, logo, primaryColor, accentColor} } | { reason }.
 */
export function brandProblem(input) {
  const name = blank(input?.name) ? null : input.name;
  if (name !== null && (typeof name !== 'string' || name.trim().length === 0 || name.trim().length > 80 || /[\u0000-\u001f\u007f]/.test(name))) {
    return { reason: 'The name needs to be 1 to 80 characters on one line.' };
  }
  let logo = null;
  if (!blank(input?.logo)) {
    const parts = typeof input.logo === 'string' ? LOGO_RE.exec(input.logo) : null;
    const bytes = parts ? Buffer.from(parts[2], 'base64') : null;
    if (!parts || sniff(bytes) !== parts[1]) return { reason: 'The logo needs to be a PNG, JPEG or WebP image.' };
    if (bytes.length > LOGO_MAX_BYTES) return { reason: 'The logo needs to be 64 KB or smaller. Save a smaller copy and try again.' };
    logo = input.logo;
  }
  const colors = {};
  for (const key of ['primaryColor', 'accentColor']) {
    const value = input?.[key];
    if (blank(value)) colors[key] = null;
    else if (typeof value === 'string' && COLOR_RE.test(value)) colors[key] = value.toLowerCase();
    else return { reason: 'Each colour needs to be a hex colour such as #1a4d8f (#rrggbb).' };
  }
  return { brand: { name: name === null ? null : name.trim(), logo, ...colors } };
}

/** The host to add, or why not: { host } | { reason }. A pasted address is
 *  trimmed to its host; anything with a path, a port or a space is refused. */
export function domainProblem(raw) {
  const host = String(raw ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/$/, '');
  if (host.length === 0 || host.length > 253 || !HOST_RE.test(host) || host.split('.').some((label) => label.length > 63)) {
    return { reason: 'Enter a domain such as reports.youragency.com, with no path or port.' };
  }
  if (/^[0-9.]+$/.test(host)) return { reason: 'Enter a domain name, not an IP address.' };
  if (isOwnHost(host) || host === 'convertlyft.example' || host.endsWith('.convertlyft.example')) {
    return { reason: 'That address is ours, not yours to connect. Use a domain your agency owns.' };
  }
  return { host };
}

/** A fresh proof token: 32 base62 characters, unbiased (seo-share.mjs mints its tokens the same way). */
function mintProofToken() {
  let out = '';
  while (out.length < 32) {
    for (const byte of randomBytes(32)) {
      if (byte >= 248) continue;
      out += ALPHABET[byte % 62];
      if (out.length === 32) break;
    }
  }
  return out;
}

/** Whether the proof record holds this token. A lookup that fails or times out
 *  is "not yet", never "yes". */
async function proofPublished(resolveTxt, host, token) {
  try {
    const records = await Promise.race([
      resolveTxt(proofName(host)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('dns timeout')), DNS_TIMEOUT_MS)),
    ]);
    return records.some((chunks) => chunks.join('') === proofValue(token));
  } catch {
    return false;
  }
}

const DOMAIN_REFUSED = {
  off: [503, { error: 'domains_off', reason: 'Custom domains are not switched on for this deployment yet. Your share links still work on their current address.' }],
  taken: [409, { error: 'domain_taken', reason: 'That domain is connected to another site, so it cannot be added here. Disconnect it there first.' }],
  invalid: [400, { error: 'bad_domain', reason: 'That domain cannot be added. Check the spelling, and that it is one your agency owns.' }],
  unavailable: [503, { error: 'unavailable', reason: 'The domain could not be added just now. Nothing was changed: try again in a minute.' }],
};
const CONNECTED_ELSEWHERE = [409, { error: 'domain_taken', reason: 'That domain is already connected to another workspace.' }];
const HAS_DOMAIN = [409, { error: 'has_domain', reason: 'This workspace already has a domain. Remove it first to connect another.' }];

const SETTINGS_SQL = `select name, logo, primary_color, accent_color, domain, pending_domain, pending_token
                        from seo_white_label where workspace_id = $1`;

/**
 * deps: { pool, requireRole, env, domains, resolveTxt } — `domains` is
 * seo-domains.mjs's client, built from the deployment's env, and `resolveTxt`
 * node:dns's, unless a test hands either in.
 */
export function createWhiteLabelRoutes({ pool, requireRole, env = {}, domains = createVercelDomains({ env }), resolveTxt = dnsResolveTxt }) {
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(scrubMoney(body, pricingV2On())));
  };

  const settings = async (ws) => (await pool.query(SETTINGS_SQL, [ws])).rows[0] ?? null;

  /** The domain as the room shows it. `live`: ask Vercel for a connected
   *  host's status; otherwise say it was not asked. A pending host is its proof. */
  async function domainView(row, live) {
    if (row?.domain) {
      return { host: row.domain, ...(live ? await domains.status(row.domain) : { state: 'unchecked', records: [] }) };
    }
    if (row?.pending_domain) {
      return {
        host: row.pending_domain,
        state: 'proof',
        records: [{ type: 'TXT', name: proofName(row.pending_domain), value: proofValue(row.pending_token) }],
      };
    }
    return null;
  }
  const view = async (row, live = false) => ({
    brand: brandOf(row),
    domain: await domainView(row, live),
    domainsAvailable: domains.configured === true,
  });

  async function saveBrand(ws, body) {
    const checked = brandProblem(body);
    if (checked.reason) return [400, { error: 'bad_brand', reason: checked.reason }];
    const { name, logo, primaryColor, accentColor } = checked.brand;
    await pool.query(
      `insert into seo_white_label (workspace_id, name, logo, primary_color, accent_color)
       values ($1, $2, $3, $4, $5)
       on conflict (workspace_id) do update
         set name = excluded.name, logo = excluded.logo, primary_color = excluded.primary_color,
             accent_color = excluded.accent_color, updated_at = now()`,
      [ws, name, logo, primaryColor, accentColor],
    );
    return [200, await view(await settings(ws))];
  }

  /** Step 1: the host becomes pending, with the TXT record that will prove it. */
  async function addDomain(ws, body) {
    const checked = domainProblem(body?.host);
    if (checked.reason) return [400, { error: 'bad_domain', reason: checked.reason }];
    if (!domains.configured) return DOMAIN_REFUSED.off;
    if ((await settings(ws))?.domain) return HAS_DOMAIN;
    // Already another workspace's: said now, before the agency edits its DNS.
    const owner = await pool.query('select 1 from seo_white_label where domain = $1 and workspace_id <> $2', [checked.host, ws]);
    if (owner.rows.length > 0) return CONNECTED_ELSEWHERE;
    await pool.query(
      `insert into seo_white_label (workspace_id, pending_domain, pending_token) values ($1, $2, $3)
       on conflict (workspace_id) do update
         set pending_domain = excluded.pending_domain, pending_token = excluded.pending_token, updated_at = now()`,
      [ws, checked.host, mintProofToken()],
    );
    return [200, await view(await settings(ws))];
  }

  /** Step 2: the proof read back, then the host reserved and added to Vercel. */
  async function connect(ws, row) {
    const host = row.pending_domain;
    if (!(await proofPublished(resolveTxt, host, row.pending_token))) {
      return [200, { ...(await view(row)), proofFound: false }];
    }
    if (!domains.configured) return DOMAIN_REFUSED.off;
    // RESERVE: the unique index decides which workspace owns the host. The
    // proof stays until Vercel has the host, so a refusal can be retried.
    let reserved;
    try {
      reserved = await pool.query(
        `update seo_white_label set domain = pending_domain, domain_added_at = now(), updated_at = now()
          where workspace_id = $1 and domain is null and pending_domain = $2 returning domain`,
        [ws, host],
      );
    } catch (error) {
      if (error?.code === '23505' || /idx_seo_white_label_domain|unique/i.test(error?.message ?? '')) return CONNECTED_ELSEWHERE;
      throw error;
    }
    if (reserved.rows[0]?.domain !== host) return HAS_DOMAIN;
    const added = await domains.add(host);
    if (!added.ok) {
      await pool.query('update seo_white_label set domain = null, domain_added_at = null where workspace_id = $1 and domain = $2', [ws, host]);
      return DOMAIN_REFUSED[added.reason] ?? DOMAIN_REFUSED.unavailable;
    }
    await pool.query('update seo_white_label set pending_domain = null, pending_token = null where workspace_id = $1', [ws]);
    return [200, await view(await settings(ws), true)];
  }

  async function checkDomain(ws) {
    const row = await settings(ws);
    if (!row?.domain && row?.pending_domain) return connect(ws, row);
    if (!row?.domain) return [404, { error: 'no_domain' }];
    // Vercel's verify answers with the status; the rest of the view needs no second read of it.
    const domain = { host: row.domain, ...(await domains.verify(row.domain)) };
    return [200, { ...(await view({ ...row, domain: null, pending_domain: null })), domain }];
  }

  async function removeDomain(ws) {
    const row = await settings(ws);
    if (!row?.domain && row?.pending_domain) {
      await pool.query('update seo_white_label set pending_domain = null, pending_token = null, updated_at = now() where workspace_id = $1', [ws]);
      return [200, await view(await settings(ws))];
    }
    if (!row?.domain) return [404, { error: 'no_domain' }];
    // VERCEL FIRST: a host still routed here never belongs to no workspace.
    const removed = await domains.remove(row.domain);
    if (!removed.ok) {
      return [503, { error: 'unavailable', reason: 'The domain could not be removed just now. Nothing was changed: try again in a minute.' }];
    }
    await pool.query('update seo_white_label set domain = null, domain_added_at = null, updated_at = now() where workspace_id = $1', [ws]);
    return [200, await view(await settings(ws))];
  }

  const ACTIONS = { 'save-brand': saveBrand, 'add-domain': addDomain, 'check-domain': checkDomain, 'remove-domain': removeDomain };

  return async function handleWhiteLabel(req, res, ws) {
    if (!UUID_RE.test(ws)) return json(res, 400, { error: 'bad_workspace' });
    if (req.method !== 'GET' && req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
    // THE GATE FIRST, before the body is read.
    const authz = await requireRole(req, ws, 'owner');
    if (!authz.ok) return json(res, authz.status, { error: authz.error });
    if (req.method === 'GET') {
      const live = new URL(req.url ?? '/', 'http://localhost').searchParams.get('status') === '1';
      return json(res, 200, await view(await settings(ws), live));
    }
    let body;
    try {
      body = await readJsonBody(req, BODY_MAX_BYTES);
    } catch {
      return json(res, 400, { error: 'bad_body' });
    }
    const action = ACTIONS[body?.action];
    if (!action) return json(res, 400, { error: 'unknown_action' });
    const [status, answer] = await action(ws, body);
    return json(res, status, answer);
  };
}
