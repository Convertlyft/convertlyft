import { afterEach, describe, expect, it, vi } from 'vitest';
import { pipedreamProxyTransport } from '../src/pipedream';

/**
 * CVL-1013 (CVA-254, 25 Nov): a new Search Console property was refused 403 on every search type, and the run kept
 * only "Pipedream proxy responded 403": the proxy's answer was dropped but for Google's JSON `error.status` (none here).
 * A refused call now keeps what the upstream said on the error's `upstream`, raw and short; the message is unchanged.
 * The caller masks it before it is logged or stored (it can name the property).
 */
const UPSTREAM = 'https://www.googleapis.com/webmasters/v3/sites/https%3A%2F%2Fsite.example%2F/searchAnalytics/query';

function answer(status: number, body: string) {
  vi.stubEnv('PIPEDREAM_CLIENT_ID', 'id');
  vi.stubEnv('PIPEDREAM_CLIENT_SECRET', 'secret');
  vi.stubEnv('PIPEDREAM_PROJECT_ID', 'proj_1');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).includes('/oauth/token')
    ? new Response(JSON.stringify({ access_token: 'plat-tok', expires_in: 3600, token_type: 'Bearer' }), { status: 200 })
    : new Response(body, { status }))));
}
const refusal = async () => pipedreamProxyTransport('ws-1', 'apn_1').send({ method: 'POST', url: UPSTREAM, data: {} }).then(() => null, (e: unknown) => e as Error & { upstream?: string });

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('CVL-1013: a refused proxy call keeps what the upstream said', () => {
  it("Google's JSON error: the message is as it was, Google's text is on `upstream`", async () => {
    const said = "User does not have sufficient permission for site 'https://site.example/'. See also: https://support.google.com/x.";
    answer(403, JSON.stringify({ error: { code: 403, message: said, errors: [{ domain: 'global', reason: 'forbidden', message: said }] } }));
    const e = await refusal();
    expect(e?.message).toBe('Pipedream proxy responded 403');
    expect(e?.upstream).toBe(said);
  });

  it('a JSON error with a status keeps its token in the message, as before', async () => {
    answer(403, JSON.stringify({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'no' } }));
    const e = await refusal();
    expect(e?.message).toBe('Pipedream proxy responded 403 (PERMISSION_DENIED)');
    expect(e?.upstream).toBe('no');
  });

  it("the proxy's own shape (error as a string, or a message): that text", async () => {
    answer(403, JSON.stringify({ error: 'account not found for this user' }));
    expect((await refusal())?.upstream).toBe('account not found for this user');
    answer(400, JSON.stringify({ message: 'header not allowed' }));
    expect((await refusal())?.upstream).toBe('header not allowed');
  });

  it('a page that is not JSON: its text, tags and spacing folded, at most 300 characters', async () => {
    answer(403, `<html><body><h1>Forbidden</h1>\n  <p>${'x'.repeat(400)}</p></body></html>`);
    expect((await refusal())?.upstream).toBe(`Forbidden ${'x'.repeat(400)}`.slice(0, 300));
  });

  it('an empty body: no upstream text', async () => {
    answer(403, '');
    expect((await refusal())?.upstream).toBe('');
  });
});
