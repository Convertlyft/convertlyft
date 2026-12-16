import { describe, expect, it, vi } from 'vitest';
import {
  postWebhook,
  webhookTargetKey,
  readWebhookUrl,
  WEBHOOK_TIMEOUT_MS,
} from '../lib/destination-webhook.ts';
import { SAMPLE_FINDING_PAYLOAD, validateDestinationPayload } from '../../../packages/db/src/destination-payload.ts';

/**
 * PHASE 8b, SEAM 3 — the outgoing webhook.
 *
 * §10b calls it "the highest leverage per point on the board: buys Zapier, Make
 * and n8n without building any of them." That leverage is only real if the
 * document that arrives is the SAME document every other channel would have
 * carried, so the first test here is that what goes over the wire validates
 * against the versioned contract — the thing a Zap author will build against.
 *
 * THE SSRF BOUNDARY IS THE REASON THIS IS NOT A ONE-LINE `fetch`. The URL is
 * typed by the owner and the request is made by OUR server, which holds the
 * database credentials for every tenant. `install-verify.ts` learned this the
 * hard way in Phase 5 and the guard already exists —
 * `packages/operator/src/ssrf-guard.ts`, resolver injected — so this reuses it
 * rather than writing a second, weaker one.
 *
 * EVERY FAILURE IS A SENTENCE. §10b: "Failure reads 'Slack said: channel not
 * found', never a status code." The webhook's equivalent is the host's name and
 * what it did, and the test that matters is the one asserting no bare status
 * number reaches the sentence.
 */

const ALLOW = async () => ['93.184.216.34'];
const url = 'https://hooks.example.com/abc123/def';

/**
 * 204 AND 304 ARE NULL-BODY STATUSES and `new Response('', {status:204})`
 * THROWS. A fixture that threw would have been indistinguishable from a
 * transport failure, and the first run of this file proved it: the 204 case
 * failed as "could not reach", which reads like an implementation fault and is
 * not one. The fixture is fixed rather than the assertion loosened.
 */
function respond(status: number, body = '') {
  const nullBody = status === 204 || status === 205 || status === 304;
  return (async () =>
    new Response(nullBody ? null : body, { status })) as unknown as typeof fetch;
}

function fails(): typeof fetch {
  return (async () => {
    throw new TypeError('fetch failed');
  }) as unknown as typeof fetch;
}

describe('what actually goes over the wire', () => {
  it('POSTs the versioned payload, and it validates against the contract', async () => {
    let seen: { url: string; init: RequestInit | undefined } | null = null;
    const impl = (async (target: string | URL | Request, init?: RequestInit) => {
      seen = { url: String(target), init };
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;

    const result = await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, impl, ALLOW);
    expect(result.ok).toBe(true);
    expect(seen!.url).toBe(url);
    expect(seen!.init?.method).toBe('POST');
    expect(new Headers(seen!.init?.headers).get('content-type')).toContain('application/json');
    expect(validateDestinationPayload(JSON.parse(String(seen!.init?.body)))).toEqual({ ok: true });
  });

  it('names itself and its contract version in headers, so a receiver can route on them', async () => {
    let headers = new Headers();
    const impl = (async (_t: unknown, init?: RequestInit) => {
      headers = new Headers(init?.headers);
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;
    await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, impl, ALLOW);
    expect(headers.get('user-agent')).toContain('Convertlyft');
    expect(headers.get('x-convertlyft-payload-version')).toBe('1');
  });

  it('accepts every 2xx, because a receiver that answers 204 has accepted it', async () => {
    for (const status of [200, 201, 202, 204]) {
      const result = await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, respond(status), ALLOW);
      expect(result.ok, `status ${status}`).toBe(true);
    }
  });
});

describe('the SSRF boundary — the owner types the address, our server makes the request', () => {
  it('refuses loopback, and says so as an address problem rather than a network one', async () => {
    let reached = false;
    const impl = (async () => {
      reached = true;
      return new Response('');
    }) as unknown as typeof fetch;
    const result = await postWebhook(
      { url: 'http://127.0.0.1:8788/connect/tokens', payload: SAMPLE_FINDING_PAYLOAD },
      impl,
      ALLOW,
    );
    expect(result.ok).toBe(false);
    expect(reached, 'we posted a finding at our own service').toBe(false);
    if (!result.ok) expect(result.because).toContain('not an address we can send to');
  });

  it('refuses the cloud metadata address', async () => {
    const result = await postWebhook(
      { url: 'http://169.254.169.254/latest/meta-data/', payload: SAMPLE_FINDING_PAYLOAD },
      respond(200),
      ALLOW,
    );
    expect(result.ok).toBe(false);
  });

  it('refuses a PUBLIC NAME that resolves to a private address', async () => {
    const result = await postWebhook(
      { url: 'https://looks-fine.example.com/hook', payload: SAMPLE_FINDING_PAYLOAD },
      respond(200),
      async () => ['10.0.0.7'],
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.because).toContain('not an address we can send to');
  });

  it('refuses a scheme that is not http or https', async () => {
    const result = await postWebhook(
      { url: 'file:///etc/passwd', payload: SAMPLE_FINDING_PAYLOAD },
      respond(200),
      ALLOW,
    );
    expect(result.ok).toBe(false);
  });
});

describe('failures in plain English — never a status code', () => {
  const cases: [number, string][] = [
    [404, 'nothing is listening'],
    [401, 'refused the message'],
    [403, 'refused the message'],
    [410, 'switched off'],
    [429, 'slow down'],
    [500, 'a problem of its own'],
    [503, 'a problem of its own'],
  ];

  for (const [status, phrase] of cases) {
    it(`${status} reads as "${phrase}", and carries no bare status number`, async () => {
      const result = await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, respond(status), ALLOW);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.because).toContain(phrase);
        expect(result.because, 'a status code reached the owner-facing sentence').not.toMatch(/\b\d{3}\b/);
        // The code is still RECORDED — it is just not the explanation.
        expect(result.statusCode).toBe(status);
      }
    });
  }

  it('names the HOST, so an owner with three destinations knows which one broke', async () => {
    const result = await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, respond(404), ALLOW);
    if (!result.ok) expect(result.because).toContain('hooks.example.com');
  });

  it('never puts the PATH of the address in the sentence — that half is the secret', async () => {
    const result = await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, respond(404), ALLOW);
    if (!result.ok) {
      expect(result.because).not.toContain('abc123');
      expect(result.detail ?? '').not.toContain('abc123');
    }
  });

  it('a connection that never opened has NO status code — null, and never 0', async () => {
    const result = await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, fails(), ALLOW);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.statusCode).toBeNull();
      expect(result.because).toContain('could not reach');
    }
  });

  it('keeps what the far end actually said, separately from the sentence', async () => {
    const result = await postWebhook(
      { url, payload: SAMPLE_FINDING_PAYLOAD },
      respond(400, 'missing "event" field'),
      ALLOW,
    );
    if (!result.ok) {
      expect(result.detail).toContain('missing "event" field');
      expect(result.because).not.toContain('missing "event" field');
    }
  });
});

describe('reading and identifying an address the owner typed', () => {
  it('accepts a plain https URL', () => {
    expect(readWebhookUrl('https://hooks.zapier.com/hooks/catch/1/2/')).toEqual({
      ok: true,
      url: 'https://hooks.zapier.com/hooks/catch/1/2/',
    });
  });

  it('refuses something that is not a URL, in the owner’s words', () => {
    const result = readWebhookUrl('my zap');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.because).toContain('web address');
  });

  it('refuses http on a public host — a finding is not sent in the clear', () => {
    const result = readWebhookUrl('http://hooks.example.com/abc');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.because).toContain('https');
  });

  it('refuses a private address at the point it is TYPED, not only at send time', () => {
    // Two checks, both load-bearing: `ssrf-guard.ts`'s header says the store
    // boundary stops a private literal ever being written down, and the fetch
    // boundary catches the name that resolves to one later.
    expect(readWebhookUrl('http://localhost:3000/hook').ok).toBe(false);
    expect(readWebhookUrl('https://127.0.0.1/hook').ok).toBe(false);
  });

  it('identifies the same address as the same destination, so re-adding updates rather than doubles', () => {
    expect(webhookTargetKey('https://hooks.example.com/a')).toBe(
      webhookTargetKey('https://hooks.example.com/a'),
    );
    expect(webhookTargetKey('https://hooks.example.com/a')).not.toBe(
      webhookTargetKey('https://hooks.example.com/b'),
    );
  });

  it('the identity is a DIGEST, so the unique index does not hold the capability URL in the clear', () => {
    const key = webhookTargetKey('https://hooks.example.com/secret-path');
    expect(key).not.toContain('secret-path');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('SEC-03 — DNS rebinding', () => {
  it('a name that passes the verdict but resolves to loopback at connect time delivers nothing', async () => {
    const { pinnedFetchWith } = await import('../../../packages/operator/src/pinned-fetch.ts');
    let called = false;
    const pinned = pinnedFetchWith({
      resolve: (_h, _o, cb) => {
        called = true;
        cb(null, [{ address: '127.0.0.1', family: 4 }]);
      },
    });
    const result = await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, pinned as typeof fetch, ALLOW);
    expect(called).toBe(true);
    expect(result.ok).toBe(false);
    expect(result.statusCode).toBeNull();
  });
});

describe('2026-10-15 audit — the production wiring and the edges', () => {
  it('the webhook transport dials through pinnedFetch even when the server hands it plain fetch', async () => {
    const { createTransports } = await import('../lib/destination-transports.ts');
    let plainFetchUsed = false;
    const plain = (async () => {
      plainFetchUsed = true;
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;
    // `.invalid` never resolves, so pinnedFetch fails offline instead of dialling.
    const transports = createTransports({ store: {} as never, env: {}, fetchImpl: plain, lookup: ALLOW, appBaseUrl: null });
    const result = await transports.webhook(
      { config: { url: 'https://rebind.invalid/hook' }, label: 'Zap' } as never,
      SAMPLE_FINDING_PAYLOAD,
    );
    expect(plainFetchUsed).toBe(false);
    expect(result.ok).toBe(false);
  });

  it('refuses an address with a name and password written into it', () => {
    expect(readWebhookUrl('https://user:pw@hooks.example.com/abc').ok).toBe(false);
  });

  it('a network error that quotes the URL keeps only the origin in detail', async () => {
    const impl = (async () => {
      throw new TypeError(`connect failed for ${url}`);
    }) as unknown as typeof fetch;
    const result = await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, impl, ALLOW);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.detail).not.toContain('abc123');
      expect(result.detail).toContain('https://hooks.example.com');
    }
  });

  it('cancels the body of a successful answer rather than leaving the socket to the far end', async () => {
    let cancelled = false;
    const body = new ReadableStream({ cancel: () => { cancelled = true; } });
    const impl = (async () => new Response(body, { status: 200 })) as unknown as typeof fetch;
    expect((await postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, impl, ALLOW)).ok).toBe(true);
    expect(cancelled).toBe(true);
  });

  it('a 500 whose error body trickles forever is cut off at the timeout', async () => {
    vi.useFakeTimers();
    try {
      const impl = (async (_u: unknown, init?: RequestInit) => {
        const body = new ReadableStream({
          start(c) {
            init?.signal?.addEventListener('abort', () => c.error(new DOMException('aborted', 'AbortError')));
          },
        });
        return new Response(body, { status: 500 });
      }) as unknown as typeof fetch;
      const pending = postWebhook({ url, payload: SAMPLE_FINDING_PAYLOAD }, impl, ALLOW);
      await vi.advanceTimersByTimeAsync(WEBHOOK_TIMEOUT_MS + 1);
      const result = await pending;
      expect(result.ok).toBe(false);
      expect(result.statusCode).toBe(500);
    } finally {
      vi.useRealTimers();
    }
  });
});
