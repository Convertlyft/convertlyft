/**
 * CVL-647 AC3 (owner, 3 Nov): what OpenRouter recorded as the cost of ONE generation (GET /generation?id=), for a call
 * that ended with no cost figure of its own (a stopped stream, or one cut off before its final chunk). Never an
 * estimate: a record that is not this call's (another id or model), one with no usable total_cost, or no record within
 * the cap is null, and the call's cost stays unknown, as before. A 404 is "not recorded yet": asked again after a short
 * wait, everything within `capMs`. Past the cap, one log line and nothing later.
 */
import { vendorUrl } from './vendor-endpoints.ts';

/** The most a settle may take, waits included (Orch ruling on CVL-647, 7 Nov: at most 6 s). */
export const SETTLE_CAP_MS = 6_000;
const BACKOFF_MS = [500, 1_000, 2_000] as const;

export async function settleGeneration(o: {
  key: string;
  fetchImpl: typeof fetch;
  id: string;
  /** The model the call was served by: a record of another model is not this call's. */
  model: string;
  capMs?: number;
  backoffMs?: readonly number[];
}): Promise<number | null> {
  const capMs = o.capMs ?? SETTLE_CAP_MS;
  const backoff = o.backoffMs ?? BACKOFF_MS;
  const signal = AbortSignal.timeout(capMs);
  const url = `${vendorUrl('openrouter', '/generation')}?id=${encodeURIComponent(o.id)}`;
  const unknown = (why: string): null => {
    console.warn(`[ask] generation ${o.id} not settled (${why}): its cost stays unknown`);
    return null;
  };
  for (let attempt = 0; ; attempt += 1) {
    let res: Response;
    try {
      res = await o.fetchImpl(url, { headers: { authorization: `Bearer ${o.key}` }, signal });
    } catch {
      return unknown(signal.aborted ? `no record within ${capMs} ms` : 'the record could not be read');
    }
    if (res.ok) {
      const d = ((await res.json().catch(() => null)) as { data?: { id?: unknown; model?: unknown; total_cost?: unknown } } | null)?.data;
      if (signal.aborted) return unknown(`no record within ${capMs} ms`);
      if (d?.id !== o.id || d?.model !== o.model) return unknown('the record is not this call\'s');
      return typeof d.total_cost === 'number' && Number.isFinite(d.total_cost) && d.total_cost >= 0
        ? d.total_cost
        : unknown('the record has no cost');
    }
    if (res.status !== 404) return unknown(`the record answered ${res.status}`);
    const wait = backoff[attempt];
    if (wait === undefined) return unknown('no record yet, and no more waits');
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, wait);
      signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
    });
    if (signal.aborted) return unknown(`no record within ${capMs} ms`);
  }
}

// Prod check of #2324 (8 Nov): prod serves /connect/* from a Vercel function that freezes once it returns (no
// waitUntil; telegram-bot.ts, 10-11). So a settle whose row comes after the reply is KEPT here until that row is
// written, and the wrapper (staging/api/connect/[provider].mjs) awaits `settlesWritten` before it returns.
// ponytail: settles only. No caller passes narrateAsk a Stop signal today, so a settle is always kept before its reply
// ends (cut off or refused mid-stream). A caller that wires Stop to the request's close must keep the narration too.
// settlesWritten waits for EVERY kept settle on the instance, so a request with none of its own can wait out another
// request's (at most the cap) under concurrent invocations; nobody waits on screen, the reply has gone.
const pending = new Set<Promise<unknown>>();

/** The settle's own cap, plus the one row it then writes (with the cost unknown at the cap, as before). */
export const SETTLES_WRITTEN_CAP_MS = SETTLE_CAP_MS + 2_000;

/** Kept until it settles, or let go at `capMs` (review of #2369: a row write that hangs must not hold every later wait). */
export function keepUntilWritten(p: Promise<unknown>, capMs = SETTLES_WRITTEN_CAP_MS): void {
  pending.add(p);
  const timer = setTimeout(() => { pending.delete(p); }, capMs);
  const done = (): void => { clearTimeout(timer); pending.delete(p); };
  void p.then(done, done);
}

/** Every kept settle's row, waited for at most `capMs`. Returns at once when none is pending. */
export async function settlesWritten(capMs = SETTLES_WRITTEN_CAP_MS): Promise<void> {
  if (pending.size === 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([Promise.allSettled([...pending]), new Promise<void>((r) => { timer = setTimeout(r, capMs); })]);
  clearTimeout(timer);
}
