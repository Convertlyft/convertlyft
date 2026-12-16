/**
 * SLACK — built as far as it can honestly be built, and stopped there.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHY THIS FILE IS NOT FINISHED, AND WHAT WOULD FINISH IT
 * ─────────────────────────────────────────────────────────────────────────────
 * `docs/blocking.md` §4, checked by name against the owner's credential file on
 * 2026-08-27: `SLACK_BOT_TOKEN` and `SLACK_CLIENT_ID` are **absent**. Slack
 * OAuth additionally needs a Slack app REGISTERED against a public redirect
 * URI, which is a thing only the owner can create. `docs/BUILD-PROMPT.md`
 * Phase 8b: "Build Slack up to the point of needing them, then record the
 * blocker in `docs/BUILD-PROGRESS.md` and continue."
 *
 * There is a THIRD blocker this file discovered, and it is not a credential —
 * it is a custody decision, recorded in `docs/BUILD-PROGRESS.md` beside the
 * other two. `supabase/migrations/0033_connections.sql` says, in capitals: "NO
 * TOKEN COLUMNS, deliberately and permanently. OAuth credentials live at
 * Pipedream; this table holds account IDS only." A Slack OAuth v2 install
 * issues a DURABLE BOT TOKEN, and unlike the GitHub App path there is nothing
 * to mint one from on demand. So Slack has no home in either custody this
 * service serves today, and inventing a third — a token column — would reverse
 * a permanent decision to unblock a phase. `exchangeSlackCode` therefore RETURNS
 * the token to its caller and stores nothing; where that token comes to rest is
 * the owner's call.
 *
 * WHAT IS DELIBERATELY ABSENT: a stubbed consent screen, a fake redirect, or a
 * placeholder client id. Every one of those passes a demo and fails a customer,
 * and each would make the missing credential harder to notice rather than
 * easier. `slackConfigured` is the only thing standing where a credential would
 * be, and it answers in the owner's words.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * WHAT IS FINISHED, AND IS FULLY TESTED
 * ─────────────────────────────────────────────────────────────────────────────
 * The authorize URL, the code exchange, the channel picker, the send, and every
 * sentence a failure produces. All five take an injected `fetch`, so they are
 * proven against Slack's documented response shapes without a credential and
 * without the network. When the owner creates the app, the remaining work is
 * wiring, not design.
 *
 * NOTHING HERE LOGS A TOKEN, and nothing returns one to a route. The exchange's
 * result is handed to the caller and the caller decides; no code path in this
 * file writes one anywhere.
 */

/** Read channel names (public and private), and post. Nothing else — see the
 *  test that pins this list. A scope we never use is access we cannot justify
 *  on the consent screen. */
export const SLACK_SCOPES = ['channels:read', 'groups:read', 'chat:write'] as const;

/** What the owner has to create before any of this can run. */
export const SLACK_REQUIRED_ENV = ['SLACK_CLIENT_ID', 'SLACK_CLIENT_SECRET'] as const;

export type EnvMapLike = Readonly<Record<string, string | undefined>>;

export interface SlackConfigured {
  readonly configured: boolean;
  /** The variables that are absent, by NAME only — never a value. */
  readonly missing: readonly string[];
  /** What the room says. In the owner's words: this names the thing they have
   *  to make, not the variable we would read it from. */
  readonly because: string;
}

/** Present AND non-blank. A variable set to the empty string is not set — the
 *  same reading `config.ts` takes, and the reason a blank is tested. */
function has(env: EnvMapLike, key: string): boolean {
  return typeof env[key] === 'string' && env[key]!.trim() !== '';
}

export function slackConfigured(env: EnvMapLike): SlackConfigured {
  const missing = SLACK_REQUIRED_ENV.filter((key) => !has(env, key));
  return {
    configured: missing.length === 0,
    missing,
    because:
      missing.length === 0
        ? 'Slack is ready to connect.'
        : 'Slack is not connectable yet. It needs a Slack app of ours, registered against a public address that Slack can send people back to — and only the owner of the Convertlyft account can create one. Nothing here is broken; the door has not been built.',
  };
}

/**
 * The consent screen's URL, or `null` when there is no credential.
 *
 * NULL RATHER THAN A URL WITH AN EMPTY `client_id`. A malformed authorize URL
 * sends a person to Slack to be told something unhelpful, which reads as our
 * product being broken. Refusing to build one keeps the failure where the
 * failure is.
 */
export function slackAuthorizeUrl(args: {
  env: EnvMapLike;
  redirectUri: string;
  /** Signed and short-lived, exactly as the GitHub install state is. */
  state: string;
}): string | null {
  if (!slackConfigured(args.env).configured) return null;
  const url = new URL('https://slack.com/oauth/v2/authorize');
  url.searchParams.set('client_id', args.env.SLACK_CLIENT_ID!.trim());
  url.searchParams.set('scope', SLACK_SCOPES.join(','));
  url.searchParams.set('redirect_uri', args.redirectUri);
  url.searchParams.set('state', args.state);
  return url.toString();
}

/* ------------------------------------------------------------------------- *
 * Slack's own words, turned into ours
 * ------------------------------------------------------------------------- */

/**
 * Every error Slack documents for the three calls this file makes, with what it
 * MEANS for the person reading it.
 *
 * §10b: the delivery log is a "non-negotiable trust surface. Failure reads
 * 'Slack said: channel not found', never a status code."
 *
 * So each sentence does two things and in this order: it QUOTES Slack, because
 * the owner may need to search for that phrase or repeat it to somebody who
 * administers their workspace; and it says what to do about it, because the
 * quote alone is a status code with underscores in it.
 */
const SLACK_MEANING: Readonly<Record<string, string>> = {
  channel_not_found:
    'That channel may have been renamed or deleted, or Convertlyft may never have been added to it. Pick the channel again.',
  not_in_channel:
    'Convertlyft is not a member of that channel. Invite it there and the next message will land.',
  is_archived: 'That channel has been archived, so nothing can be posted to it. Pick another one.',
  invalid_auth:
    'The connection to your Slack has stopped working. Connect Slack again and pick the channel.',
  token_revoked:
    'Somebody removed Convertlyft from your Slack workspace. Connect it again if you still want messages there.',
  account_inactive:
    'That Slack workspace has been deactivated, so nothing can be delivered to it.',
  msg_too_long:
    'The message was longer than Slack accepts. This is ours to fix, not yours — it has been recorded.',
  rate_limited:
    'Slack is asking us to slow down. Nothing is wrong; the message will be attempted again.',
  restricted_action:
    'Your Slack workspace has a rule that stops apps posting there. A Slack administrator can change it.',
  no_permission:
    'The connection does not have permission to post there. Connect Slack again and approve the request to post messages.',
  invalid_code:
    'That sign-in link had already been used or had expired. Start connecting Slack again.',
  bad_redirect_uri:
    'Slack did not recognise the address it was asked to send you back to. This is ours to fix, not yours.',
};

/**
 * `channel_not_found` -> "Slack said: channel not found. …"
 *
 * AN ERROR WE HAVE NEVER SEEN STILL READS AS ENGLISH. Slack adds error strings,
 * and the failure mode to avoid is a log line that reads `some_future_error` in
 * a product whose whole claim is that it explains itself. The underscores come
 * out, Slack is still quoted, and the sentence says honestly that we do not
 * know this one — which is a great deal better than pretending we do.
 */
export function slackFailureSentence(code: string): string {
  const quoted = `Slack said: ${code.replace(/_/g, ' ')}.`;
  const meaning =
    SLACK_MEANING[code] ??
    'That is not a refusal we have seen before, so we cannot tell you what it means. It has been recorded exactly as Slack sent it.';
  return `${quoted} ${meaning}`;
}

/** Slack answers 200 with `{ok:false,error}` for everything, so a transport
 *  failure is the only case that has no `error` string to quote. */
function transportSentence(what: string): string {
  return `We could not reach Slack at all (${what}). Nothing was delivered. This is usually Slack or the network rather than anything you have done.`;
}

async function slackCall(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; because: string }> {
  let res: Response;
  try {
    res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000), ...init }); // CVL-462: a default bound; a caller's own signal wins
  } catch {
    return { ok: false, because: transportSentence('we could not open a connection') };
  }
  let body: unknown;
  try {
    body = JSON.parse(await res.text());
  } catch {
    return { ok: false, because: transportSentence('it answered with something we could not read') };
  }
  if (body === null || typeof body !== 'object') {
    return { ok: false, because: transportSentence('it answered with something we could not read') };
  }
  const record = body as Record<string, unknown>;
  if (record.ok !== true) {
    const code = typeof record.error === 'string' ? record.error : 'unknown';
    return { ok: false, because: slackFailureSentence(code) };
  }
  return { ok: true, body: record };
}

/* ------------------------------------------------------------------------- *
 * the three calls
 * ------------------------------------------------------------------------- */

export type SlackExchange =
  | { ok: true; teamId: string; teamName: string | null; botToken: string }
  | { ok: false; because: string };

/**
 * Trade the consent code for the install.
 *
 * RETURNS THE TOKEN AND STORES NOTHING — see the module header. Where the bot
 * token comes to rest is the open custody decision, and this function refusing
 * to decide it is what keeps that decision visible.
 */
export async function exchangeSlackCode(
  args: { code: string; env: EnvMapLike; redirectUri: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SlackExchange> {
  const state = slackConfigured(args.env);
  if (!state.configured) return { ok: false, because: state.because };

  const result = await slackCall(
    'https://slack.com/api/oauth.v2.access',
    {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: args.code,
        client_id: args.env.SLACK_CLIENT_ID!.trim(),
        client_secret: args.env.SLACK_CLIENT_SECRET!.trim(),
        redirect_uri: args.redirectUri,
      }).toString(),
    },
    fetchImpl,
  );
  if (!result.ok) return result;

  const token = result.body.access_token;
  const team = result.body.team;
  if (typeof token !== 'string' || token === '') {
    return {
      ok: false,
      because: 'Slack agreed to connect but sent nothing we could use. Try connecting again.',
    };
  }
  const teamRecord = team !== null && typeof team === 'object' ? (team as Record<string, unknown>) : {};
  return {
    ok: true,
    teamId: typeof teamRecord.id === 'string' ? teamRecord.id : '',
    teamName: typeof teamRecord.name === 'string' ? teamRecord.name : null,
    botToken: token,
  };
}

export interface SlackChannel {
  readonly id: string;
  readonly name: string;
}

export type SlackChannels =
  | { ok: true; channels: readonly SlackChannel[] }
  | { ok: false; because: string };

/**
 * The picker.
 *
 * ARCHIVED CHANNELS ARE LEFT OUT. Slack returns them; offering one is offering
 * a choice that is guaranteed to fail on the first send, which is worse than
 * not offering it. AN EMPTY LIST IS A REAL ANSWER — an install that can see no
 * channel is a fact for the room to state, not a failure to retry.
 */
export async function listSlackChannels(
  args: { botToken: string },
  fetchImpl: typeof fetch = fetch,
): Promise<SlackChannels> {
  const url = new URL('https://slack.com/api/conversations.list');
  url.searchParams.set('types', 'public_channel,private_channel');
  url.searchParams.set('exclude_archived', 'true');
  url.searchParams.set('limit', '200');

  const result = await slackCall(
    url.toString(),
    { headers: { authorization: `Bearer ${args.botToken}` } },
    fetchImpl,
  );
  if (!result.ok) return result;

  const raw = Array.isArray(result.body.channels) ? result.body.channels : [];
  const channels: SlackChannel[] = [];
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue;
    const row = entry as Record<string, unknown>;
    // `exclude_archived` is asked for above; this is the belt to that braces,
    // because a picker that offers an archived channel sets up a failure.
    if (row.is_archived === true) continue;
    if (typeof row.id === 'string' && typeof row.name === 'string') {
      channels.push({ id: row.id, name: row.name });
    }
  }
  return { ok: true, channels };
}

export type SlackSend = { ok: true } | { ok: false; because: string; detail: string | null };

/** Our own message body — `packages/db/src/destination-message.ts`. Nothing
 *  here composes text; §10b keeps the body ours and un-editable in v1. */
export interface SlackOutgoing {
  readonly text: string;
  readonly lines: readonly string[];
  readonly link: string | null;
  readonly colour: string;
}

/**
 * Slack's three control characters, escaped as its docs require ("Escaping text"). The body is ours, but
 * what it quotes is not: an error's title is whatever a visitor's browser threw, and unescaped
 * `<!channel>` pings a whole channel while `<https://x|click>` hides a link behind any words.
 */
export function slackEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export async function postSlackMessage(
  args: { botToken: string; channel: string; message: SlackOutgoing },
  fetchImpl: typeof fetch = fetch,
): Promise<SlackSend> {
  const { message } = args;
  const text = slackEscape(message.text);
  const blocks: unknown[] = [
    { type: 'section', text: { type: 'mrkdwn', text: `*${text}*` } },
    ...message.lines.map((line) => ({ type: 'section', text: { type: 'mrkdwn', text: slackEscape(line) } })),
  ];
  if (message.link !== null) {
    blocks.push({
      type: 'context',
      elements: [{ type: 'mrkdwn', text: `<${message.link}|Open it in Convertlyft>` }],
    });
  }

  const result = await slackCall(
    'https://slack.com/api/chat.postMessage',
    {
      method: 'POST',
      headers: {
        authorization: `Bearer ${args.botToken}`,
        'content-type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        channel: args.channel,
        // `text` is the notification preview and the fallback for a client that
        // cannot render blocks. Sending blocks without it is how a Slack
        // message arrives on a phone as "This content can't be displayed".
        // Slack parses it as mrkdwn too, so it is escaped like the blocks.
        text,
        blocks,
      }),
    },
    fetchImpl,
  );
  return result.ok ? { ok: true } : { ok: false, because: result.because, detail: null };
}
