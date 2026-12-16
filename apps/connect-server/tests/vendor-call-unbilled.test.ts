import { afterEach, describe, expect, it, vi } from 'vitest';
import { setCaptureSinkForTesting, type CapturedError } from '../../../packages/db/src/server-errors.ts';
import { vendorCallReporter } from '../lib/vendor-call-report.ts';

/**
 * The spine, PR3: the vendor-call hook IS the credit charge. A hook that threw
 * was logged and dropped, so a model call nobody paid for left no trace a
 * person looks at. It is now captured — and still never fails the answer.
 */
afterEach(() => setCaptureSinkForTesting(null));

describe('an unbilled Ask call is captured, not dropped', () => {
  it('captures the hook failure with the class, and resolves', async () => {
    const captured: CapturedError[] = [];
    setCaptureSinkForTesting((r) => captured.push(r));
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const report = vendorCallReporter(async () => { throw new Error('insert into vendor_calls failed'); }, 'openrouter/model-x');
      await expect(report({ status: 'ok' })).resolves.toBeUndefined();
    } finally {
      log.mockRestore();
    }
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({
      service: 'connect',
      value: 'insert into vendor_calls failed',
      context: { signal: 'ask.vendor_call_unbilled', vendor_status: 'ok' },
    });
  });

  it('a hook that works captures nothing', async () => {
    const captured: CapturedError[] = [];
    setCaptureSinkForTesting((r) => captured.push(r));
    await vendorCallReporter(async () => {}, 'm')({ status: 'ok' });
    expect(captured).toEqual([]);
  });
});
