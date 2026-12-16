import { afterEach, describe, expect, it, vi } from 'vitest';
import { resetProjectKeysForTesting, verifyAccountToken } from '../lib/account.ts';
import { GITHUB_TIMEOUT_MS, getInstallationToken, tokenRequest } from '../lib/github-app-client.ts';
import { verifyInstallationOwnership } from '../lib/github-install.ts';
import { STRIPE_TIMEOUT_MS, createPortalSession, stripeCall } from '../lib/stripe-client.ts';
import { stripeEnv } from '../lib/stripe-env.ts';

/**
 * C11 (SPEED-SCALE-BUILD, audit #20): an upstream that never answers must not
 * hold the request open. Stripe and GitHub get 10 s, the JWKS fetch 5 s; past
 * that the caller's EXISTING error state is returned.
 *
 * The clock is not run for 10 s: `AbortSignal.timeout` is replaced by a signal
 * that has already fired, and the fake upstream hangs until its signal aborts
 * — exactly what a real hang does once the timer elapses.
 */

const STRIPE = stripeEnv({ CVL_STRIPE_SECRET_KEY: 'sk_test_0000000000000000' })!;

/** An upstream that never answers; it rejects only when its signal aborts. */
function hangingFetch(): { fetchImpl: typeof fetch; signals: Array<AbortSignal | undefined> } {
  const signals: Array<AbortSignal | undefined> = [];
  const fetchImpl = ((_url: string | URL | Request, init?: RequestInit) => {
    signals.push(init?.signal ?? undefined);
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) return; // no timeout at all: hangs forever, and the test times out
      if (signal.aborted) reject(signal.reason);
      else signal.addEventListener('abort', () => reject(signal.reason));
    });
  }) as typeof fetch;
  return { fetchImpl, signals };
}

/** Every `AbortSignal.timeout(ms)` fires at once; the asked-for ms are recorded. */
function elapsedTimers(): number[] {
  const asked: number[] = [];
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms: number) => {
    asked.push(ms);
    return AbortSignal.abort(new DOMException('The operation timed out.', 'TimeoutError'));
  });
  return asked;
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Stripe calls give up after 10 s', () => {
  it('a hung Stripe API call returns stripe_refused', async () => {
    const asked = elapsedTimers();
    const { fetchImpl } = hangingFetch();
    const result = await stripeCall(STRIPE, '/subscriptions', { method: 'GET' }, fetchImpl);
    expect(result).toMatchObject({ ok: false, reason: 'stripe_refused' });
    expect(asked).toEqual([STRIPE_TIMEOUT_MS]);
    expect(STRIPE_TIMEOUT_MS).toBe(10_000);
  });

  it('a hung billing-portal call returns stripe_refused', async () => {
    elapsedTimers();
    const { fetchImpl } = hangingFetch();
    const result = await createPortalSession(STRIPE, { customerId: 'cus_x', returnUrl: 'https://convertlyft.example/app' }, fetchImpl);
    expect(result).toMatchObject({ ok: false, reason: 'stripe_refused' });
  });
});

describe('GitHub calls give up after 10 s', () => {
  it('a hung REST call through the native transport rejects instead of hanging', async () => {
    const asked = elapsedTimers();
    const { fetchImpl } = hangingFetch();
    await expect(tokenRequest(async () => 'ghs_x', fetchImpl)('/repos/o/r')).rejects.toThrow(/timed out/);
    expect(asked).toEqual([GITHUB_TIMEOUT_MS]);
    expect(GITHUB_TIMEOUT_MS).toBe(10_000);
  });

  it('a caller-supplied signal is kept', async () => {
    elapsedTimers();
    const mine = new AbortController();
    const { fetchImpl, signals } = hangingFetch();
    const pending = tokenRequest(async () => 'ghs_x', fetchImpl)('/repos/o/r', { signal: mine.signal });
    await Promise.resolve();
    await Promise.resolve();
    expect(signals[0]).toBe(mine.signal);
    mine.abort();
    await expect(pending).rejects.toBeDefined();
  });

  it('a hung installation-token mint rejects instead of hanging', async () => {
    elapsedTimers();
    const { fetchImpl } = hangingFetch();
    const { generateKeyPairSync } = await import('node:crypto');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const pem = privateKey.export({ type: 'pkcs1', format: 'pem' }).toString();
    await expect(getInstallationToken({ appId: '1', installationId: '2', privateKeyPem: pem }, fetchImpl)).rejects.toThrow(/timed out/);
  });

  it('a hung install-ownership check returns exchange_failed', async () => {
    elapsedTimers();
    const { fetchImpl } = hangingFetch();
    const result = await verifyInstallationOwnership('code', '42', {
      fetchImpl,
      env: { CONVERTLYFT_GITHUB_CLIENT_ID: 'id', CONVERTLYFT_GITHUB_CLIENT_SECRET: 'secret' },
    });
    expect(result).toEqual({ ok: false, reason: 'exchange_failed' });
  });
});

describe('the JWKS fetch gives up after 5 s', () => {
  it('a hung key-set fetch leaves no key (fail closed) instead of hanging the request', async () => {
    const asked = elapsedTimers();
    const { fetchImpl } = hangingFetch();
    vi.stubGlobal('fetch', fetchImpl);
    resetProjectKeysForTesting();
    const header = Buffer.from(JSON.stringify({ alg: 'ES256', kid: 'k1', typ: 'JWT' })).toString('base64url');
    const payload = Buffer.from(JSON.stringify({ sub: 'u', email: 'a@b.c', exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url');
    const token = `${header}.${payload}.${Buffer.from('sig').toString('base64url')}`;
    const account = await verifyAccountToken(token, { SUPABASE_URL: 'https://sb.example.com', SUPABASE_JWT_SECRET: 's' } as never);
    expect(account).toBeNull();
    expect(asked).toEqual([5_000]);
  });
});
