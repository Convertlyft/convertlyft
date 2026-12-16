// CVL-994: wb says where it is talking, and takes WB_URL > WB_PORT > PORT > 3000 (3000 is the live workbench on the
// ops box). A check or dev script that starts its own workbench refuses port 3000 unless told --live-screen, so a
// wrong or taken port can never send its reads to the live service. No call in this file reaches port 3000.
// Run: node check-target.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { sparePort, wbTarget } from './target.js';
import { runWb } from './mcp.mjs';

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log(`  ok  ${name}`); };
const read = (f) => readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');

await ok('the target: WB_URL, then WB_PORT, then PORT, then 3000', () => {
  assert.equal(wbTarget({}), 'http://127.0.0.1:3000');
  assert.equal(wbTarget({ PORT: '3480' }), 'http://127.0.0.1:3480');
  assert.equal(wbTarget({ PORT: '3480', WB_PORT: '3479' }), 'http://127.0.0.1:3479');
  assert.equal(wbTarget({ PORT: '3480', WB_PORT: '3479', WB_URL: 'http://127.0.0.1:3478/' }), 'http://127.0.0.1:3478');
  assert.throws(() => wbTarget({ WB_URL: 'not a url' }), /WB_URL/);
  assert.throws(() => wbTarget({ WB_URL: 'ftp://127.0.0.1:21' }), /WB_URL/);
  assert.throws(() => wbTarget({ WB_PORT: 'abc' }), /WB_PORT/);
});

await ok('wb names its target on stderr on every call, and uses it (nothing listens there)', () => {
  const run = (env) => {
    assert.notEqual(wbTarget(env), 'http://127.0.0.1:3000', 'this check never calls the live workbench');
    try { execFileSync(process.execPath, ['wb.mjs', 'sites'], { cwd: import.meta.dirname, env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, encoding: 'utf8', stdio: 'pipe' }); return null; }
    catch (e) { return e.stderr; }
  };
  // Every case also sets PORT to a spare port with nothing on it, so even a broken rule never falls through to 3000.
  for (const [env, port] of [[{ WB_URL: 'http://127.0.0.1:3478', PORT: '3483' }, 3478], [{ WB_PORT: '3479', PORT: '3480' }, 3479], [{ PORT: '3480' }, 3480]]) {
    const err = run(env);
    assert.match(err, new RegExp(`^wb → 127\\.0\\.0\\.1:${port}\\n`), `the target line first (${port})`);
    assert.match(err, new RegExp(`not running on http://127\\.0\\.0\\.1:${port}`), `and it asked there (${port})`);
  }
});

await ok('MCP runs wb on its own workbench whatever the environment says, and its answers carry no target line', async () => {
  const was = process.env.WB_URL;
  process.env.WB_URL = 'http://127.0.0.1:3482';
  try {
    const r = await runWb(['sites'], 3481);
    assert.equal(r.error, true);
    assert.match(r.text, /not running on http:\/\/127\.0\.0\.1:3481/);
    assert.doesNotMatch(r.text, /wb →/);
  } finally {
    if (was === undefined) delete process.env.WB_URL; else process.env.WB_URL = was;
  }
});

await ok('a check never starts or reads a workbench on 3000 unless told --live-screen', () => {
  assert.equal(sparePort(undefined, 3199, []), 3199);
  assert.equal(sparePort('3300', 3199, []), 3300);
  assert.throws(() => sparePort('3000', 3199, []), /3000 is the live workbench/);
  assert.equal(sparePort('3000', 3199, ['--live-screen']), 3000);
  for (const f of ['check-control.mjs', 'check-days.mjs', 'check-window.mjs']) {
    assert.match(read(f), /sparePort\(process\.env\.\w+, \d+\)/, `${f} takes its port through the guard`);
    assert.doesNotMatch(read(f), /env: \{[^}]*PORT[^}]*\}[^;]*wb\.mjs|wb\.mjs[^;]*env: \{ \.\.\.process\.env, PORT/, `${f} sends wb by WB_URL, not PORT`);
  }
});

await ok('every check that runs wb names its target with WB_URL (an inherited WB_URL or WB_PORT never wins)', () => {
  for (const f of ['check.mjs', 'check-control.mjs', 'check-days.mjs', 'check-skills.mjs', 'check-window.mjs', 'check-seo.mjs']) {
    const lines = read(f).split('\n'), calls = lines.filter((l) => /execFile(Sync)?\(process\.execPath, \[?['"]?(wb\.mjs|path)|const node = \(/.test(l));
    for (const l of calls) assert.match(l, /WB_URL: |\.\.\.plainEnv\b/, `${f}: ${l.trim().slice(0, 120)}`); // plainEnv: WB_URL and WB_PORT taken out
  }
});

console.log(`check-target: ${passed} checks passed`);
