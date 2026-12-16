// `npx convertlyft init` — Agent Surface S16 (D16, P15).
//
//   1. find the AI clients on this computer (the P15 list, clients.mjs);
//   2. show everything that will change, as diffs, and ask;
//   3. sign in with a device code (RFC 8628) and keep the token in the
//      CONVERTLYFT_TOKEN environment variable, never in a file;
//   4. add Convertlyft to each client's own user-level config;
//   5. install the skills with `npx skills add Convertlyft/skills`.
//
// --dry-run stops after step 2: no sign-in, no writes, no commands.
// Everything that touches the outside world comes in through `io`, so the
// tests run against a fake home directory and a fake sign-in server.
import { CLIENTS, TOKEN_ENV } from './clients.mjs';
import { connectedSite, deviceSignIn, SignInError } from './device-login.mjs';
import { applyFile, detectClients, lineDiff, planClient } from './plan.mjs';

/** The skills, installed by the `skills` CLI itself (S14 keeps that working).
 *  `-g`: into your user folders, never into the repository you are standing in. */
export function skillsCommand(flags) {
  return { file: 'npx', args: ['skills', 'add', 'Convertlyft/skills', '-g', ...(flags.yes ? ['-y'] : [])] };
}
const DEFAULT_API = 'https://convertlyft.example';

const HELP = `Usage: npx convertlyft init [--dry-run] [--yes] [--no-skills]

Connects the AI clients on this computer to Convertlyft (https://mcp.convertlyft.example/mcp).

  --dry-run    show what would change, change nothing
  --yes, -y    apply without asking (after showing the plan)
  --no-skills  do not install the Convertlyft skills

Clients it knows: ${CLIENTS.map((c) => c.name).join(', ')}.`;

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const flags = { dryRun: false, yes: false, skills: true, help: false };
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') return { command: 'help', flags };
  for (const arg of rest) {
    if (arg === '--dry-run') flags.dryRun = true;
    else if (arg === '--yes' || arg === '-y') flags.yes = true;
    else if (arg === '--no-skills') flags.skills = false;
    else if (arg === '--help' || arg === '-h') flags.help = true;
    else return { command: 'error', error: `unknown option ${arg}`, flags };
  }
  if (command !== 'init') return { command: 'error', error: `unknown command ${command}`, flags };
  return { command: flags.help ? 'help' : 'init', flags };
}

function tokenStep(platform) {
  return platform === 'win32'
    ? `Save the token as the ${TOKEN_ENV} variable in your Windows user environment (not in any file).`
    : `Print the token once, for you to put in ${TOKEN_ENV} (your shell's environment or your secret manager). It is not written to any file.`;
}

/** The whole plan as text, and the steps it was made from. */
export function buildPlan(ctx, flags) {
  const found = detectClients(ctx);
  const steps = found.map((client) => planClient(client, ctx));
  const out = [];
  out.push('convertlyft init — this is what will happen. Nothing has changed yet.', '');
  out.push(`Found: ${found.length ? found.map((c) => c.name).join(', ') : 'none of the clients this knows'}`);
  const missing = CLIENTS.filter((c) => !found.includes(c)).map((c) => c.name);
  if (missing.length) out.push(`Not found, skipped: ${missing.join(', ')}`);
  out.push('');
  let n = 0;
  const item = (text) => out.push(`${(n += 1)}. ${text}`);
  item('Sign in: your browser opens a Convertlyft page with a code. Check the code, pick the site, press Allow. Read access only.');
  item(tokenStep(ctx.platform));
  for (const step of steps.filter((s) => s.status === 'change')) {
    if (step.command) item(`${step.name}: run  ${[step.command.file, ...step.command.args].join(' ')}`);
    else if (step.link) item(`${step.name}: open Goose's own install link; Goose asks you to confirm.`);
    else {
      item(`${step.name}: ${step.before === '' ? 'create' : 'edit'} ${step.file}`);
      out.push(lineDiff(step.before.replace(/\n$/, ''), step.after.replace(/\n$/, '')).replace(/^/gm, '     '));
    }
  }
  if (flags.skills) item(`Install the skills: ${[skillsCommand(flags).file, ...skillsCommand(flags).args].join(' ')}`);
  for (const step of steps.filter((s) => s.status === 'done')) out.push('', `${step.name}: already set up in ${step.file}`);
  for (const step of steps.filter((s) => s.status === 'manual')) {
    out.push('', `${step.name}: not changed, because ${step.reason}.`, `   To add it yourself, put this in ${step.file}:`, step.paste.replace(/^/gm, '     '));
  }
  return { text: out.join('\n'), steps };
}

/**
 * io: { home, env, platform, fetchImpl, sleep, openUrl, exec, say, confirm, isTTY }
 *   exec(file, args, { input? }) -> Promise<number>   (exit code)
 *   confirm(question) -> Promise<boolean>
 * Returns the process exit code.
 */
export async function run(argv, io) {
  const { command, flags, error } = parseArgs(argv);
  if (command === 'help') {
    io.say(HELP);
    return 0;
  }
  if (command === 'error') {
    io.say(`${error}\n\n${HELP}`);
    return 2;
  }

  const ctx = { home: io.home, env: io.env, platform: io.platform };
  const { text, steps } = buildPlan(ctx, flags);
  io.say(text);
  io.say('');
  if (flags.dryRun) {
    io.say('Dry run: nothing was changed.');
    return 0;
  }
  if (!flags.yes) {
    if (!io.isTTY) {
      io.say('Not a terminal, so there is no one to ask. Run again with --yes to apply this plan.');
      return 1;
    }
    if (!(await io.confirm('Go ahead? [y/N] '))) {
      io.say('Stopped. Nothing was changed.');
      return 1;
    }
  }

  const api = (io.env.CONVERTLYFT_API_URL ?? DEFAULT_API).replace(/\/+$/, '');
  let token;
  try {
    ({ token } = await deviceSignIn({ api, fetchImpl: io.fetchImpl, sleep: io.sleep, openUrl: io.openUrl, say: io.say }));
  } catch (e) {
    io.say(e instanceof SignInError ? e.message : `Sign-in failed: ${String(e?.message ?? e)}`);
    return 1;
  }
  const site = await connectedSite({ api, fetchImpl: io.fetchImpl, token });
  io.say(site ? `Signed in. Connected to ${site.name}${site.site_url ? ` (${site.site_url})` : ''}.` : 'Signed in.');

  if (io.platform === 'win32') {
    const code = await io.exec(
      'powershell',
      ['-NoProfile', '-NonInteractive', '-Command', `[Environment]::SetEnvironmentVariable('${TOKEN_ENV}', [Console]::In.ReadToEnd().Trim(), 'User')`],
      { input: token },
    );
    io.say(code === 0 ? `Saved ${TOKEN_ENV} in your user environment. Open a new terminal to use it.` : `Could not save ${TOKEN_ENV} (exit ${code}).`);
  } else {
    io.say('', `Your token (shown once). Put it in your environment or secret manager, not in a file you commit:`, `  export ${TOKEN_ENV}=${token}`, '');
  }

  let failed = 0;
  const done = [];
  for (const step of steps.filter((s) => s.status === 'change')) {
    if (step.command) {
      const code = await io.exec(step.command.file, step.command.args, {});
      if (code === 0) done.push(step);
      else {
        failed += 1;
        io.say(`${step.name}: the command exited ${code}; add it by hand with the command above.`);
      }
    } else if (step.link) {
      try {
        await io.openUrl(step.link);
        done.push(step);
      } catch {
        failed += 1;
        io.say(`${step.name}: could not open the install link. Use "Add to Goose" on https://convertlyft.example/developers.`);
      }
    } else {
      const result = applyFile(step);
      if (result.ok) done.push(step);
      else {
        failed += 1;
        io.say(`${step.name}: not changed — ${result.reason}.`);
      }
    }
  }

  if (flags.skills) {
    const skills = skillsCommand(flags);
    const code = await io.exec(skills.file, skills.args, {});
    if (code !== 0) {
      failed += 1;
      io.say(`The skills did not install (exit ${code}). Try: ${[skills.file, ...skills.args].join(' ')}`);
    }
  }

  io.say('');
  for (const step of done) io.say(`${step.name}: added. ${step.next}`);
  io.say(failed === 0 ? 'Done.' : `Done, with ${failed} step(s) to finish by hand (above).`);
  return failed === 0 ? 0 : 1;
}
