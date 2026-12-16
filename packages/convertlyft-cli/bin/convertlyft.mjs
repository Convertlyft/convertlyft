#!/usr/bin/env node
// `npx convertlyft init` — the real-world wiring for lib/init.mjs. Node only, no dependencies.
import { spawn } from 'node:child_process';
import { homedir } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { run } from '../lib/init.mjs';

const platform = process.platform;

/** Run a command, its output going straight to this terminal. `input` is piped to its stdin. */
function exec(file, args, { input } = {}) {
  return new Promise((resolve) => {
    // npm-installed CLIs are .cmd shims on Windows, which need a shell. Every
    // argument here is a constant from lib/, never something a person typed.
    const child = spawn(file, args, {
      stdio: [input === undefined ? 'inherit' : 'pipe', 'inherit', 'inherit'],
      shell: platform === 'win32' && file !== 'powershell',
    });
    if (input !== undefined) child.stdin.end(input);
    child.on('error', () => resolve(127));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

/** Open an address with the system's own handler (a browser, or Goose for goose://). */
function openUrl(url) {
  const [file, args] =
    platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { stdio: 'ignore', detached: true });
    child.on('error', reject);
    child.on('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function confirm(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

const code = await run(process.argv.slice(2), {
  home: homedir(),
  env: process.env,
  platform,
  fetchImpl: fetch,
  sleep,
  openUrl,
  exec,
  confirm,
  isTTY: Boolean(process.stdin.isTTY),
  say: (...lines) => console.log(lines.join('\n')),
});
process.exitCode = code;
