import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { runScript, runScriptPack } from '../src/operator-scripts';

/**
 * CVL-86 s2c-4 — the script-pack runner: the ONE place the operator crosses
 * into the packs' process-level contract (argv-explicit, single-JSON
 * stdout, exit 0 = result / 2 = could not measure / 3 = contract failure).
 *
 * The fixtures here are tiny node scripts standing in for the python packs —
 * the contract is about the PROCESS boundary (argv, stdout, exit code), not
 * about python, and holding the test to node keeps it hermetic on any
 * machine while asserting exactly the boundary the packs promise.
 */

const dir = mkdtempSync(join(tmpdir(), 'cvl-scripts-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function script(name: string, body: string): string {
  const path = join(dir, name);
  writeFileSync(path, body, 'utf8');
  return path;
}

const OK = script(
  'ok.js',
  `const args = process.argv.slice(2);
   process.stdout.write(JSON.stringify({ argv: args, rows: [1, 2] }));
   process.exit(0);`,
);

const CANNOT = script(
  'cannot.js',
  `process.stdout.write(JSON.stringify({ could_not_measure: 'no connector' }));
   process.exit(2);`,
);

const ABORT = script(
  'abort.js',
  `process.stdout.write(JSON.stringify({ error: 'meta.pulled_at missing' }));
   process.exit(3);`,
);

const NOISY = script(
  'noisy.js',
  `console.error('a log line that must not be parsed');
   process.stdout.write(JSON.stringify({ ok: true }));
   process.exit(0);`,
);

const GARBAGE = script('garbage.js', `process.stdout.write('not json at all'); process.exit(0);`);

const HANG = script('hang.js', `setTimeout(() => {}, 60000);`);

describe('runScript — the process contract, exactly', () => {
  it('exit 0 → the parsed object, with argv passed as explicit --name value pairs', async () => {
    const out = await runScript(OK, { tenant: 'ws-1', day: '2026-08-13' }, { runner: 'node' });
    expect(out.exit).toBe(0);
    if (out.exit !== 0) return;
    expect(out.json).toEqual({
      argv: ['--tenant', 'ws-1', '--day', '2026-08-13'],
      rows: [1, 2],
    });
  });

  it('exit 2 → could-not-measure, carrying the reason, NEVER an error', async () => {
    const out = await runScript(CANNOT, {}, { runner: 'node' });
    expect(out.exit).toBe(2);
    if (out.exit !== 2) return;
    expect(out.reason).toBe('no connector');
  });

  it('exit 3 → contract failure, carrying the script’s own message', async () => {
    const out = await runScript(ABORT, {}, { runner: 'node' });
    expect(out.exit).toBe(3);
    if (out.exit !== 3) return;
    expect(out.error).toContain('meta.pulled_at');
  });

  it('stderr is never parsed as output — stdout is the only channel', async () => {
    const out = await runScript(NOISY, {}, { runner: 'node' });
    expect(out.exit).toBe(0);
    if (out.exit !== 0) return;
    expect(out.json).toEqual({ ok: true });
  });

  it('unparseable stdout is a CONTRACT failure, never a silent empty result', async () => {
    const out = await runScript(GARBAGE, {}, { runner: 'node' });
    expect(out.exit).toBe(3);
    if (out.exit !== 3) return;
    expect(out.error).toMatch(/json/i);
  });

  it('a hung script is killed and reported as a contract failure, never awaited forever', async () => {
    const out = await runScript(HANG, {}, { runner: 'node', timeoutMs: 150 });
    expect(out.exit).toBe(3);
    if (out.exit !== 3) return;
    expect(out.error).toMatch(/timed out/i);
  });

  it('refuses a flag-shaped argument value — as a contract failure, not a throw', async () => {
    // A throw would reject the whole pack promise and destroy the
    // cannot-measure limits earlier steps had already stated.
    const out = await runScript(OK, { day: '--tenant other' }, { runner: 'node' });
    expect(out.exit).toBe(3);
    if (out.exit !== 3) return;
    expect(out.error).toMatch(/argument value/i);
  });

  it('legitimate values that merely look flag-ish are NOT rejected', async () => {
    const out = await runScript(
      OK,
      { floor: '-5', range: '2026-08-01--2026-08-07' },
      { runner: 'node' },
    );
    expect(out.exit).toBe(0);
    if (out.exit !== 0) return;
    expect((out.json as { argv: string[] }).argv).toEqual([
      '--floor',
      '-5',
      '--range',
      '2026-08-01--2026-08-07',
    ]);
  });
});

describe('runScriptPack — many scripts, one honest verdict', () => {
  it('collects results and cannot-measure reasons, and aborts the pack on exit 3', async () => {
    const good = await runScriptPack(
      [
        { name: 'first', path: OK, args: { day: '2026-08-13' } },
        { name: 'second', path: CANNOT, args: {} },
      ],
      { runner: 'node' },
    );
    expect(good.aborted).toBeNull();
    expect(good.results.first).toMatchObject({ rows: [1, 2] });
    // A cannot-measure is a stated limit inside the payload, not a failure.
    expect(good.cannot_measure).toEqual([{ script: 'second', reason: 'no connector' }]);

    const bad = await runScriptPack(
      [
        { name: 'first', path: OK, args: {} },
        { name: 'boom', path: ABORT, args: {} },
        { name: 'never', path: OK, args: {} },
      ],
      { runner: 'node' },
    );
    // Exit 3 stops the pack where it stands — the run aborts and pages.
    expect(bad.aborted).toEqual({ script: 'boom', error: 'meta.pulled_at missing' });
    expect(Object.keys(bad.results)).toEqual(['first']);
  });
});

describe('the failures node reports as something OTHER than an exit code', () => {
  it('a missing interpreter names the spawn failure — never blames the script’s output', async () => {
    const out = await runScript(OK, {}, { runner: 'definitely-not-a-binary-xyz' });
    expect(out.exit).toBe(3);
    if (out.exit !== 3) return;
    expect(out.error).toMatch(/spawn|ENOENT/i);
    expect(out.error).not.toMatch(/single JSON/i);
  });

  it('stdout past the cap is OUR limit, named as such', async () => {
    const big = script(
      'big.js',
      `process.stdout.write('{"pad":"' + 'x'.repeat(9 * 1024 * 1024) + '"}');`,
    );
    const out = await runScript(big, {}, { runner: 'node' });
    expect(out.exit).toBe(3);
    if (out.exit !== 3) return;
    expect(out.error).toMatch(/exceeded/i);
  });

  it('a SIGNAL-killed script is NEVER exit 0, even though its JSON already flushed', async () => {
    // The packs write their JSON before exiting, so a kill after the write
    // would otherwise return a contract failure as a trustworthy result.
    const killed = script(
      'killed.js',
      `process.stdout.write(JSON.stringify({ error: 'meta.pulled_at missing' }));
       setTimeout(() => process.kill(process.pid, 'SIGKILL'), 10);
       setTimeout(() => {}, 5000);`,
    );
    const out = await runScript(killed, {}, { runner: 'node', timeoutMs: 4000 });
    // THE rule: never exit 0. (Unix reports the signal; Windows emulates it
    // as a non-zero exit — either way the payload is not a trusted result.)
    expect(out.exit).toBe(3);
  });

  it('a malformed argument aborts the PACK cleanly — earlier limits survive', async () => {
    const out = await runScriptPack(
      [
        { name: 'first', path: CANNOT, args: {} },
        { name: 'bad', path: OK, args: { day: '--tenant other' } },
        { name: 'never', path: OK, args: {} },
      ],
      { runner: 'node' },
    );
    // The cannot-measure statement collected before the fault is NOT lost.
    expect(out.cannot_measure).toEqual([{ script: 'first', reason: 'no connector' }]);
    expect(out.aborted?.script).toBe('bad');
    expect(Object.keys(out.results)).toEqual([]);
  });

  it('the child gets a SCOPED environment — no parent secrets, pinned determinism', async () => {
    const envDump = script('env.js', `process.stdout.write(JSON.stringify(process.env));`);
    const prior = process.env.CVL_SECRET_PROBE;
    process.env.CVL_SECRET_PROBE = 'must-not-leak';
    try {
      const out = await runScript(envDump, {}, { runner: 'node' });
      expect(out.exit).toBe(0);
      if (out.exit !== 0) return;
      const env = out.json as Record<string, string>;
      expect(env.CVL_SECRET_PROBE).toBeUndefined();
      expect(env.TZ).toBe('UTC');
      expect(env.PYTHONHASHSEED).toBe('0');
    } finally {
      if (prior !== undefined) process.env.CVL_SECRET_PROBE = prior;
      else delete process.env.CVL_SECRET_PROBE;
    }
  });
});
