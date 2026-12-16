import { resolve } from 'node:path';
import { buildSync } from 'esbuild';
import { expect, vi } from 'vitest';

/**
 * The real /rec.js recorder for a happy-dom test, instrumented (CVL-513): the page byte budget (E1: 8 MB, inlined as
 * 8388608) cut to `budget` bytes so a small page passes it, and the limit module's trigger counted
 * (`__cvlTriggers`) — a stack overflow happens inside V8's own promise-rejection callback, where no handler sees it —
 * and the recorder's stops that ran counted (`__cvlStops`).
 * One recorder per page (it refuses a second tag): one test file per scenario.
 */
export function recBundle(budget = 2000): string {
  const text = buildSync({ entryPoints: [resolve(process.cwd(), 'packages/tracker/src/rec-entry.js')], bundle: true, format: 'iife', target: 'es2017', write: false }).outputFiles[0]!.text;
  expect(text.match(/8388608/g)).toHaveLength(2); // the enum and its one use
  const limitTrigger = /function (trigger\d*)\(reason\) \{\n(?=[^]{0,400}?\.check = reason;)/;
  expect(text.match(new RegExp(limitTrigger.source, 'g'))).toHaveLength(1);
  const stopGuard = /!stopping\) \{\n/;
  expect(text.match(new RegExp(stopGuard.source, 'g'))).toHaveLength(1);
  return text.replace(/8388608/g, String(budget))
    .replace(limitTrigger, 'function $1(reason) {\nglobalThis.__cvlTriggers = (globalThis.__cvlTriggers || 0) + 1;\n')
    .replace(stopGuard, '!stopping) {\nglobalThis.__cvlStops = (globalThis.__cvlStops || 0) + 1;\n');
}

const realTimeout = setTimeout; // taken before a test fakes the timers
/**
 * Fake time on, until `done` (at most `ms` of it): 500 ms a step, each with 5 ms of real time, because the recorder
 * compresses on real time — a fixed 20 s of fake time sent nothing on a loaded machine.
 */
export async function until(done: () => boolean, ms = 20_000): Promise<void> {
  for (let t = 0; t < ms && !done(); t += 500) {
    await vi.advanceTimersByTimeAsync(500);
    await new Promise((r) => realTimeout(r, 5));
  }
}

/**
 * CVL-932: a CompressionStream that hands back its input unchanged, as a browser whose gzip is unusable (Safari 16's
 * cut-short gzip, CVL-882): compress() finds no valid trailer and sends stored gzip, the text at full size.
 */
export class BrokenGzip {
  readable: ReadableStream;
  writable: WritableStream;
  constructor() { const t = new TransformStream(); this.readable = t.readable; this.writable = t.writable; }
}
