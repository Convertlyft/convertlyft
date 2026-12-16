// THE ONLY MODULE THAT TOUCHES `document.modelContext` (docs/DESIGN.md §10d.1).
//
// Carried from `apps/web-w7/lib/webmcp/adapter.ts` when W7 was archived
// (2026-08-29). It ported almost unchanged because it never depended on Next:
// it takes a `Document` and returns an outcome, which is exactly the seam that
// let it move between two different frameworks without being rewritten.
//
// ONE FILE, because the IDL churns. The spec's `inputSchema` became an object
// on 14 August 2026 and `executeTool` became an object on the 17th, and the
// polyfill reached v5 in three months. Everything above this line — the
// registry, the consent gate, the rooms — is written against shapes that are
// ours. When the IDL moves again, this file moves and nothing else does.
//
// `document.modelContext`, NOT `navigator.modelContext`. It moved in May 2026
// and every tutorial written before then is wrong about it. This is the single
// most common way a WebMCP integration is silently dead.
//
// THE CONSTRAINTS THIS DESIGNS AROUND, all four:
//   - `[SecureContext]` only. Checked, and refused with its own answer rather
//     than folded into "unavailable" — a developer on plain http needs to be
//     told which of the two it is.
//   - Disabled where `Origin-Agent-Cluster: ?0` is served. Nothing to do here:
//     the binding simply will not exist, and that lands on `unavailable` like
//     any other browser without it.
//   - Iframes are gated by the `tools` Permissions Policy, default `self`. We
//     register in the top document only; nothing here registers from a frame.
//   - Chrome needs an origin-trial token until it ships unflagged — and ours is
//     THIRD-PARTY, which is the detail that silently breaks it. See below.

/** The exact §10d.6 shape, and it is a two-part check on purpose: a browser
 *  that has the object but not the method is a browser mid-rollout, and calling
 *  `registerTool` on it throws where this returns false. */
import { decodeTrialToken } from '../../../../../../packages/db/src/origin-trial';
export function hasWebMCP(doc) {
  const ctx = doc?.modelContext;
  return Boolean(doc) && 'modelContext' in doc && typeof ctx?.registerTool === 'function';
}

/**
 * WHO MAY SEE THESE TOOLS. Our own origins, named, and never `*`.
 *
 * §10d.2: "`exposedTo` stays limited to our own origins." It is a constant
 * rather than a parameter so that widening it is a visible diff in a file about
 * consent, not something somebody defaults.
 */
export const EXPOSED_TO = [
  'https://convertlyft.example',
  'https://www.convertlyft.example',
  'https://staging.convertlyft.example',
  'https://mcp.convertlyft.example',
];

const TRIAL_MARK = 'data-cvl-webmcp-trial';

/**
 * CHROME'S WEBMCP ORIGIN TRIAL ENDS WHEN ITS TOKEN SAYS (CVL-388, owner 2026-10-19). The token carries its own expiry
 * (packages/db/src/origin-trial.ts), so no date lives in this repo: a renewed token (VITE_WEBMCP_TRIAL_TOKEN for the
 * dashboard, the WEBMCP_TRIAL_TOKEN secret for the marketing site's tools, scripts/build-public-tools.mjs) moves the
 * end with it. The ops alerter (webmcp_trial_expiring) says "renew" 14 days before. A token that cannot be read is
 * still injected: Chrome is the judge of it, and an unreadable token is no reason to switch the tools off.
 */

/** Whether `token` has expired by `now` (false when the token cannot be read). */
export function trialEnded(token, now = new Date()) {
  const p = decodeTrialToken(token);
  return p !== null && now.getTime() >= p.expiry.getTime();
}

/**
 * THE ORIGIN-TRIAL TOKEN, INJECTED BY SCRIPT — the line that decides whether
 * any of this works in Chrome.
 *
 * IT CARRIES `isThirdParty: true`, AND THAT IS THE TRAP. Chrome will NOT honour
 * a third-party token from a static `<meta http-equiv="origin-trial">` in the
 * served HTML. It has to be created with `document.createElement('meta')` from
 * a first-party script, and it has to happen BEFORE the first `registerTool` —
 * which is why `registerTools` calls this itself rather than trusting a caller.
 * If `document.modelContext` is undefined in a Chrome build that should support
 * it, this is the first thing to check.
 *
 * The token is not a secret — an origin-trial token is published in the page by
 * design — but it is read from the environment by name and never written into
 * this repository. With no token set this returns `no-token` and everything
 * else still works in browsers that ship WebMCP unflagged.
 */
export function injectOriginTrialToken(doc, token, now = new Date()) {
  if (token === undefined || token === null || token === '') return 'no-token';
  // An expired token enables nothing; injecting it only puts noise in the console.
  if (trialEnded(token, now)) return 'trial-ended';
  if (doc.querySelector(`meta[${TRIAL_MARK}]`) !== null) return 'already';
  const meta = doc.createElement('meta');
  meta.setAttribute('http-equiv', 'origin-trial');
  meta.setAttribute('content', token);
  meta.setAttribute(TRIAL_MARK, '');
  doc.head.appendChild(meta);
  return 'injected';
}

function contextOf(doc) {
  return hasWebMCP(doc) ? doc.modelContext : null;
}

/**
 * Register a room's tools, unregistering them when `signal` aborts.
 *
 * RETURNS AN OUTCOME AND THROWS NOTHING. Every caller is a React effect in a
 * room whose job is to render numbers; a browser that does not have this must
 * cost that room nothing at all. `unavailable` is the answer for almost every
 * visitor today and it is not a failure.
 */
export function registerTools(doc, tools, signal, token, now = new Date()) {
  const ctx = contextOf(doc);
  if (ctx === null) return 'unavailable';
  // `[SecureContext]`. Checked AFTER the binding, because a browser without the
  // binding tells us nothing about the context and "insecure" would be a guess.
  if (doc.defaultView?.isSecureContext === false) return 'insecure-context';

  injectOriginTrialToken(doc, token, now);

  for (const tool of tools) {
    // registerTool answers a Promise that rejects on a bad tool or option, and one bad entry in EXPOSED_TO would
    // reject every tool at once. Each failure is caught here and said in the console, so it never reaches the room
    // as an unhandled rejection or a throw.
    const notRegistered = (err) => console.warn(`WebMCP tool not registered: ${tool.spec.name}`, err?.name ?? err);
    let registered;
    try {
      registered = ctx.registerTool(
        {
          name: tool.spec.name,
          title: tool.spec.title,
          description: tool.spec.description,
          inputSchema: tool.spec.inputSchema,
          annotations: {
            // `readOnlyHint` is TRUE for `read` AND `view`: a view tool changes a
            // date range on screen and reads nothing back into anybody's data. It
            // is false for everything that queues, even though a queued proposal
            // changes nothing either — because the hint is about what the tool is
            // FOR, and a model that treats "propose a funnel" as read-only will
            // call it to find things out.
            readOnlyHint: tool.spec.class === 'read' || tool.spec.class === 'view',
            untrustedContentHint: tool.spec.untrustedContent === true,
          },
          execute: (args) => tool.execute(args ?? {}),
        },
        // The 27 Oct draft: `title` is a tool field and `exposedTo` a registration option beside `signal`.
        { signal, exposedTo: EXPOSED_TO },
      );
    } catch (err) {
      notRegistered(err);
      continue;
    }
    if (typeof registered?.catch === 'function') registered.catch(notRegistered);
  }
  return 'registered';
}

/**
 * What this tab is currently exposing, straight from the browser.
 *
 * The product's own answer to "what would the Inspector show". The Developer
 * room renders it, so an owner can see the tool list without installing an
 * extension — and so a room whose tools failed to register looks different from
 * a room that has none.
 */
export async function toolsInThisTab(doc, fromOrigins) {
  const ctx = contextOf(doc);
  if (typeof ctx?.getTools !== 'function') return [];
  // getTools() answers a Promise; read as a list it was never an array, so the tab showed no tools.
  try {
    const listed = await ctx.getTools(fromOrigins === undefined ? undefined : { fromOrigins });
    return Array.isArray(listed) ? listed : [];
  } catch {
    return [];
  }
}

/** Fire `listener` whenever the tool list changes, until `signal` aborts. */
export function onToolChange(doc, listener, signal) {
  const ctx = contextOf(doc);
  ctx?.addEventListener?.('toolchange', listener, { signal });
}
