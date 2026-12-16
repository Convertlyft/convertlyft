/**
 * Connect S3 (CVL-125) — every word the channel cards say, in one place so the
 * card component stays mechanical and the copy is testable.
 *
 * Voice law (.claude/rules/voice.md): plain words, the limit in the same
 * breath as the claim. The Ads copy carries panel M7's disclosure — Google
 * offers no view-only permission for Ads, so the consent sentence says what
 * Google's screen will say AND what Convertlyft actually does. Ads access is
 * never labelled read-only anywhere.
 *
 * This file is client-safe: constants only, no server imports. The slugs are
 * Pipedream app name_slugs; a test pins them to the server catalog
 * (lib/connect-channels CONNECT_PROVIDERS).
 */

import { PROVIDER_TITLES } from '../../../lib/channel-titles';

export const CONNECT_PROVIDER_SLUGS = [
  'google_search_console',
  'google_ads',
  'google_analytics',
  'google_my_business',
  'gitlab',
] as const;

export type ConnectProviderSlug = (typeof CONNECT_PROVIDER_SLUGS)[number];

/** CVL-15 — providers reached through native custody rather than Pipedream.
 *  A separate list because the Connect button goes somewhere else, and because
 *  none of the Pipedream-only copy below (pilot mode, weekly expiry, "our
 *  connection partner") is true of them. */
export const NATIVE_PROVIDER_SLUGS = ['github'] as const;

export type NativeProviderSlug = (typeof NATIVE_PROVIDER_SLUGS)[number];

export function isNativeSlug(provider: string): provider is NativeProviderSlug {
  return (NATIVE_PROVIDER_SLUGS as readonly string[]).includes(provider);
}

/**
 * CVL-257 — the providers that have a `push` route, which is NOT the same set
 * as the native ones.
 *
 * CVL-17 landed `POST /api/connect/gitlab/push` and the card's install button
 * called `'/api/connect/github/push'` as a hardcoded literal, so an owner who
 * connected GitLab pressed a button that opened a pull request against GitHub
 * or nothing at all. Gating the button on `isNativeSlug` hid it: GitHub is the
 * only native provider, so the wrong literal was never pressed against the
 * wrong provider and the route stayed unreachable from the product.
 *
 * `github` is native custody, `gitlab` is Pipedream custody — the custody
 * question and the "can this open a pull request" question are different
 * questions and this list is the second one.
 */
export const DEPLOY_TARGET_SLUGS = ['github', 'gitlab'] as const;

export type DeployTargetSlug = (typeof DEPLOY_TARGET_SLUGS)[number];

export function isDeployTargetSlug(provider: string): provider is DeployTargetSlug {
  return (DEPLOY_TARGET_SLUGS as readonly string[]).includes(provider);
}

/** The full card-grid order, gated providers included — pinned by test to
 *  the server catalog (lib/connect-channels CHANNEL_CATALOG) so the
 *  pre-fetch render and the server's answer can never disagree on order. */
export const CATALOG_SLUGS = [...CONNECT_PROVIDER_SLUGS, ...NATIVE_PROVIDER_SLUGS, 'meta'] as const;

export interface ChannelCopy {
  title: string;
  /** Plain-words consent sentence(s) shown before Connect — what the grant
   *  actually allows. */
  consent: string[];
  /** What the connected card says is readable from here. */
  readable: string;
  /** The needs-re-auth explanation, ending in the Reconnect instruction. */
  reauth: string;
  /** The asset noun the connected card shows: "Connected — <assetKind>: <label>". */
  assetKind: string;
}

export const CHANNEL_COPY: Record<ConnectProviderSlug | NativeProviderSlug, ChannelCopy> = {
  google_search_console: {
    title: PROVIDER_TITLES.google_search_console,
    consent: ['Convertlyft will be able to read your Search Console queries and pages.'],
    readable: 'Your Search Console queries and pages are readable from here.',
    reauth:
      'Search Console stopped accepting our access — this can happen when a ' +
      'password changes or access is reviewed. Reconnect to restore it.',
    assetKind: 'Search Console site',
  },
  google_ads: {
    title: PROVIDER_TITLES.google_ads,
    consent: [
      "Google's consent screen will say Convertlyft can manage your Google Ads — " +
        'Google does not offer a view-only permission for Ads.',
      'Convertlyft only reads your results for reports; nothing in your account ' +
        'changes until you approve an action first.',
    ],
    readable:
      'Your Google Ads results are readable for reports. Changes always wait for your approval.',
    reauth:
      'Google Ads stopped accepting our access — this can happen when a ' +
      'password changes or access is reviewed. Reconnect to restore it.',
    assetKind: 'Ads account',
  },
  google_analytics: {
    title: PROVIDER_TITLES.google_analytics,
    consent: ['Convertlyft will be able to read your Google Analytics visits and conversions.'],
    readable: 'Your Google Analytics visits and conversions are readable from here.',
    reauth:
      'Google Analytics stopped accepting our access — this can happen when a ' +
      'password changes or access is reviewed. Reconnect to restore it.',
    assetKind: 'GA4 property',
  },
  google_my_business: {
    title: PROVIDER_TITLES.google_my_business,
    consent: ['Convertlyft will be able to read your Business Profile locations.'],
    readable: 'Your Business Profile locations are readable from here.',
    reauth:
      'Business Profile stopped accepting our access — this can happen when a ' +
      'password changes or access is reviewed. Reconnect to restore it.',
    assetKind: 'Business Profile location',
  },
  gitlab: {
    title: PROVIDER_TITLES.gitlab,
    consent: [
      // The ticket requires this said plainly: GitLab's permission IS broad and
      // there is no narrower one. `write_repository` is git-only and cannot
      // open a merge request, so `api` is the only scope that does the job.
      'GitLab has no narrow permission for this. The screen will say Convertlyft can use ' +
        'the GitLab API on your behalf, which is broader than what we do with it.',
      'What we do with it: read the files in the project you pick, and open one merge ' +
        'request adding the Convertlyft tag. It is opened as a draft and we never merge it ' +
        '— a person on your side does that.',
    ],
    readable:
      'Convertlyft reads the files in the project chosen here, and opens its merge requests ' +
      'against that project.',
    reauth:
      'GitLab stopped accepting our access — this can happen when a password changes or ' +
      'access is reviewed. Reconnect to restore it.',
    assetKind: 'GitLab project',
  },
  github: {
    title: PROVIDER_TITLES.github,
    consent: [
      'You choose the repositories on GitHub. Convertlyft can read and write files in those ' +
        'repositories, and can reach nothing outside them.',
      'It opens pull requests. It never merges anything — a person on your side does that.',
    ],
    // Says the reach, not a smaller reach that sounds better. `contents:write`
    // reads every file and branch of a repository in the installation, and the
    // installation covers every repository the owner picked — not only the one
    // chosen here. Round one said "and read nothing else", which was false in
    // both directions.
    readable:
      'Convertlyft can read the files in the repositories you picked, and opens its pull ' +
      'requests against the one chosen here.',
    reauth:
      'The GitHub App is no longer installed on this repository, so we cannot open pull ' +
      'requests. Reconnect to restore it.',
    assetKind: 'repository',
  },
};

/**
 * CVL-127: gated providers — present on the grid, honest about why the
 * button isn't. Never a Connect button that can't work.
 */
export const GATED_COPY: Record<string, { title: string; line: string }> = {
  // CVL-17 — the whole GitLab lane is built; what is missing is a registration
  // only the account owner can make. The line says the state, not a date.
  gitlab: {
    title: PROVIDER_TITLES.gitlab,
    line:
      'Not available yet — connecting GitLab needs one setup step on our side that is not ' +
      'done. Nothing to do here today; this card will say so the moment it works.',
  },
  meta: {
    title: PROVIDER_TITLES.meta,
    line:
      'Not available yet — connecting Meta is coming, and this card will say so ' +
      'the moment it works. Nothing to do here today.',
  },
};

/**
 * CVL-292 — a brokered provider on a deployment with no Pipedream credentials.
 *
 * The card used to offer a Connect button, 502, and say "Try again." Trying
 * again could never work: the three variables are absent, so every mint throws
 * for as long as the deployment stays that way. This says the state and says
 * that pressing changes nothing, in the shape `voice.md` asks for — the limit
 * in the same breath as the finding — and it is rendered only while the
 * payload reports the deployment that way, so it cannot go stale once the
 * variables are set.
 */
export const BROKER_UNCONFIGURED_LINE =
  'Not available yet — connecting this one needs a setup step on our side that is not done on ' +
  'this deployment. Nothing you can do here today will change that; this card will offer the ' +
  'button the moment it works.';

/**
 * CVL-292 — the two things a failed Connect press can mean, told apart.
 *
 * `502 mint_failed` is structural: no Pipedream credentials on this
 * deployment, so the mint throws on every press for as long as that is true.
 * Anything else may be transient. The old copy said "Try again" to both, which
 * sent owners to press a button that could never work — the exact shape
 * `voice.md` rules out.
 */
export const CONNECT_NOT_ENABLED_LINE =
  'We could not start the connection, and pressing again will not change it: this connection is ' +
  'not switched on for this deployment yet. Nothing here is broken on your side.';

export const CONNECT_RETRY_LINE = 'We could not start the connection. Try again.';

/** Dev-phase allowlist gating (contract state; see connect-channels). */
export const PILOT_PENDING_LINE =
  'Pilot access is being enabled for your account — nothing to do yet; ' +
  'the Connect button appears here when it is ready.';

/** Stated on dev-connected cards: the pilot constraint, in plain words. */
export const DEV_CONSTRAINTS_LINE =
  'Pilot mode: Google treats this as a test connection, so access expires ' +
  'roughly every week — this card will ask you to reconnect when it does.';

/** The asset-selection step (panel v2's words). */
export const SELECTION_PROMPT = 'Choose which one belongs to this site.';

/** What a read-only member sees while selection waits on the owner. */
export const SELECTION_WAITING_MEMBER = 'The workspace owner picks which one this site uses.';

/** Google refused the asset list — honest about the likely cause, and about
 *  the retry (reconciliation re-enumerates on every check while unselected). */
export const ASSETS_UNAVAILABLE_LINE =
  "We couldn't fetch the list from Google — Google may not have granted us " +
  'access to this data yet. We retry automatically.';

export const UNCONFIRMED_LINE = "We couldn't confirm the connection — try Connect again.";

export const REVOKE_INCOMPLETE_LINE =
  'This channel is disconnected here. Removing its access at our connection ' +
  'partner has not finished yet — we retry automatically on the next check.';

/**
 * CVL-257 — the words the install button says, per deploy target.
 *
 * They were GitHub's, hardcoded in the component beside a hardcoded
 * `/api/connect/github/push`. GitLab does not have pull requests, does not
 * have an App to reconnect, and is reached through our connection partner
 * rather than natively — so a shared string would have been wrong in four
 * places at once, on the screen where being wrong costs the most.
 *
 * `noun` is the thing the route opens. Nothing here claims "installed": what
 * is opened is a DRAFT that a person on the customer's side merges, and
 * nothing records until they do.
 */
export interface PushCopy {
  /** "pull request" / "merge request" — the vendor's own word. */
  noun: string;
  idle: string;
  busy: string;
  /** Keyed by the route's own outcome word. */
  said: Record<string, string>;
  /** Label on the link back to the opened request. */
  openLabel: string;
}

export const PUSH_COPY: Record<DeployTargetSlug, PushCopy> = {
  github: {
    noun: 'pull request',
    idle: 'Open the install pull request',
    busy: 'Opening…',
    said: {
      opened: 'Draft pull request opened. Merge it when you are ready — nothing records until you do.',
      already_open: 'The pull request for this is already open.',
      needs_selection: 'Pick a repository first.',
      needs_reauth: 'The GitHub App needs reconnecting before we can open a pull request.',
      disconnected: 'Connect GitHub first.',
      unavailable: 'GitHub did not answer. Nothing was changed — try again in a minute.',
    },
    openLabel: 'Open it on GitHub',
  },
  gitlab: {
    noun: 'merge request',
    idle: 'Open the install merge request',
    busy: 'Opening…',
    said: {
      opened: 'Draft merge request opened. Merge it when you are ready — nothing records until you do.',
      already_open: 'The merge request for this is already open.',
      needs_selection: 'Pick a project first.',
      // GitLab is Pipedream custody, so there is no App of ours to reinstall —
      // the access our connection partner holds is what stopped working.
      needs_reauth: 'GitLab access needs reconnecting before we can open a merge request.',
      disconnected: 'Connect GitLab first.',
      unavailable: 'GitLab did not answer. Nothing was changed — try again in a minute.',
    },
    openLabel: 'Open it on GitLab',
  },
};

/**
 * CVL-257 — disconnect, which had no control at all.
 *
 * `POST /api/connect/[provider]/revoke` has existed since CVL-123 and nothing
 * in the product called it: the card rendered `revoke_incomplete`, so it knew
 * how to REPORT a half-finished revoke it had no way to START. A connect
 * button with no disconnect is a consent surface with one direction.
 *
 * Two clicks, not one. Disconnecting is not destructive — reconnecting is a
 * button away — but it is a consent decision, and a consent decision taken by
 * a mis-click is not one.
 */
export const DISCONNECT_LABEL = 'Disconnect';
export const DISCONNECT_CONFIRM_LABEL = 'Yes, disconnect';
export const DISCONNECT_CANCEL_LABEL = 'Keep it connected';
export const DISCONNECT_PROMPT =
  'Disconnect this channel? We stop reading from it. You can connect it again at any time.';
export const DISCONNECT_FAILED_LINE =
  'We could not disconnect it just now. Nothing was changed — try again in a minute.';

export const READ_ONLY_NOTE =
  'You have a read-only seat on this workspace. Its owner can connect channels.';

/** True by construction: migration 0033 has no token columns. */
export const HOW_IT_WORKS_NOTE =
  'Connecting opens a new tab at our connection partner, where you sign in ' +
  'with Google directly. Convertlyft stores which account is connected — ' +
  'never your password or tokens.';

/**
 * CVL-15 — what a disconnected NATIVE card says, and the one sentence it must
 * never leave out.
 *
 * Disconnecting stops us opening pull requests. It does NOT take the tag out
 * of their site: that is a line in their own repository, merged by a person,
 * and we never had the power to remove it. Leaving that unsaid means an owner
 * believes they have stopped sending us data when they have not, which is the
 * one thing a disconnect screen must not do.
 */
export const NATIVE_DISCONNECTED_LINE =
  'Disconnected here — we will not open any more pull requests. ' +
  'The GitHub App is still installed on your account until you remove it there.';

/**
 * The warning that must survive a disconnect, worded so it is true whether or
 * not a pull request was ever opened or merged.
 *
 * Round one asserted flatly that "the Convertlyft tag stays in your site" on
 * every disconnected native card — including a workspace that never had a pull
 * request at all, which today is all of them. Telling someone about a tag we
 * never put there is inventing a fact about their site, on the one screen
 * where being wrong costs the most. Conditioned, it says the same load-bearing
 * thing — disconnecting here removes nothing from their repository — without
 * claiming anything we have no record of.
 */
export const NATIVE_DISCONNECTED_TAG_LINE =
  'If we opened a pull request and you merged it, the Convertlyft tag is a line in your own ' +
  'repository. Disconnecting here does not take it out — only you can.';

/** Where they finish the job. The card links it; the server sends the same
 *  address back from the revoke route, built from the one vendor config. */
export const NATIVE_REMOVAL_LABEL = 'Remove the app on GitHub';

/** GitHub's own installations page. A constant rather than a computed vendor
 *  URL because this file is client-safe and imports nothing from lib; the
 *  server sends the same address back from the revoke route, built from
 *  vendor-endpoints, and a test pins the two to each other. */
export const NATIVE_REMOVAL_URL = 'https://github.com/settings/installations';

/** The native card's "how it works", because none of the Pipedream one is
 *  true here: no connection partner, no Google sign-in, no stored account. */
export const NATIVE_HOW_IT_WORKS_NOTE =
  'Connecting opens GitHub, where you choose which repositories Convertlyft may touch. ' +
  'We never see your password and never store a key of yours: access is minted from our own ' +
  'app key, lasts about an hour, and covers only the repositories you picked. You can change ' +
  'or remove that choice in your GitHub settings at any time, without us.';
