// S28 — HOW THE CRAWLER GETS INTO A STAGING OR LOGGED-IN SITE, CHECKED
// AGAINST THE CRAWLER'S OWN DOOR.
//
// Three things ride a crawl started from the room: this run's LOGIN (an HTTP
// basic-auth pair, or a login form's URL and fields), a ROBOTS.TXT to obey
// instead of the live one, and URL REWRITING rules. The crawler validates all
// three strictly and refuses the WHOLE crawl over one it does not accept, so
// every limit below is the crawler's, copied from where it is enforced, and
// this file runs before anything is stored AND again before a crawl is sent.
//
// [removed when published: a note that named a real site or a private business detail]
//   src/crawler/login.ts              LOGIN_LIMITS
//   src/crawler/url-rewrite.ts        URL_REWRITE_LIMITS
//   src/crawler/robots.ts             ROBOTS_TXT_MAX_BYTES
//   src/app/api/crawl/start/route.ts  LoginSchema, loginRefusal, UrlRewriteSchema
//
// STRICTER THAN THE DOOR in one place, never looser: the crawler lets a login
// travel over plain http on a trusted local network (its test switch); a
// customer's site never is one, so here a login is https or nothing.
//
// NOTHING HERE EVER ECHOES A VALUE. Every reason is fixed text: a refusal is
// shown on screen and may be logged, and the value it is about may be a
// password.
//
// BROWSER-SAFE ON PURPOSE: no imports. The room's form uses these same
// functions to say what is wrong before anything is sent.

/** The crawler's numbers. Frozen: a copy that drifted is the failure this
 *  file exists to prevent. */
export const SITE_ACCESS_LIMITS = Object.freeze({
  maxUsernameChars: 256,
  maxPasswordChars: 1024,
  maxFields: 20,
  maxFieldNameChars: 128,
  maxFieldValueChars: 4096,
  maxLoginUrlChars: 2048,
  /** 500 KiB, the size Google reads of a robots.txt. Counted in bytes. */
  maxRobotsBytes: 500 * 1024,
  maxRemoveParams: 50,
  maxParamChars: 128,
  maxReplaceRules: 20,
  maxFindChars: 256,
  maxReplaceChars: 256,
});

const NO_CONTROL = /^[^\u0000-\u001f\u007f]*$/;
const utf8Bytes = (s) => new TextEncoder().encode(s).length;
const pathOf = (u) => u.pathname.replace(/\/+$/, '') || '/';

function url(raw) {
  try { return new URL(String(raw ?? '').trim()); } catch { return null; }
}

/**
 * A login, as the owner typed it, for the site at `siteUrl` (the workspace's
 * own address — every crawl from the room starts there).
 *
 * Input: `{ kind: 'basic', username, password }` or
 *        `{ kind: 'form', loginUrl, fields: { name: value, ... } }`.
 * Output: `{ ok: true, login }` in the crawler's exact shape, or
 *         `{ ok: false, reason }`.
 */
export function checkSiteLogin(input, siteUrl) {
  const L = SITE_ACCESS_LIMITS;
  const site = url(siteUrl);
  if (!site) return { ok: false, reason: 'This workspace has no site address on record, so a login has nowhere to go. Set it in Settings first.' };
  if (site.protocol !== 'https:') return { ok: false, reason: 'A login is only ever sent over https, and this site’s address is not https.' };
  const kind = input?.kind;
  if (kind === 'basic') {
    const username = String(input?.username ?? '');
    const password = String(input?.password ?? '');
    if (username.length === 0 || username.length > L.maxUsernameChars) return { ok: false, reason: `The login name must be 1 to ${L.maxUsernameChars} characters.` };
    if (username.includes(':') || !NO_CONTROL.test(username)) return { ok: false, reason: 'The login name may not contain a colon or a control character.' };
    if (password.length === 0 || password.length > L.maxPasswordChars) return { ok: false, reason: `The password must be 1 to ${L.maxPasswordChars} characters.` };
    if (!NO_CONTROL.test(password)) return { ok: false, reason: 'The password may not contain a control character.' };
    return { ok: true, login: { kind: 'basic', username, password } };
  }
  if (kind === 'form') {
    const raw = String(input?.loginUrl ?? '').trim();
    const form = url(raw);
    if (!form || raw.length > L.maxLoginUrlChars) return { ok: false, reason: 'The login page must be a web address.' };
    if (form.username || form.password) return { ok: false, reason: 'The login page address may not carry a login name or password.' };
    if (form.protocol !== 'https:') return { ok: false, reason: 'The login page must be https.' };
    if (form.origin !== site.origin) return { ok: false, reason: `The login page must be on ${site.origin}, the site the crawl starts on.` };
    if (pathOf(form) === pathOf(site)) return { ok: false, reason: 'The login page cannot be the page the crawl starts on.' };
    const entries = Object.entries(input?.fields ?? {});
    if (entries.length === 0 || entries.length > L.maxFields) return { ok: false, reason: `A login form needs 1 to ${L.maxFields} fields.` };
    const checked = [];
    for (const [name, value] of entries) {
      if (name.length === 0 || name.length > L.maxFieldNameChars || !NO_CONTROL.test(name)) {
        return { ok: false, reason: `A field name must be 1 to ${L.maxFieldNameChars} characters, with no control characters.` };
      }
      const v = String(value ?? '');
      if (v.length > L.maxFieldValueChars || !NO_CONTROL.test(v)) {
        return { ok: false, reason: `A field value must be at most ${L.maxFieldValueChars} characters, with no control characters.` };
      }
      checked.push([name, v]);
    }
    // fromEntries, not assignment: a field the form names `__proto__` is a
    // field like any other, never the object's prototype.
    return { ok: true, login: { kind: 'form', loginUrl: form.toString(), fields: Object.fromEntries(checked) } };
  }
  return { ok: false, reason: 'Choose how the site asks for a login: a browser password prompt or a login page.' };
}

/**
 * A robots.txt and URL rewriting rules, as the owner typed them. Empty means
 * none (null), which sends nothing — the crawl then reads the live file and
 * rewrites nothing, exactly as before.
 *
 * Input: `{ customRobotsTxt, removeParams: string[], replace: [{ find, replace }] }`.
 * Output: `{ ok: true, rules: { customRobotsTxt, urlRewrite } }` or `{ ok: false, reason }`.
 */
export function checkStagingRules(input) {
  const L = SITE_ACCESS_LIMITS;
  const robots = String(input?.customRobotsTxt ?? '');
  if (utf8Bytes(robots) > L.maxRobotsBytes) return { ok: false, reason: 'The robots.txt is over 500 KiB, more than Google reads of one.' };
  if (robots.includes('\u0000')) return { ok: false, reason: 'The robots.txt may not contain a NUL character.' };

  const params = (Array.isArray(input?.removeParams) ? input.removeParams : [])
    .map((p) => String(p ?? '').trim()).filter((p) => p !== '');
  if (params.length > L.maxRemoveParams) return { ok: false, reason: `At most ${L.maxRemoveParams} parameters can be removed.` };
  for (const p of params) {
    if (p.length > L.maxParamChars || !NO_CONTROL.test(p) || /[&=#]/.test(p)) {
      return { ok: false, reason: `A parameter name is at most ${L.maxParamChars} characters, without &, = or #.` };
    }
  }

  const replace = (Array.isArray(input?.replace) ? input.replace : [])
    .map((r) => ({ find: String(r?.find ?? ''), replace: String(r?.replace ?? '') }))
    .filter((r) => r.find !== '' || r.replace !== '');
  if (replace.length > L.maxReplaceRules) return { ok: false, reason: `At most ${L.maxReplaceRules} rewrite rules.` };
  for (const r of replace) {
    if (r.find.length === 0) return { ok: false, reason: 'A rewrite rule needs something to find.' };
    if (r.find.length > L.maxFindChars || r.replace.length > L.maxReplaceChars) {
      return { ok: false, reason: `A rewrite rule finds at most ${L.maxFindChars} characters and writes at most ${L.maxReplaceChars}.` };
    }
    if (!NO_CONTROL.test(r.find) || !NO_CONTROL.test(r.replace)) return { ok: false, reason: 'A rewrite rule may not contain a control character.' };
  }

  const urlRewrite = params.length || replace.length
    ? { ...(params.length ? { removeParams: params } : {}), ...(replace.length ? { replace } : {}) }
    : null;
  return { ok: true, rules: { customRobotsTxt: robots.trim() === '' ? null : robots, urlRewrite } };
}

/** The crawl config keys for stored rules: `{}` for a site with none, which
 *  sends exactly the body a crawl always sent. A stored value that no longer
 *  passes is left out rather than failing the crawl. */
export function stagingConfig(row) {
  const checked = checkStagingRules({
    customRobotsTxt: row?.custom_robots_txt ?? '',
    removeParams: row?.url_rewrite?.removeParams,
    replace: row?.url_rewrite?.replace,
  });
  if (!checked.ok) return {};
  const { customRobotsTxt, urlRewrite } = checked.rules;
  return { ...(customRobotsTxt ? { customRobotsTxt } : {}), ...(urlRewrite ? { urlRewrite } : {}) };
}
