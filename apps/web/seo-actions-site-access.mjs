// S28 — STAGING AND LOGGED-IN SITES: the room keeps how the crawler gets in.
//
// FREE SETUP, like the custom rules: one table of our own (`seo_site_access`,
// 0200) and Supabase Vault behind it, no provider request, the same
// "Funnels, alerts & tests" right every free /seo/action takes. What the
// settings cost is the crawl they ride on, started by `run-audit`.
//
// THE LOGIN GOES IN, AND NEVER COMES BACK OUT TO THE ROOM. `save-site-login`
// writes it to the vault (seo_site_login_put); `site-access` answers what is
// saved — the kind, the login page, the field NAMES — and never a value. The
// one path back to plain text is `readSiteAccessForCrawl`, called by
// `run-audit` alone, which puts the login in the crawl request and keeps
// nothing: no variable outlives the request, nothing is logged, and a failure
// is a fixed sentence, never an error that might carry what it was handed.
//
// BEFORE 0200 IS APPLIED the table and functions do not exist. A missing
// relation (42P01) or function (42883) is answered as the state it is —
// `not_migrated`, nothing saved — and a crawl runs exactly as before.

import { checkSiteLogin, checkStagingRules, stagingConfig, SITE_ACCESS_LIMITS } from './seo-site-access.mjs';

const isNotMigrated = (error) => error?.code === '42P01' || error?.code === '42883';

const NOT_MIGRATED = {
  status: 'not_migrated',
  reason: 'Staging and logged-in sites need a database change that has not been applied to this site yet. Nothing was saved.',
};

/** Never the error's own message: a database error about a write can quote
 *  the row it refused, and that row held a password. */
const WRITE_FAILED = { status: 'refused', reason: 'That could not be saved just now. Nothing was changed.' };

async function siteUrlOf(pool, ws) {
  const { rows } = await pool.query('select site_url from workspaces where id = $1', [ws]);
  const raw = String(rows[0]?.site_url ?? '').trim();
  try { return raw ? new URL(raw).origin : null; } catch { return null; }
}

async function readRow(pool, ws) {
  const { rows } = await pool.query(
    `select login_kind, login_url, login_field_names, custom_robots_txt, url_rewrite
       from seo_site_access where workspace_id = $1`,
    [ws],
  );
  return rows[0] ?? null;
}

/** CVL-461 S18 — the robots.txt and rewrite rules only, for a door that never carries a login (the MCP door refuses a
 *  saved-login site): the saved login is not read, whatever the row holds. */
export async function readSiteRulesForCrawl(pool, ws) {
  let row;
  try {
    row = await readRow(pool, ws);
  } catch (error) {
    if (isNotMigrated(error)) return { state: 'none', config: {} };
    throw error;
  }
  return row ? { state: 'ready', config: stagingConfig(row) } : { state: 'none', config: {} };
}

/**
 * WHAT A CRAWL OF THIS SITE CARRIES — `run-audit`'s one call, and the only
 * reader of the vault.
 *
 *   { state: 'none',    config: {} }                 nothing saved (or before 0200)
 *   { state: 'ready',   config, login? }             the crawler's exact shapes
 *   { state: 'refused', reason }                     a login is saved and cannot be sent
 *
 * REFUSED, NEVER DOWNGRADED. A site whose login is saved and cannot be read,
 * or no longer fits the site's address, is not crawled without it: a crawl
 * without the login reads the login page and reports it as the site, which is
 * the exact thing S28 exists to stop.
 */
export async function readSiteAccessForCrawl(pool, ws, crawlUrl) {
  let row;
  try {
    row = await readRow(pool, ws);
  } catch (error) {
    if (isNotMigrated(error)) return { state: 'none', config: {} };
    throw error;
  }
  if (!row) return { state: 'none', config: {} };
  const config = stagingConfig(row);
  if (!row.login_kind) return { state: 'ready', config };

  const refused = {
    state: 'refused',
    reason: 'This site’s saved login could not be read just now, so nothing was crawled: a crawl without it would '
      + 'audit the login page instead of the site.',
  };
  let secret;
  try {
    const { rows } = await pool.query('select login_kind, login_origin, login_url, secret from seo_site_login_reveal($1)', [ws]);
    secret = rows[0] ?? null;
  } catch {
    return refused;
  }
  if (!secret?.secret) return refused;
  // PINNED TO THE SITE IT WAS SAVED FOR. A basic-auth pair names no page, so
  // without this a changed workspace address would carry the saved password
  // to whatever server the address now names — and anyone who can change the
  // address and start a crawl could read it off their own server's logs.
  let crawlOrigin = null;
  try { crawlOrigin = new URL(crawlUrl).origin; } catch { /* refused below */ }
  if (!secret.login_origin || secret.login_origin !== crawlOrigin) {
    return {
      state: 'refused',
      reason: 'This site’s saved login was saved for a different site address, so nothing was crawled: a login is '
        + 'only ever sent to the site it was saved for. Save the login again for this address.',
    };
  }
  let parsed;
  try { parsed = JSON.parse(secret.secret); } catch { return refused; }
  const input = secret.login_kind === 'basic'
    ? { kind: 'basic', username: parsed?.username, password: parsed?.password }
    : { kind: 'form', loginUrl: secret.login_url, fields: parsed?.fields };
  const checked = checkSiteLogin(input, crawlUrl);
  if (!checked.ok) {
    return {
      state: 'refused',
      reason: `This site’s saved login no longer fits its address, so nothing was crawled. ${checked.reason} `
        + 'Save the login again.',
    };
  }
  return { state: 'ready', config, login: checked.login };
}

export function createSiteAccessActions(ctx) {
  const { pool, bust } = ctx;

  return {
    // FREE: what is saved — never a credential — and the crawler's limits.
    async 'site-access'(ws) {
      let row;
      try { row = await readRow(pool, ws); } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        throw error;
      }
      return {
        status: 'listed',
        // The origin every crawl from the room starts on, so the form can
        // check a login page against it before anything is sent.
        site: await siteUrlOf(pool, ws),
        login: row?.login_kind
          ? {
            kind: row.login_kind,
            ...(row.login_kind === 'form' ? { loginUrl: row.login_url, fieldNames: row.login_field_names ?? [] } : {}),
          }
          : null,
        customRobotsTxt: row?.custom_robots_txt ?? null,
        urlRewrite: row?.url_rewrite ?? null,
        limits: SITE_ACCESS_LIMITS,
      };
    },

    // FREE: the login, checked against the crawler's door, into the vault.
    async 'save-site-login'(ws, body) {
      const site = await siteUrlOf(pool, ws);
      const checked = checkSiteLogin(body, site);
      if (!checked.ok) return { status: 'refused', reason: checked.reason };
      const { login } = checked;
      const secret = JSON.stringify(login.kind === 'basic'
        ? { username: login.username, password: login.password }
        : { fields: login.fields });
      try {
        await pool.query('select seo_site_login_put($1, $2, $3, $4, $5, $6)', [
          ws, login.kind,
          // The origin it is saved for — checkSiteLogin has just required one.
          new URL(site).origin,
          login.kind === 'form' ? login.loginUrl : null,
          login.kind === 'form' ? Object.keys(login.fields) : null,
          secret,
        ]);
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        return WRITE_FAILED;
      }
      bust(ws);
      return {
        status: 'saved',
        login: login.kind === 'form'
          ? { kind: 'form', loginUrl: login.loginUrl, fieldNames: Object.keys(login.fields) }
          : { kind: 'basic' },
      };
    },

    // FREE: forget the login. The vault secret goes with it.
    async 'remove-site-login'(ws) {
      try {
        const { rows } = await pool.query('select seo_site_login_clear($1) as cleared', [ws]);
        if (!rows[0]?.cleared) {
          return { status: 'not_found', reason: 'No login is saved for this site, so nothing was changed.' };
        }
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        return WRITE_FAILED;
      }
      bust(ws);
      return { status: 'removed' };
    },

    // FREE: the robots.txt and the rewrite rules. Empty clears them.
    async 'save-staging-rules'(ws, body) {
      const checked = checkStagingRules(body);
      if (!checked.ok) return { status: 'refused', reason: checked.reason };
      const { customRobotsTxt, urlRewrite } = checked.rules;
      try {
        await pool.query(
          `insert into seo_site_access (workspace_id, custom_robots_txt, url_rewrite)
           values ($1, $2, $3::jsonb)
           on conflict (workspace_id) do update
             set custom_robots_txt = excluded.custom_robots_txt,
                 url_rewrite = excluded.url_rewrite,
                 updated_at = now()`,
          [ws, customRobotsTxt, urlRewrite === null ? null : JSON.stringify(urlRewrite)],
        );
      } catch (error) {
        if (isNotMigrated(error)) return NOT_MIGRATED;
        return WRITE_FAILED;
      }
      bust(ws);
      return { status: 'saved', customRobotsTxt, urlRewrite };
    },
  };
}
