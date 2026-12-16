import { afterEach, describe, expect, it } from 'vitest';
import { setTransactionalEmailProviderForTesting } from '../../../packages/db/src/transactional-email.ts';
import { SAMPLE_FINDING_PAYLOAD } from '../../../packages/db/src/destination-payload.ts';
import type { DestinationRow } from '../../../packages/db/src/destination-store.ts';
import { createTransports } from '../lib/destination-transports.ts';
import { destinationEmailSender } from '../lib/destination-email-sender.ts';

const DESTINATION = {
  id: 'dest-email', workspace_id: 'ws-email', kind: 'email', label: 'The inbox', config: { address: 'team@example.com' },
  target_key: 'team@example.com', severity_threshold: 'everything', enabled: true, last_attempt_at: null,
  created_at: '2026-10-12T00:00:00.000Z', updated_at: '2026-10-12T00:00:00.000Z',
} as unknown as DestinationRow;
const store = { query: async () => [], exec: async () => {}, transaction: async () => undefined } as never;

const restoreKey = (saved: string | undefined) => {
  if (saved === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = saved;
};

describe('the email destination sends through the transactional provider', () => {
  afterEach(() => setTransactionalEmailProviderForTesting(null));

  it('sends via the adapter, tagged with the destinations lane', async () => {
    const sent: unknown[] = [];
    setTransactionalEmailProviderForTesting({ send: async (m) => { sent.push(m); return { ok: true, id: 'msg_1' }; } });
    const saved = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = 're_test';
    let sendEmail;
    try { sendEmail = destinationEmailSender({}); } finally { restoreKey(saved); }
    expect(sendEmail).toBeDefined();
    const transports = createTransports({ store, env: {}, fetchImpl: fetch, appBaseUrl: null, sendEmail });
    expect(await transports.email(DESTINATION, SAMPLE_FINDING_PAYLOAD)).toEqual({ ok: true, statusCode: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: 'team@example.com', log: { lane: 'destinations' } });
  });

  it('maps a provider refusal to a plain failure without throwing', async () => {
    setTransactionalEmailProviderForTesting({ send: async () => ({ ok: false, error: 'Resend responded 500', permanent: false }) });
    const saved = process.env.RESEND_API_KEY;
    process.env.RESEND_API_KEY = 're_test';
    let sendEmail;
    try { sendEmail = destinationEmailSender({}); } finally { restoreKey(saved); }
    const transports = createTransports({ store, env: {}, fetchImpl: fetch, appBaseUrl: null, sendEmail });
    const result = await transports.email(DESTINATION, SAMPLE_FINDING_PAYLOAD);
    expect(result).toMatchObject({ ok: false, detail: 'Resend responded 500' });
  });

  it('a key held only in the env map (not process.env) is not enough: no sender', () => {
    const saved = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try { expect(destinationEmailSender({ RESEND_API_KEY: 're_creds_file_only' })).toBeUndefined(); } finally { restoreKey(saved); }
  });

  it('with no provider key there is no sender, and the transport says email is not set up', async () => {
    const saved = process.env.RESEND_API_KEY;
    delete process.env.RESEND_API_KEY;
    try {
      const sendEmail = destinationEmailSender({});
      expect(sendEmail).toBeUndefined();
      const transports = createTransports({ store, env: {}, fetchImpl: fetch, appBaseUrl: null, sendEmail });
      const result = await transports.email(DESTINATION, SAMPLE_FINDING_PAYLOAD);
      expect(result.ok ? '' : result.because).toContain('not set up');
    } finally {
      if (saved !== undefined) process.env.RESEND_API_KEY = saved;
    }
  });
});
