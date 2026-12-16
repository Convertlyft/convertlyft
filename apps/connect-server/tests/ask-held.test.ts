/** CVL-646 (Ask S3), R3-18: the server holds window handles and long ids; the model passes short refs back. */
import { describe, expect, it } from 'vitest';
import { emptyHeld, holdIds, resolveArgs, withoutHeldParams } from '../lib/ask-held.ts';

const SCHEMA = { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, window_handle: { type: 'string' }, id: { type: 'string' } }, required: ['window_handle'] };

describe('the window handle', () => {
  it('is kept from a result, taken out of the schema the model sees, and put on a call that names no window', () => {
    const held = emptyHeld();
    holdIds({ window: { from: '2026-10-01', to: '2026-10-30', handle: 'wh_0123456789abcdef' } }, held);
    expect(held.window).toBe('wh_0123456789abcdef');
    expect(withoutHeldParams(SCHEMA)).toEqual({ type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, id: { type: 'string' } }, required: [] });
    expect(resolveArgs({}, held, SCHEMA).args).toEqual({ window_handle: 'wh_0123456789abcdef' });
  });

  it('is never the model’s: a handle it wrote is dropped, and a call that names its own window keeps it', () => {
    const held = { ...emptyHeld(), window: 'wh_server_held_handle' };
    expect(resolveArgs({ window_handle: 'wh_miscopied' }, held, SCHEMA).args).toEqual({ window_handle: 'wh_server_held_handle' });
    expect(resolveArgs({ from: '2026-09-01', to: '2026-09-30' }, held, SCHEMA).args).toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(resolveArgs({ from: '2026-09-01', to: '2026-09-30', window_handle: 'wh_miscopied' }, held, SCHEMA).args)
      .toEqual({ from: '2026-09-01', to: '2026-09-30' });
    expect(resolveArgs({}, held, { type: 'object', properties: {} }).args).toEqual({});
  });
});

describe('long ids', () => {
  it('become refs named by their row, once each; short values and non-id keys stay as they are', () => {
    const held = emptyHeld();
    const lines = holdIds({ rows: [
      { replay_id: 'rp_aaaaaaaaaaaaaaaa', page: '/checkout' },
      { replay_id: 'rp_aaaaaaaaaaaaaaaa', page: '/checkout' },
      { session_id: 'sess_bbbbbbbbbbbbb', title: 'A visit' },
      { id: 'short', name: 'kept' },
      { note: 'not_an_id_but_long_enough' },
      { session: 'sess_ffffffffffffff', title: 'A bare session key' },
    ] }, held);
    expect(lines).toEqual(['ref1: /checkout', 'ref2: A visit', 'ref3: A bare session key']);
    expect(held.refs).toEqual({ ref1: 'rp_aaaaaaaaaaaaaaaa', ref2: 'sess_bbbbbbbbbbbbb', ref3: 'sess_ffffffffffffff' });
  });

  it('array items carry the key they sit under, so a list of ids is held too', () => {
    const held = emptyHeld();
    expect(holdIds({ session_id: ['sess_cccccccccccccc', 'sess_dddddddddddddd'], name: 'Two visits' }, held)).toEqual(['ref1: Two visits', 'ref2: Two visits']);
  });

  it('plural id keys hold ids too: session_ids and a bare ids (review r2 #4)', () => {
    const held = emptyHeld();
    expect(holdIds({ session_ids: ['sess_cccccccccccccc'], ids: ['rp_dddddddddddddddd'], name: 'Visits' }, held)).toEqual(['ref1: Visits', 'ref2: Visits']);
    expect(resolveArgs({ session_ids: ['sess_eeeeeeeeeeeeee'] }, held, SCHEMA).refused).toBe('session_ids must be a reference this conversation read (such as ref1), never an id written out');
    expect(resolveArgs({ ids: ['ref2'] }, held, SCHEMA)).toEqual({ args: { ids: ['rp_dddddddddddddddd'] }, refused: null });
  });

  it('a long id written out under an id key is refused, anywhere in the arguments (invented, or copied from a page)', () => {
    const held = { window: null, refs: { ref1: 'rp_aaaaaaaaaaaaaaaa' } };
    expect(resolveArgs({ id: 'rp_aaaaaaaaaaaaaaaa' }, held, SCHEMA).refused).toBe('id must be a reference this conversation read (such as ref1), never an id written out');
    expect(resolveArgs({ nested: { session_id: ['sess_eeeeeeeeeeeeee'] } }, held, SCHEMA).refused).toMatch(/session_id must be a reference/);
    expect(resolveArgs({ id: 'short', name: 'a long name that is not an id' }, held, SCHEMA).refused).toBeNull();
  });

  it('a ref goes back as the real id, anywhere in the arguments; an unknown ref refuses the call', () => {
    const held = { window: null, refs: { ref1: 'rp_aaaaaaaaaaaaaaaa' } };
    expect(resolveArgs({ id: 'ref1', nested: { list: ['ref1'] } }, held, SCHEMA)).toEqual({ args: { id: 'rp_aaaaaaaaaaaaaaaa', nested: { list: ['rp_aaaaaaaaaaaaaaaa'] } }, refused: null });
    expect(resolveArgs({ id: 'ref2' }, held, SCHEMA).refused).toBe('ref2 is not something this conversation has read');
  });
});

// CVL-863 C2 (review of #2442 R1): a bare call reads the last 30 days and its handle becomes the turn's window. An "ever"
// question is all_time: true, which must reach the door on every call of the turn, never beside the held handle.
describe('an all-time turn', () => {
  const KPI = { type: 'object', properties: { window_handle: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' }, all_time: { type: 'boolean' } } };
  it('all_time is shown to the model; only window_handle is held back', () => {
    expect(Object.keys((withoutHeldParams(KPI).properties as object)).sort()).toEqual(['all_time', 'from', 'to']);
  });
  it('the first bare call holds the 30-day window; a later all_time call still reads all time, with no handle beside it', () => {
    const held = emptyHeld();
    holdIds({ window: { from: '2026-10-11T00:00:00.000Z', to: '2026-11-10T23:59:59.999Z', handle: 'cvlw2.thirty', default: 'last_30_days' } }, held);
    expect(held.window).toBe('cvlw2.thirty');
    expect(resolveArgs({ all_time: true }, held, KPI).args).toEqual({ all_time: true });
    expect(resolveArgs({}, held, KPI).args).toEqual({ window_handle: 'cvlw2.thirty' });
  });
});
