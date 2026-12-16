/**
 * THE CONSENT SCREEN — and the signed blob that carries the request across the
 * press.
 *
 * This page is the whole safety argument for connecting by URL. An MCP client
 * asks for access; the only thing standing between that request and a
 * workspace's data is a person reading one page and pressing one button. So
 * the page has exactly one job and the voice law is binding on it:
 *
 *   NAME THE WORKSPACE. Not "your account", not "Convertlyft" — the tenant, by
 * [removed when published: a note that named a real site or a private business detail]
 *   thing the credential will actually be bound to. A consent screen that does
 *   not say WHICH tenant is being granted is what makes this dangerous rather
 *   than convenient, and it is the requirement this file exists to meet.
 *
 * WHY THE PENDING REQUEST IS SIGNED RATHER THAN STORED. The GET that renders
 * this page is reachable by any signed-in account, so writing a row per render
 * would be a per-page-view row source. Instead the authorization request is
 * serialised, HMAC'd, and carried in the form. Nothing is written until
 * somebody presses Allow. Three properties fall out of that:
 *
 *   1. The request cannot be edited between the screen and the press. A scope
 *      or a redirect changed in the HTML invalidates the signature.
 *   2. THE BLOB IS BOUND TO THE ACCOUNT that was shown the page, and the POST
 *      re-reads the cookie and refuses a mismatch. That is also this form's
 *      CSRF defence, and it is a complete one: an attacker cannot obtain a blob
 *      for a victim's account, because issuing one requires the victim's
 *      cookie. `SameSite=Lax` on that cookie is the second, independent layer —
 *      a cross-site POST does not carry it at all.
 *   3. It expires. A consent screen left open overnight is not consent.
 *
 * NO EXTERNAL ASSETS. One HTML document, styles inline, no script, no font
 * fetch, no image. This page is served to a browser that may be pointed at a
 * loopback port with no network, and a consent screen that renders unstyled
 * because a CDN is slow is a consent screen somebody presses without reading.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import type { ApiScope } from '../../../../packages/db/src/api-tokens';
import {
  can,
  rightForWriteScope,
  type MemberRole,
  type Membership,
} from '../../../../packages/db/src/members';
import type { ClientIdentity } from './client-identity';
import { CONSENT_STYLE } from './consent-style';
import { OPT_IN_LABEL, type AuthorizeRequest } from './request';

export { CONSENT_STYLE };

/** Ten minutes. Long enough to read the page and pick a workspace; short
 *  enough that a tab left open is not a standing grant. */
export const CONSENT_TTL_MS = 600_000;

export interface PendingConsent extends AuthorizeRequest {
  /** The account the page was rendered for. The POST refuses any other. */
  userId: string;
  /** Epoch ms. */
  exp: number;
}

/**
 * WHAT EACH SCOPE ACTUALLY LETS THE APP DO, in an owner's words.
 *
 * TYPED AS `Record<ApiScope, string>` DELIBERATELY. The vocabulary is fixed in
 * `api-tokens.ts` and this table must cover all of it — so a scope added there
 * without a sentence here is a COMPILE ERROR, not a consent screen that renders
 * a bare identifier at the one moment a person is deciding whether to trust it.
 * That is the same structural trick `pat-routes.ts` uses to stop a read route
 * demanding a write scope.
 */
export const SCOPE_SENTENCE: Record<ApiScope, string> = {
  'workspaces:read': 'See which sites this account can read, and which accounts are connected to them.',
  'reports:read': 'Read the numbers — visitors, sales and enquiries, revenue, Google rankings and the site check.',
  'sessions:read': 'Read visit counts, where visits came from, and how many hit no error.',
  'replays:read': 'See which visit recordings exist. It cannot play one.',
  'issues:read': 'Read the JavaScript errors this site has thrown.',
  'board:read': 'Read your to-dos and where each one stands.',
  'changes:read': 'Read the changes that have been proposed to this site.',
  'changes:write': 'Propose a change to this site. A person still has to approve it before anything ships.',
  'proposals:read': 'Read the changes waiting for somebody to approve them.',
  'proposals:write': 'Add a change to the approval queue. It cannot approve one.',
  'operator:run': 'Ask the agent a question, which spends from this workspace’s daily model budget.',
  'memory:read': 'Read what has already been worked out for this site — what we found, decisions and open questions.',
  'memory:write': 'Add a note to what has been worked out for this site: what was found, a decision, a preference or an open question. It cannot change or delete a note. It changes no measurement and nothing on your site.',
  'issues:write': 'Say that a fix for one of these errors is live, which starts the check on whether it stayed fixed.',
  'crawl:run': 'Start crawls of public websites, and of this site, with the Convertlyft crawler. Each crawled page counts toward your plan’s monthly page allowance. One crawl runs at a time, up to 5,000 pages (covers most websites). It changes nothing on your site.',
  // A7: all seven free actions, by name (seo-room.ts asWrite). Q51 added the recording paths.
  'seo:write': 'Make changes in the SEO room: track searches, stop tracking them, pin or dismiss a competitor, act on a to-do, mark a search as money or not money, map a search to a page, and add searches. It can also look up search data for any site, run the SEO chain and make an SEO content brief; those are included in your plan, inside the daily limit, without asking each time. It can also choose which of your pages are masked or skipped in recordings. It never edits your site’s pages.',
  // Page types (PT19): the epic's own words.
  'pages:write': 'Set what your pages are (product, category, contact…) and make rules like “pages under /services/ are Service pages”. It changes how pages are grouped in your reports. It changes nothing on your site.',
  // CVL-388 S9: cvl_todo_mark; S9-3: cvl_todo_add.
  'board:write': 'Mark your to-dos: Later, Not a problem, I fixed it (check), or back to To do, and add a to-do of your own to What to do. It never marks one Confirmed fixed: only the next check does that. It changes nothing on your site.',
};

/** The "only if the owner gave you the right" note each opt-in carries (A7). */
export const OWNER_NOTE: Partial<Record<ApiScope, string>> = {
  'crawl:run': 'On a site you do not own, it is granted only if the owner gave you the right to spend.',
  'seo:write': 'On a site you do not own, it is granted only if the owner gave you the right to make changes.',
  'pages:write': 'On a site you do not own, it is granted only if the owner gave you the Tasks & recommendations right.',
  'board:write': 'On a site you do not own, it is granted only if the owner gave you the Tasks & recommendations right.',
  'memory:write': 'On a site you do not own, it is granted only if the owner gave you the right to spend.',
};

/** Where a person sees and revokes what they connected (F7). */
export const CONNECTED_APPS_PATH = '/app/#/connected-apps';

export interface ConsentWorkspace {
  workspace_id: string;
  name: string;
  role: MemberRole;
  /** The workspace's site address, shown as its domain (F4). */
  site_url?: string | null;
}

export interface ConsentPageInput {
  origin: string;
  /** Who is asking, as far as this server can check (client-identity.ts, F8). */
  identity: ClientIdentity;
  redirectUri: string;
  pending: PendingConsent;
  workspaces: readonly ConsentWorkspace[];
  /** The signed blob, already built. */
  token: string;
  email: string;
  /** Why the typed site address was refused (F6), shown beside the field. */
  siteError?: string | null;
}

/** HTML-escape. Every value below is untrusted — a client name and a redirect
 *  URI both arrive from an unauthenticated registration. */
export function esc(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** The scopes this workspace seat can actually grant, and the ones it cannot.
 *  A write scope is grantable only while the seat holds the right it belongs
 *  to (TEAM-INVITES Q29) — the same ceiling the resolver enforces at use, so the
 *  screen never promises a write the resolver will refuse. */
export function splitByRole(
  scopes: readonly ApiScope[],
  seat: Membership,
  isWrite: (scope: ApiScope) => boolean,
): { granted: ApiScope[]; withheld: ApiScope[] } {
  const grantable = (scope: ApiScope): boolean => {
    if (!isWrite(scope)) return true;
    const needed = rightForWriteScope(scope);
    return needed === 'owner' ? seat.role === 'owner' : can(seat, needed);
  };
  return {
    granted: scopes.filter(grantable),
    withheld: scopes.filter((s) => !grantable(s)),
  };
}

/** The convertlyft mark (apps/web ConvertlyftIcon): the arc follows the text
 *  colour, the arrow keeps the brand green. */
export const MARK = `<svg class="mark" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M17.75 16.82 A7.5 7.5 0 1 1 17.75 7.18" stroke="currentColor" stroke-width="4" stroke-linecap="round"/><path d="M19.34 3.29 L21.64 3.29 L21.64 5.59" stroke="var(--arrow)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
export const EYE = `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>`;

export function page(title: string, body: string, extraStyle = ''): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)} — Convertlyft</title><style>${CONSENT_STYLE}${extraStyle}</style></head>
<body><main><header class="top"><span class="wordmark">${MARK}convertlyft</span></header>${body}</main></body></html>`;
}

/** A refusal or an explanation, with nothing to press. */
export function noticePage(title: string, detail: string, extra = ''): string {
  return page(title, `<h1>${esc(title)}</h1><p>${esc(detail)}</p>${extra}`);
}

function hostOf(uri: string): string {
  try {
    return new URL(uri).host || uri;
  } catch {
    return uri;
  }
}

/** A site address as its domain: no scheme, no "www.", no path. */
function domainOf(siteUrl: string | null | undefined): string | null {
  if (!siteUrl) return null;
  try {
    return new URL(siteUrl).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** F8: the line under the headline that says how the name was checked. */
function whoLine(id: ClientIdentity, redirectUri: string): string {
  const claim = id.claimed !== id.name ? ` It calls itself “${esc(id.claimed)}”.` : '';
  const redirectHost = hostOf(redirectUri);
  switch (id.kind) {
    case 'document':
      return `<p class="who">Verified by its web address, <strong class="host">${esc(id.by ?? id.name)}</strong>.${claim}</p>`;
    case 'known':
      // CVL-462 NV-17 (owner, 7 Nov): it registered itself, so it is unverified even on a product's exact address;
      // the whole address is shown, so a person can see where the code goes.
      return `<p class="who warn"><strong>Unverified app</strong> — it registered itself. The one-time code goes to <strong class="host">${esc(redirectUri)}</strong>, ${esc(id.name)}’s sign-in return address. Only continue if you just started this from ${esc(id.name)}.${claim}</p>`;
    case 'local':
      return `<p class="who">This is a local app on this computer. It calls itself “${esc(id.claimed)}”. The one-time code goes back to this computer and nowhere else.</p>`;
    default:
      return `<p class="who warn"><strong>Unverified app</strong> — only continue if you just started this from your own tool. It calls itself “${esc(id.claimed)}” and asks to be sent back to <strong class="host">${esc(redirectHost)}</strong>.</p>`;
  }
}

export function workspaceRows(workspaces: readonly ConsentWorkspace[]): string {
  return workspaces
    .map((w, i) => {
      const checked = i === 0 ? ' checked' : '';
      const domain = domainOf(w.site_url);
      // A block body, not `=> esc(…)`: the glossary guard reads an arrow's `>` up to the next `<` as one run of words, and
      // that run took the next template's opening quote (CVL-371).
      const meta = [domain, w.role === 'owner' ? 'owner' : 'member'].filter(Boolean).map((s) => { return esc(s!); }).join(' · ');
      return `<label class="ws"><input type="radio" name="workspace_id" value="${esc(w.workspace_id)}"${checked} required><span class="ws-body"><span class="name">${esc(w.name)}</span><span class="meta">${meta}</span><span class="wsid">${esc(w.workspace_id)}</span></span></label>`;
    })
    .join('');
}

/** F6: an account with no site adds one here and comes straight back. */
function addSiteBlock(name: string, siteError: string | null | undefined): string {
  const problem = siteError ? `<p class="problem" id="site-error" role="alert">${esc(siteError)}</p>` : '';
  return `<p>This account has no site on Convertlyft yet. Add yours, and you come straight back here to choose what ${esc(name)} can read. Nothing is shared until you press Allow.</p>
    <label class="field"><span>Your site’s address</span><input type="text" name="site_url" inputmode="url" autocomplete="url" placeholder="example.com" maxlength="200" required${siteError ? ' aria-invalid="true" aria-describedby="site-error"' : ''}></label>
    ${problem}
    <div class="row"><button type="submit" class="primary" name="decision" value="add_site">Add your site</button><button type="submit" name="decision" value="deny" formnovalidate>Cancel</button></div>`;
}

export function optIn(field: string, title: string, scope: ApiScope): string {
  return `<div class="opt"><label><input type="checkbox" name="${field}" value="1"><span class="opt-body"><span class="name">${esc(title)}</span><span class="note">${esc(SCOPE_SENTENCE[scope])} Off unless you tick it. ${esc(OWNER_NOTE[scope] ?? '')}</span></span></label><details><summary>Technical name</summary><code>${esc(scope)}</code></details></div>`;
}

/**
 * The screen itself.
 *
 * The workspace list is a radio group even when there is one workspace: the
 * requirement is that the person SEES which tenant they are granting, and a
 * single named, checked row says that where a hidden field would not.
 *
 * EVERY REQUESTED SCOPE IS LISTED. The reads asked for go under "It can see";
 * the five opt-ins (crawl:run, seo:write, pages:write, board:write, memory:write) go under "It can do", unticked, each
 * with the note that on a site the person does not own it is granted only if
 * the owner gave them that right — the same ceiling `splitByRole` applies at
 * the press, so the screen never promises what the press withholds.
 */
export function consentPage(input: ConsentPageInput, isWrite: (scope: ApiScope) => boolean): string {
  const { pending, workspaces, redirectUri, token, email, identity } = input;
  // Only a host this server checked headlines the page and names the button (CVL-1004). A self-registered client on a
  // known product's address ('known') never headlines as the product (NV-17); a local app's name is its own claim,
  // quoted once in the line under the headline.
  const verified = identity.kind === 'document';
  const name = verified ? identity.name : 'this app';
  const redirectHost = hostOf(redirectUri);
  const who = verified ? esc(identity.name) : identity.kind === 'local' ? 'A local app' : 'An unverified app';
  const headline = `${who} wants to read your Convertlyft site`;
  const initial = verified ? esc(identity.name.trim().charAt(0).toUpperCase() || '?') : '?';

  const head = `<div class="pair" aria-hidden="true"><span class="icon">${initial}</span><span class="swap">⇄</span><span class="icon">${MARK}</span></div>
<h1>${headline}</h1>
${whoLine(identity, redirectUri)}<p class="muted">Signed in as ${esc(email)}. If you did not start this, close this page — nothing has been granted.</p>`;

  const open = `<form method="post" action="${esc(input.origin)}/oauth/authorize">
  <input type="hidden" name="consent" value="${esc(token)}">`;

  if (workspaces.length === 0) {
    return page(
      'Connect an app',
      `${head}${open}<section class="card"><h2>Add your site</h2>${addSiteBlock(name, input.siteError)}</section></form>`,
    );
  }

  const pinned =
    pending.pinnedWorkspaceId === null ? '' : `<p class="muted">${verified ? esc(name) : 'This app'} asked for this site specifically.</p>`;
  const see = pending.scopes
    .filter((s) => !isWrite(s))
    // A block body, not `=> \`<li>…`: the glossary guard reads an arrow's `>` up to the next `<` as one run of words, and
    // that run took this template's opening quote, so it read the code after the form as copy (CVL-371).
    .map((s) => { return `<li><details><summary>${EYE}<span>${esc(SCOPE_SENTENCE[s])}</span></summary><code>${esc(s)}</code></details></li>`; })
    .join('');

  return page(
    'Connect an app',
    `${head}${open}
  <section class="card"><h2>Which site?</h2>${workspaceRows(workspaces)}${pinned}</section>
  <section class="card"><h2>It can see</h2><ul class="perms">${see}</ul></section>
  <section class="card"><h2>It can do</h2>${optIn('allow_crawl', OPT_IN_LABEL['crawl:run']!, 'crawl:run')}${optIn('allow_seo', OPT_IN_LABEL['seo:write']!, 'seo:write')}${optIn('allow_pages', OPT_IN_LABEL['pages:write']!, 'pages:write')}${optIn('allow_board', OPT_IN_LABEL['board:write']!, 'board:write')}${optIn('allow_notes', OPT_IN_LABEL['memory:write']!, 'memory:write')}</section>
  <p class="muted">If you allow this, ${esc(name)} is sent back to <strong class="host">${esc(redirectHost)}</strong> with a one-time code, and gets a credential for the site you picked and nothing else. You can see and revoke it at any time in <a href="${esc(input.origin)}${CONNECTED_APPS_PATH}">AI apps</a>.</p>
  <div class="row">
    <button type="submit" class="primary" name="decision" value="allow">Allow ${esc(name)}</button>
    <button type="submit" name="decision" value="deny" formnovalidate>Cancel</button>
  </div>
</form>`,
  );
}

/* ------------------------------------------------------------------ */
/* The signed blob                                                     */
/* ------------------------------------------------------------------ */

function sign(payload: string, key: Buffer): string {
  return createHmac('sha256', key).update(payload, 'utf8').digest('base64url');
}

export function sealConsent(pending: PendingConsent, key: Buffer): string {
  return sealBlob(pending, key);
}

/** Any expiring payload, serialised and HMAC'd — the consent form's blob, and
 *  the device approval form's (device.ts). */
export function sealBlob<T extends { exp: number }>(value: T, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
  return `${payload}.${sign(payload, key)}`;
}

/**
 * Open the blob, or refuse it.
 *
 * TIMING-SAFE COMPARISON of the signature, and the length guard before it,
 * because `timingSafeEqual` THROWS on a length mismatch rather than returning
 * false — a forged signature of the wrong length would otherwise be a 500
 * instead of a refusal.
 */
export function openConsent(token: string, key: Buffer, now = Date.now()): PendingConsent | null {
  return openBlob<PendingConsent>(token, key, now);
}

export function openBlob<T extends { exp: number }>(token: string, key: Buffer, now = Date.now()): T | null {
  const dot = token.indexOf('.');
  if (dot <= 0) return null;
  const payload = token.slice(0, dot);
  const given = Buffer.from(token.slice(dot + 1), 'base64url');
  const expected = Buffer.from(sign(payload, key), 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let parsed: T;
  try {
    parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as T;
  } catch {
    return null;
  }
  if (typeof parsed?.exp !== 'number' || parsed.exp <= now) return null;
  return parsed;
}
