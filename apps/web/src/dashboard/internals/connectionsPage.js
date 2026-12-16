// Connections, redesigned (app audit 2026-09-30, 06-follow-up/connections).
// The page's decisions and sentences — pure, no fetch, no JSX — so every one of
// them is pinned by apps/web/tests/connections-page.test.ts without a DOM. The
// components under components/connections/ stay mechanical.
//
// The state machine is still providerCardState (channels-logic.js); only how a
// state looks and reads changed. Owner-facing: .claude/rules/voice.md is law.

import { GRANT_PENDING_LINE, providerCardState } from './channels-logic';
import { GITHUB_CONNECTOR } from '../../../../../packages/db/src/features';
import { ROOMS } from '../../../../../packages/db/src/owner-words';
import { reportZone } from './reportZone';

/** One constant per provider, in the page's fixed order. The copy is final. */
export const PROVIDERS = {
  google_search_console: {
    name: 'Google Search Console',
    short: 'Search Console',
    mark: 'google',
    adds: 'Read only: the searches people typed to find this site, and the pages they landed on.',
    pick: 'Pick a site',
    change: 'Change site',
    empty: 'No site picked yet',
    thing: 'site',
    things: 'sites',
  },
  google_business_profile: {
    name: 'Google Business Profile',
    short: 'Business Profile',
    mark: 'google',
    adds: 'Read only: profile views, calls, direction requests and website clicks from your Google listing.',
    pick: 'Pick a location',
    change: 'Change location',
    empty: 'No location picked yet',
    thing: 'location',
    things: 'locations',
  },
  google_ads: {
    name: 'Google Ads',
    short: 'Google Ads',
    mark: 'google',
    adds: 'Read only: your ad campaigns and their results.',
    pick: 'Pick an ad account',
    change: 'Change ad account',
    empty: 'No ad account picked yet',
    thing: 'ad account',
    things: 'ad accounts',
  },
  github: {
    name: 'GitHub',
    short: 'GitHub',
    mark: 'github',
    adds:
      'Lets Convertlyft suggest code changes, such as adding its tracking code, as drafts in the one ' +
      'repository you pick. Nothing changes until a person on your side accepts it on GitHub.',
    // A linked row shows this shorter promise in full at every width — never clamped, never hidden on a phone.
    addsLinked: 'Suggests changes as drafts in the repository you pick. Nothing changes until someone on your side accepts it.',
    pick: 'Pick a repository',
    change: 'Change repository',
    empty: 'No repository picked yet',
    thing: 'repository',
    things: 'repositories',
  },
};

export const PROVIDER_ORDER = Object.keys(PROVIDERS);

/**
 * The providers the connect service has routes for (/connect/<provider>/link,
 * [removed when published: a note that named a real site or a private business detail]
 * but has none, so it is shown and never offered (brief open question 2).
 */
export const CONNECTABLE = ['google_search_console', 'google_business_profile', 'github'].filter(
  (p) => p !== 'github' || GITHUB_CONNECTOR,
);

/** The pages that read each provider — a fixed map from the code, not a figure
 *  (SeoSearchConsole.jsx, SeoOverviewSection.jsx, SearchConsoleSection.jsx, InstallWays.jsx). */
const PAGES = {
  seo: { label: 'SEO', page: 'seo' },
  analytics: { label: ROOMS.analytics.menu, page: 'analytics' },
  install: { label: 'Install', page: 'install' },
};
const USED_BY = {
  google_search_console: ['seo', 'analytics'],
  google_business_profile: ['analytics'],
  google_ads: [],
  github: ['install'],
};
/** @type {(provider: string) => Array<{ label: string, page: string }>} */
export const usedBy = (provider) => (USED_BY[provider] ?? []).map((k) => PAGES[k]);

export const COPY = {
  lede:
    GITHUB_CONNECTOR
      ? 'The outside accounts linked to this site. Each one reaches only what you pick here: the Google ' +
        'ones are read only, and GitHub can only suggest draft changes.'
      : 'The outside accounts linked to this site. Each one can only read what you pick here.',
  loading: 'Checking your linked accounts…',
  downTitle: 'We cannot reach the service that links accounts right now.',
  downBody:
    'What is linked has not changed. The list below is our last saved copy. Connecting, picking and ' +
    'disconnecting wait until it answers, and we keep checking by ourselves.',
  paused: 'Paused until we can reach the linking service.',
  readFailed: 'We could not load every linked account just now, so one may be missing here.',
  waiting: 'Waiting for you to finish in the other tab…',
  nativeCaption: 'Linked through the Convertlyft app on your GitHub. You can remove the app there at any time.',
  grantPending: GRANT_PENDING_LINE,
};

const STATE = { needs_reauth: 'reauth', needs_asset: 'unfinished', ready: 'ready' };
const RANK = { reauth: 0, unfinished: 1, ready: 2 };
const count = (n) => Number(n).toLocaleString('en-US');
const andJoin = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

/**
 * ROWS. The live reads paint: GET /connect/github/status for GitHub (`undefined`
 * = not answered, `null` = answered "no row" — collapse the two and a fresh
 * disconnect comes back from the cache), then GET /connect/channels, which is
 * authoritative for the two Google providers whenever it answered. /connections
 * (a 30-second cache) fills only what those did not cover: Google Ads always,
 * and everything while the connect service is down.
 */
export function linkedRows({ channels, github, cached }) {
  const out = [];
  // The GitHub connector is switched off (features.ts): a stored row stays stored and is not shown.
  const seen = new Set(GITHUB_CONNECTOR ? [] : ['github']);
  const take = (row, from) => {
    if (!row?.provider || seen.has(row.provider)) return;
    seen.add(row.provider);
    const state = STATE[providerCardState(row, row.provider)];
    if (state && PROVIDERS[row.provider]) out.push({ provider: row.provider, row, state, from });
  };
  if (github !== undefined) {
    if (github) take(github, 'live');
    seen.add('github');
  }
  if (Array.isArray(channels)) {
    channels.forEach((r) => take(r, 'live'));
    seen.add('google_search_console');
    seen.add('google_business_profile');
  }
  (Array.isArray(cached) ? cached : []).forEach((r) => take(r, 'cached'));
  return out.sort(
    (a, b) => RANK[a.state] - RANK[b.state] || PROVIDER_ORDER.indexOf(a.provider) - PROVIDER_ORDER.indexOf(b.provider),
  );
}

/** Add a connection: every provider with a connect lane that is not linked, in the fixed order. */
export function addProviders(rows) {
  const linked = new Set(rows.map((r) => r.provider));
  return CONNECTABLE.filter((p) => !linked.has(p));
}

/** The page's one custody sentence, naming only the sign-ins actually offered below it. */
export function custodySentence(add) {
  const google = add.some((p) => p.startsWith('google_'));
  const gh = add.includes('github');
  const who = google && gh ? 'Google or GitHub' : gh ? 'GitHub' : 'Google';
  return (
    'Connect opens a new tab at Pipedream, the service that holds these links for us. ' +
    `You sign in to ${who} there. Convertlyft keeps only which account is linked, never your password.`
  );
}

/** Which Connect is the page's one contained button: the ?connect= target, else the first when nothing is linked. */
export function primaryConnect(add, linkedCount, arrive) {
  if (arrive) return add.includes(arrive) ? arrive : null;
  return linkedCount === 0 ? (add[0] ?? null) : null;
}

/** The verdict under the title, counted from the rows: [{ text, tone }], tone null | 'broken' | 'warn'. */
export function verdict(rows, site) {
  const L = rows.length;
  if (!L) return [{ text: `Nothing is linked to ${site} yet.`, tone: null }];
  const B = rows.filter((r) => r.state === 'reauth').length;
  const A = rows.filter((r) => r.state === 'unfinished').length;
  const parts = [{ text: `${count(L)} account${L === 1 ? '' : 's'} ${L === 1 ? 'is' : 'are'} linked to ${site}.`, tone: null }];
  if (B) parts.push({ text: ` ${count(B)} need${B === 1 ? 's' : ''} reconnecting.`, tone: 'broken' });
  if (A) {
    parts.push({
      text:
        L === 1
          ? ' It is not finished: pick what it should use.'
          : ` ${count(A)} ${A === 1 ? 'is' : 'are'} not finished: pick what ${A === 1 ? 'it' : 'they'} should use.`,
      tone: 'warn',
    });
  }
  if (!B && !A) parts.push({ text: L === 1 ? ' It is ready.' : ' All of them are ready.', tone: null });
  return parts;
}

/** What a ready row reads. Search Console's whole-domain id reads as the domain; the raw id stays on hover. */
export function readsLabel(row) {
  const raw = String(row?.asset_label || row?.asset_ref || '');
  const m = /^sc-domain:(.+)$/.exec(raw);
  return { text: m ? `${m[1]} (whole domain)` : raw, title: raw };
}

// In the site's report zone (K3), like every date on the dashboard.
const DAY = (o) => new Intl.DateTimeFormat('en-US', { timeZone: reportZone(), month: 'short', day: 'numeric', ...o });
const YEAR = () => new Intl.DateTimeFormat('en-US', { timeZone: reportZone(), year: 'numeric' });

/** Since: the day the account was linked (connected_at), with the year only when it is not this year. */
export function sinceLabel(iso, now = new Date()) {
  if (!iso) return null;
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return null;
  return YEAR().format(at) === YEAR().format(now) ? DAY().format(at) : DAY({ year: 'numeric' }).format(at);
}

/** The red line a broken row says instead of what it adds: which pages lose numbers. */
export function reauthLine(provider) {
  if (provider === 'github') return 'GitHub stopped accepting our access, so Install cannot open the draft change for now.';
  const P = PROVIDERS[provider];
  const pages = usedBy(provider).map((p) => p.label);
  if (!pages.length) return 'Google stopped accepting our access, so Convertlyft cannot read it for now.';
  return `Google stopped accepting our access, so ${andJoin(pages)} ${pages.length === 1 ? 'shows' : 'show'} no ${P.short} numbers for now.`;
}

/** The row's next step: { kind: 'pick' | 'reconnect' | 'note', label } or null when it is ready. */
export function nextStep(entry) {
  const P = PROVIDERS[entry.provider];
  if (entry.state === 'reauth') return CONNECTABLE.includes(entry.provider) ? { kind: 'reconnect', label: 'Reconnect' } : null;
  if (entry.state !== 'unfinished') return null;
  if (CONNECTABLE.includes(entry.provider)) return { kind: 'pick', label: P.pick };
  // Google Ads: linked, nothing picked, and no route to pick one — and no page reads it. Said, not offered.
  return usedBy(entry.provider).length ? null : { kind: 'note', label: `${P.short} can wait: no page reads it yet.` };
}

/** The ⋯ menu: Reconnect when broken (a broken link cannot list), else pick or change; then Disconnect set apart, in red. */
export function menuItems(entry) {
  const P = PROVIDERS[entry.provider];
  if (!CONNECTABLE.includes(entry.provider)) {
    return [{ key: 'disconnect', label: 'Disconnect', danger: true, divider: false, disabled: true, hint: 'Not available here yet' }];
  }
  const items = [];
  if (entry.state === 'reauth') items.push({ key: 'reconnect', label: 'Reconnect' });
  else items.push({ key: 'pick', label: entry.row?.asset_ref ? P.change : P.pick });
  items.push({ key: 'disconnect', label: 'Disconnect', danger: true, divider: true });
  return items;
}

export const disconnectTitle = (provider, site) => `Disconnect ${PROVIDERS[provider].name} from ${site}?`;

/** The dialog's four lines: what stops, which pages lose numbers, what happens at Pipedream, how to undo it. */
export function disconnectLines(entry, site) {
  const P = PROVIDERS[entry.provider];
  const gh = entry.provider === 'github';
  const native = gh && entry.row?.custody === 'native';
  const pages = usedBy(entry.provider).map((p) => p.label);
  return [
    gh
      ? `Convertlyft stops suggesting changes on GitHub for ${site}, for everyone on this site.`
      : `Convertlyft stops reading ${P.short} for ${site}, for everyone on this site.`,
    gh
      ? 'Install can no longer open the draft change with the tracking code.'
      : pages.length
        ? `${andJoin(pages)} ${pages.length === 1 ? 'stops' : 'stop'} showing ${P.short} numbers for this site.`
        : 'No page reads it yet, so nothing on the dashboard changes.',
    native
      ? 'The Convertlyft app stays installed on your GitHub until you remove it there. We give you the link next.'
      : `The link Pipedream holds for us is deleted. ${gh ? 'Your repositories on GitHub are not touched.' : `Your ${P.short} data at Google is not touched.`}`,
    'You can connect it again here at any time.',
  ];
}

/** The one line after a disconnect went through. `link` only for GitHub's own address. */
export function disconnectedLine(provider, body, site) {
  const removal = typeof body?.removal_url === 'string' && /^https:\/\/github\.com\//.test(body.removal_url) ? body.removal_url : null;
  if (removal) {
    return { text: 'Disconnected. The Convertlyft app is still installed on your GitHub.', link: { href: removal, label: 'Remove it on GitHub' } };
  }
  if (body?.revoke_incomplete) {
    return {
      text: 'Disconnected here. Pipedream has not confirmed the deletion yet. We keep retrying, and nothing reads your data meanwhile.',
      link: null,
    };
  }
  return { text: `${PROVIDERS[provider].short} is disconnected from ${site}.`, link: null };
}

/** A refused or failed write, in the row that was pressed: { tone, text }. Every one says nothing changed. */
export function refusalLine(failure, site) {
  if (failure === 'not_permitted') {
    return {
      tone: null,
      text: `Your seat on ${site} does not include Data connections. Ask the site’s owner to tick it in Settings → Team. Nothing was changed.`,
    };
  }
  const text = {
    broker_unconfigured: 'Connecting needs a setup step on our side that is not done yet. Pressing again will not help. Nothing was changed.',
    mint_failed: 'Pipedream did not open a sign-in just now. Nothing was linked. Try again in a minute.',
    not_configured: 'The Convertlyft app for GitHub is not set up on this server yet, so linking cannot start. Nothing was changed.',
    grant_pending: `${COPY.grantPending} Nothing was changed.`,
  }[failure];
  return { tone: 'warn', text: text ?? 'That did not go through. Nothing was changed. Try again in a minute.' };
}

const GITHUB_REASONS = {
  expired: 'the sign-in page was open too long',
  bad_state: 'the link could not be checked',
  bad_installation: 'GitHub sent an install we could not read',
  not_yours: 'that install belongs to a different GitHub account',
  unverified: 'GitHub could not confirm who you are',
  signed_out: 'you were signed out when GitHub sent you back. Sign in and start again',
  wrong_account: 'the install was started by a different Convertlyft account',
  forbidden: 'your seat does not include Data connections',
  already_bound: 'that install is already linked to a site you are not a member of',
};
// Only these come back with the site named (the signed state and the session were verified first).
const ROW_REASONS = ['not_yours', 'unverified', 'already_bound'];

/** GitHub's return (?github=…): in the GitHub row, or on top when the site cannot be known. */
export function githubReturn(params, state = 'unfinished') {
  if (params?.github === 'connected') {
    return {
      where: 'row',
      tone: 'win',
      text: state === 'ready' ? 'GitHub is linked.' : 'GitHub is linked. Pick the repository Convertlyft should suggest changes to.',
    };
  }
  if (params?.github !== 'error') return null;
  const reason = GITHUB_REASONS[params.reason] ?? 'GitHub sent back an answer we could not read';
  return {
    where: ROW_REASONS.includes(params.reason) ? 'row' : 'top',
    tone: 'warn',
    text: `GitHub did not finish linking: ${reason}. Nothing was linked.`,
  };
}

/** The provider a link into the page is about: ?connect=<provider>, or GitHub on its return. */
export function connectArrival(params) {
  if (params?.connect && Object.hasOwn(PROVIDERS, params.connect)) return params.connect;
  return params?.github ? 'github' : null;
}

// Polling: once on arrival and on focus; every 5 s only while waiting on a Connect, for at most 3 minutes.
export const WAIT_STEP_MS = 5_000;
export const WAIT_MAX_MS = 180_000;

export function shouldPoll({ waitingSince, now, hidden, inFlight }) {
  return waitingSince != null && !hidden && !inFlight && now - waitingSince <= WAIT_MAX_MS;
}

/** The wait ends when the account appears linked — or, for a Reconnect, when it stops being broken. */
export function waitSettled(waiting, rows) {
  const entry = rows.find((r) => r.provider === waiting.provider);
  return waiting.from === 'reauth' ? !entry || entry.state !== 'reauth' : Boolean(entry);
}

export const timedOutLine = (provider) =>
  `We did not hear back from ${provider === 'github' ? 'GitHub' : 'Google'}. If you finished, press Check again.`;

/** The quiet re-check while the service is down: 30 s, doubling, never longer than 5 minutes. */
export const recheckDelay = (attempt) => Math.min(30_000 * 2 ** attempt, 300_000);

/** Down only when BOTH connect reads failed to reach it (no answer, or the proxy's own 5xx). */
export const serviceDown = (results) => results.every((r) => r.status === 0 || r.status >= 500);

export function pickerCaption(n, provider) {
  const P = PROVIDERS[provider];
  return `${count(n)} ${n === 1 ? P.thing : P.things} listed for the linked account.`;
}

export function pickerEmpty(provider) {
  if (provider === 'github') {
    return 'GitHub listed no repository this account can change. Check which GitHub account you linked, then list again.';
  }
  return `This account cannot see any ${PROVIDERS[provider].thing}. Check which account you linked, then try again.`;
}
