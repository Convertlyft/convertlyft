import { describe, expect, it } from 'vitest';
import {
  SLACK_REQUIRED_ENV,
  SLACK_SCOPES,
  exchangeSlackCode,
  listSlackChannels,
  postSlackMessage,
  slackAuthorizeUrl,
  slackConfigured,
  slackFailureSentence,
} from '../lib/destination-slack.ts';
import { SAMPLE_FINDING_PAYLOAD } from '../../../packages/db/src/destination-payload.ts';
import { messageFor } from '../../../packages/db/src/destination-message.ts';

/**
 * PHASE 8b, SEAM 2 — Slack, built as far as it can honestly be built.
 *
 * THERE IS NO SLACK CREDENTIAL OF ANY KIND (`docs/blocking.md` §4:
 * `SLACK_BOT_TOKEN` / `SLACK_CLIENT_ID` **absent**), and Slack OAuth
 * additionally needs an app registered against a public redirect URI, which
 * only the owner can create. So this file tests everything that does NOT need
 * one — the URL, the exchange, the picker, the send, and every sentence a
 * failure produces — against an injected `fetch`, and tests the ONE behaviour
 * the missing credential actually decides: that the service says so plainly
 * instead of pretending.
 *
 * WHAT IS DELIBERATELY NOT HERE: a stubbed OAuth flow that looks real. A
 * redirect to a fake consent screen would pass a demo and fail a customer, and
 * `docs/BUILD-PROMPT.md` Phase 8b forbids it by name.
 */

/** A fetch that answers one canned response and records what it was asked. */
function fakeFetch(body: unknown, init: { status?: number } = {}) {
  const calls: { url: string; init: RequestInit | undefined }[] = [];
  const impl = (async (url: string | URL | Request, requestInit?: RequestInit) => {
    calls.push({ url: String(url), init: requestInit });
    return new Response(JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('the credential wall — Slack says it is not connectable, and never pretends', () => {
  it('reports NOT configured when neither key is present, naming what is missing', () => {
    const state = slackConfigured({});
    expect(state.configured).toBe(false);
    expect(state.missing).toEqual([...SLACK_REQUIRED_ENV]);
  });

  it('reports NOT configured when only one of the two is present', () => {
    const state = slackConfigured({ SLACK_CLIENT_ID: '123.456' });
    expect(state.configured).toBe(false);
    expect(state.missing).toEqual(['SLACK_CLIENT_SECRET']);
  });

  it('treats a blank value as absent — an empty key is not a key', () => {
    expect(slackConfigured({ SLACK_CLIENT_ID: '  ', SLACK_CLIENT_SECRET: '' }).configured).toBe(false);
  });

  it('says what the OWNER has to do, in their words, not in ours', () => {
    const state = slackConfigured({});
    expect(state.because).toContain('Slack app');
    expect(state.because).not.toMatch(/env|environment variable|SLACK_CLIENT/);
  });

  it('refuses to build an authorize URL without the credential, rather than building a broken one', () => {
    expect(slackAuthorizeUrl({ env: {}, redirectUri: 'https://convertlyft.example/x', state: 's' })).toBeNull();
  });

  it('THE CONTROL — with both keys present it is configured and builds the real URL', () => {
    const env = { SLACK_CLIENT_ID: '123.456', SLACK_CLIENT_SECRET: 'shh' };
    expect(slackConfigured(env).configured).toBe(true);
    const url = slackAuthorizeUrl({
      env,
      redirectUri: 'https://convertlyft.example/connect/destinations/slack/callback',
      state: 'signed-state',
    });
    expect(url).not.toBeNull();
    const parsed = new URL(url!);
    expect(parsed.origin + parsed.pathname).toBe('https://slack.com/oauth/v2/authorize');
    expect(parsed.searchParams.get('client_id')).toBe('123.456');
    expect(parsed.searchParams.get('state')).toBe('signed-state');
    expect(parsed.searchParams.get('scope')).toBe(SLACK_SCOPES.join(','));
  });

  it('asks for the three scopes it needs and nothing else', () => {
    // A destination reads channel names and posts. It does not read messages,
    // and asking for a scope we never use is asking a customer for access we
    // cannot justify on the consent screen.
    expect([...SLACK_SCOPES].sort()).toEqual(['channels:read', 'chat:write', 'groups:read']);
  });
});

describe('the code exchange', () => {
  it('binds the team and the channel-less install, and never returns a token to a caller that logs', async () => {
    const { impl, calls } = fakeFetch({
      ok: true,
      access_token: 'xoxb-secret',
      team: { id: 'T01', name: 'Emberline' },
    });
    const result = await exchangeSlackCode(
      {
        code: 'abc',
        env: { SLACK_CLIENT_ID: '123.456', SLACK_CLIENT_SECRET: 'shh' },
        redirectUri: 'https://convertlyft.example/cb',
      },
      impl,
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.teamId).toBe('T01');
      expect(result.teamName).toBe('Emberline');
      expect(result.botToken).toBe('xoxb-secret');
    }
    expect(calls[0]?.url).toBe('https://slack.com/api/oauth.v2.access');
  });

  it('turns Slack’s own refusal into a sentence, not a code', async () => {
    const { impl } = fakeFetch({ ok: false, error: 'invalid_code' });
    const result = await exchangeSlackCode(
      { code: 'abc', env: { SLACK_CLIENT_ID: 'a', SLACK_CLIENT_SECRET: 'b' }, redirectUri: 'https://x/cb' },
      impl,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.because).toContain('Slack said');
      expect(result.because).not.toMatch(/\b[45]\d\d\b/);
    }
  });

  it('refuses without a credential without reaching the network at all', async () => {
    let reached = false;
    const impl = (async () => {
      reached = true;
      return new Response('{}');
    }) as unknown as typeof fetch;
    const result = await exchangeSlackCode({ code: 'abc', env: {}, redirectUri: 'https://x/cb' }, impl);
    expect(result.ok).toBe(false);
    expect(reached, 'we called Slack with no credential').toBe(false);
  });
});

describe('the channel picker', () => {
  it('lists the channels the install can post into', async () => {
    const { impl, calls } = fakeFetch({
      ok: true,
      channels: [
        { id: 'C1', name: 'alerts', is_archived: false },
        { id: 'C2', name: 'general', is_archived: false },
      ],
    });
    const result = await listSlackChannels({ botToken: 'xoxb' }, impl);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.channels).toEqual([
        { id: 'C1', name: 'alerts' },
        { id: 'C2', name: 'general' },
      ]);
    }
    expect(calls[0]?.url).toContain('conversations.list');
  });

  it('leaves archived channels out — a picker that offers one is a picker that sets up a failure', async () => {
    const { impl } = fakeFetch({
      ok: true,
      channels: [
        { id: 'C1', name: 'alerts', is_archived: false },
        { id: 'C3', name: 'old-stuff', is_archived: true },
      ],
    });
    const result = await listSlackChannels({ botToken: 'xoxb' }, impl);
    if (result.ok) expect(result.channels.map((c) => c.id)).toEqual(['C1']);
  });

  it('an EMPTY list is a real answer and is not an error', async () => {
    // Missing is not zero here either: an install that can see no channel is a
    // fact the room has to state, not a failure to retry.
    const { impl } = fakeFetch({ ok: true, channels: [] });
    const result = await listSlackChannels({ botToken: 'xoxb' }, impl);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.channels).toEqual([]);
  });
});

describe('the send, and its failures in plain English', () => {
  it('posts our own message body to the chosen channel', async () => {
    const { impl, calls } = fakeFetch({ ok: true, ts: '1.2' });
    const result = await postSlackMessage(
      { botToken: 'xoxb', channel: 'C1', message: messageFor(SAMPLE_FINDING_PAYLOAD) },
      impl,
    );
    expect(result.ok).toBe(true);
    const body = JSON.parse(String(calls[0]?.init?.body));
    expect(body.channel).toBe('C1');
    expect(body.text).toContain('Checkout step 2');
  });

  it('escapes what Slack would read as markup — a visitor-made error title cannot ping the channel or hide a link', async () => {
    const { impl, calls } = fakeFetch({ ok: true, ts: '1.3' });
    const hostile = 'Came back: <!channel> Error & <https://x|click>';
    const result = await postSlackMessage(
      { botToken: 'xoxb', channel: 'C1', message: { text: hostile, lines: [`Seen: ${hostile}`], link: 'https://convertlyft.example/app#/errors?ws=w', colour: '#f2837c' } },
      impl,
    );
    expect(result.ok).toBe(true);
    const body = JSON.parse(String(calls[0]?.init?.body));
    const escaped = 'Came back: &lt;!channel&gt; Error &amp; &lt;https://x|click&gt;';
    expect(body.text).toBe(escaped);
    expect(body.blocks[0].text.text).toBe(`*${escaped}*`);
    expect(body.blocks[1].text.text).toBe(`Seen: ${escaped}`);
    const everything = JSON.stringify(body);
    expect(everything).not.toContain('<!channel>');
    expect(everything).not.toContain('<https://x|click>');
    // Our own link still renders as a link.
    expect(body.blocks[2].elements[0].text).toBe('<https://convertlyft.example/app#/errors?ws=w|Open it in Convertlyft>');
  });

  it('reads "Slack said: channel not found", never a status code', async () => {
    const { impl } = fakeFetch({ ok: false, error: 'channel_not_found' });
    const result = await postSlackMessage(
      { botToken: 'xoxb', channel: 'C9', message: messageFor(SAMPLE_FINDING_PAYLOAD) },
      impl,
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.because).toContain('Slack said: channel not found');
      expect(result.because).not.toMatch(/\b[1-5]\d\d\b/);
    }
  });

  it('every error Slack documents for chat.postMessage has a sentence of its own', () => {
    const known = [
      'channel_not_found',
      'not_in_channel',
      'is_archived',
      'invalid_auth',
      'token_revoked',
      'account_inactive',
      'msg_too_long',
      'rate_limited',
      'restricted_action',
      'no_permission',
    ];
    for (const code of known) {
      const sentence = slackFailureSentence(code);
      expect(sentence, code).toContain('Slack said');
      // The sentence has to say more than the code with the underscores taken
      // out, or it is a status code wearing a costume.
      expect(sentence.length, code).toBeGreaterThan(code.length + 24);
      expect(sentence, code).not.toContain('_');
    }
  });

  it('an error nobody anticipated still reads as English and still quotes Slack', () => {
    const sentence = slackFailureSentence('some_future_error');
    expect(sentence).toContain('Slack said: some future error');
    expect(sentence).not.toContain('_');
  });
});
