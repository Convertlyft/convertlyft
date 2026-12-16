/**
 * AGENT SURFACE S16 — `npx convertlyft init`, hermetic: a fake home directory,
 * a fake sign-in server (fetch), recorded commands. Nothing here reaches the
 * network or the real home directory.
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_SCOPES } from '../../../apps/mcp-server/lib/oauth/request';
import { CLIENTS, MCP_URL } from '../lib/clients.mjs';
import { deviceSignIn, READ_SCOPES } from '../lib/device-login.mjs';
import { parseArgs, run } from '../lib/init.mjs';
import { lineDiff, pasteFor } from '../lib/plan.mjs';

const TOKEN = 'cvl_pat_TESTSECRET_never_in_a_file';
// A Windows checkout carries CRLF; the page's blocks are compared as LF.
const developers = readFileSync(new URL('../../../Home Page/site/developers.html', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const block = (client: string) => {
  const m = new RegExp(`<pre data-client="${client}"><code>([\\s\\S]*?)</code></pre>`).exec(developers);
  if (!m) throw new Error(`no ${client} block on /developers`);
  return unescape(m[1]!);
};
const byId = (id: string) => CLIENTS.find((c) => c.id === id)!;

describe('every config is the one /developers documents', () => {
  it.each(['cursor', 'windsurf', 'zed', 'gemini', 'cline'])('%s: the same JSON block', (id) => {
    expect(JSON.parse(pasteFor(byId(id)))).toEqual(JSON.parse(block(id === 'gemini' ? 'gemini' : id)));
  });
  it('VS Code: the same "servers" entry (user-level mcp.json takes the workspace file shape)', () => {
    expect(JSON.parse(pasteFor(byId('vscode')))).toEqual(JSON.parse(block('vscode')));
  });
  it('Codex: the url, with the token read from CONVERTLYFT_TOKEN as the sign-in section shows', () => {
    const sign = unescape(/# Codex, in ~\/\.codex\/config\.toml\n([\s\S]*?)<\/code>/.exec(developers)![1]!).trim();
    expect(pasteFor(byId('codex'))).toBe(sign);
    expect(block('codex')).toContain('[mcp_servers.convertlyft]\nurl = "https://mcp.convertlyft.example/mcp"');
  });
  it('Claude Code: the documented command, at user scope', () => {
    const documented = block('claude-code').split(' ');
    const ours = [byId('claude-code').command.file, ...byId('claude-code').command.args];
    expect(ours.filter((a) => a !== '--scope' && a !== 'user')).toEqual(documented);
  });
  it("Goose: the page's own install link", () => {
    const href = unescape(/href="(goose:\/\/extension\?[^"]+)"/.exec(developers)![1]!);
    expect(byId('goose').link).toBe(href);
  });
  it('covers the P15 list, and every address is the MCP door', () => {
    expect(CLIENTS.map((c) => c.name)).toEqual(['Claude Code', 'Cursor', 'VS Code', 'Windsurf', 'Zed', 'Gemini CLI', 'Cline', 'Codex', 'Goose']);
    for (const c of CLIENTS) expect(JSON.stringify(c)).toContain(c.kind === 'link' ? encodeURIComponent(MCP_URL) : MCP_URL);
  });
  it('asks for the same read scopes the OAuth door grants by default, and no write', () => {
    expect([...READ_SCOPES].sort()).toEqual([...DEFAULT_SCOPES].sort());
  });
});

// ---------------------------------------------------------------------------

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'cvl-init-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const write = (rel: string, text: string) => {
  const full = path.join(home, rel);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, text);
};
const read = (rel: string) => readFileSync(path.join(home, rel), 'utf8');
/** Every file under the fake home, with its content — to prove what changed and what did not. */
function snapshot(dir = home): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) Object.assign(out, snapshot(full));
    else out[path.relative(home, full)] = readFileSync(full, 'utf8');
  }
  return out;
}

/** A fake convertlyft.example: a code, two pending polls (one too fast), then the token. */
function fakeAs(outcome: 'ok' | 'denied' = 'ok') {
  const calls: string[] = [];
  let polls = 0;
  const fetchImpl = async (url: string, init?: { body?: string; headers?: Record<string, string> }) => {
    const u = new URL(url);
    calls.push(u.pathname);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/api/tokens/device/code') {
      const body = JSON.parse(init!.body!);
      expect(body.client_id).toBe('convertlyft-cli');
      expect(body.scopes).toEqual(READ_SCOPES);
      return json(200, {
        device_code: 'dc', user_code: 'ABCD-EFGH', verification_uri: 'https://as.test/app/device',
        verification_uri_complete: 'https://as.test/app/device?user_code=ABCD-EFGH', expires_in: 600, interval: 5,
      });
    }
    if (u.pathname === '/api/tokens/device/token') {
      polls += 1;
      if (polls === 1) return json(400, { error: 'authorization_pending', interval: 5 });
      if (polls === 2) return json(400, { type: 'about:blank', status: 400, error: 'slow_down', interval: 10 });
      if (outcome === 'denied') return json(400, { error: 'access_denied' });
      return json(200, { access_token: TOKEN, token_type: 'bearer', scope: READ_SCOPES.join(' ') });
    }
    if (u.pathname === '/api/tools/cvl_workspaces_list') {
      expect(init!.headers!.authorization).toBe(`Bearer ${TOKEN}`);
      return json(200, { workspaces: [{ id: 'w', name: 'Emberline', site_url: 'https://emberline.example' }] });
    }
    return json(404, { error: 'not_found' });
  };
  return { fetchImpl, calls, polls: () => polls };
}

function io(over: Record<string, unknown> = {}) {
  const said: string[] = [];
  const execs: Array<{ file: string; args: string[]; input?: string }> = [];
  const opened: string[] = [];
  const sleeps: number[] = [];
  const as = fakeAs((over.outcome as 'ok' | 'denied') ?? 'ok');
  return {
    said, execs, opened, sleeps, as,
    io: {
      home,
      env: { PATH: '', CONVERTLYFT_API_URL: 'https://as.test', ...(over.env as object) },
      platform: (over.platform as string) ?? 'linux',
      fetchImpl: as.fetchImpl,
      sleep: async (ms: number) => void sleeps.push(ms),
      openUrl: async (u: string) => void opened.push(u),
      exec: async (file: string, args: string[], opts: { input?: string }) => {
        execs.push({ file, args, input: opts.input });
        return 0;
      },
      confirm: async () => (over.answer as boolean) ?? true,
      isTTY: (over.isTTY as boolean) ?? true,
      say: (...lines: string[]) => void said.push(lines.join('\n')),
    },
  };
}

/** A computer with five of the clients: two fresh, one with other servers, one with comments, one Codex. */
function seedClients() {
  mkdirSync(path.join(home, '.cursor'), { recursive: true });
  write('.gemini/settings.json', JSON.stringify({ theme: 'dark', mcpServers: { other: { httpUrl: 'https://other.example/mcp' } } }, null, 2));
  write('.config/zed/settings.json', '// Zed settings\n{ "theme": "One Dark" }\n');
  write('.codex/config.toml', 'model = "o4"\n');
  mkdirSync(path.join(home, '.config', 'Code', 'User'), { recursive: true });
}

describe('parseArgs', () => {
  it('knows init and its three flags, and refuses anything else', () => {
    expect(parseArgs(['init', '--dry-run', '-y', '--no-skills'])).toEqual({ command: 'init', flags: { dryRun: true, yes: true, skills: false, help: false } });
    expect(parseArgs([]).command).toBe('help');
    expect(parseArgs(['init', '--token=x']).command).toBe('error');
    expect(parseArgs(['login']).command).toBe('error');
  });
});

describe('--dry-run', () => {
  it('shows every change as a diff and changes nothing: no sign-in, no file, no command', async () => {
    seedClients();
    const before = snapshot();
    const t = io();
    expect(await run(['init', '--dry-run'], t.io)).toBe(0);
    expect(snapshot()).toEqual(before);
    expect(t.as.calls).toEqual([]);
    expect(t.execs).toEqual([]);
    const text = t.said.join('\n');
    expect(text).toContain('Nothing has changed yet');
    expect(text).toContain('Found: Cursor, VS Code, Zed, Gemini CLI, Codex');
    expect(text).toContain(`create ${path.join(home, '.cursor', 'mcp.json')}`);
    expect(text).toContain('+       "url": "https://mcp.convertlyft.example/mcp"');
    expect(text).toContain('+ bearer_token_env_var = "CONVERTLYFT_TOKEN"');
    expect(text).toMatch(/Zed: not changed, because the file is not plain JSON/);
    expect(text).toContain('Install the skills: npx skills add Convertlyft/skills -g');
    expect(text).toContain('Dry run: nothing was changed.');
  });
});

describe('a full run', () => {
  it('signs in with a device code, writes each client its own config, keeps the token out of every file', async () => {
    seedClients();
    const t = io();
    expect(await run(['init', '--yes'], t.io)).toBe(0);

    // Sign-in: the browser was offered the complete URI; pending -> slow_down widened the wait.
    expect(t.opened).toEqual(['https://as.test/app/device?user_code=ABCD-EFGH']);
    expect(t.sleeps).toEqual([5000, 5000, 10000]);
    expect(t.said.join('\n')).toContain('Connected to Emberline (https://emberline.example).');

    expect(JSON.parse(read('.cursor/mcp.json'))).toEqual({ mcpServers: { convertlyft: { url: MCP_URL } } });
    expect(JSON.parse(read('.config/Code/User/mcp.json'))).toEqual({ servers: { convertlyft: { type: 'http', url: MCP_URL } } });
    // Existing settings are kept.
    expect(JSON.parse(read('.gemini/settings.json'))).toEqual({
      theme: 'dark',
      mcpServers: { other: { httpUrl: 'https://other.example/mcp' }, convertlyft: { httpUrl: MCP_URL } },
    });
    expect(read('.codex/config.toml')).toBe(`model = "o4"\n\n[mcp_servers.convertlyft]\nurl = "${MCP_URL}"\nbearer_token_env_var = "CONVERTLYFT_TOKEN"\n`);
    // A file with comments is left as it was.
    expect(read('.config/zed/settings.json')).toBe('// Zed settings\n{ "theme": "One Dark" }\n');

    // The token is in no file at all.
    for (const [file, text] of Object.entries(snapshot())) expect(text, file).not.toContain(TOKEN);
    // Not Windows: printed once, for the person to keep.
    expect(t.said.join('\n').split(TOKEN).length - 1).toBe(1);
    expect(t.said.join('\n')).toContain(`export CONVERTLYFT_TOKEN=${TOKEN}`);

    expect(t.execs).toEqual([{ file: 'npx', args: ['skills', 'add', 'Convertlyft/skills', '-g', '-y'], input: undefined }]);
  });

  it('on Windows, the token goes to the user environment through stdin, never on a command line', async () => {
    mkdirSync(path.join(home, '.cursor'), { recursive: true });
    const t = io({ platform: 'win32', env: { APPDATA: path.join(home, 'AppData', 'Roaming') } });
    expect(await run(['init', '--yes', '--no-skills'], t.io)).toBe(0);
    expect(t.execs).toHaveLength(1);
    expect(t.execs[0]!.file).toBe('powershell');
    expect(t.execs[0]!.input).toBe(TOKEN);
    expect(t.execs[0]!.args.join(' ')).not.toContain(TOKEN);
    expect(t.execs[0]!.args.join(' ')).toContain("'CONVERTLYFT_TOKEN'");
    expect(t.said.join('\n')).not.toContain(TOKEN);
  });

  it('runs a client CLI found on PATH (Claude Code) and opens Goose its own link', async () => {
    const bin = path.join(home, 'bin');
    write('bin/claude', '');
    write('bin/goose', '');
    const t = io({ env: { PATH: bin } });
    expect(await run(['init', '--yes', '--no-skills'], t.io)).toBe(0);
    expect(t.execs).toEqual([{ file: 'claude', args: ['mcp', 'add', '--transport', 'http', '--scope', 'user', 'convertlyft', MCP_URL], input: undefined }]);
    expect(t.opened).toContain(byId('goose').link);
  });

  it('a second run finds everything already set up', async () => {
    seedClients();
    await run(['init', '--yes', '--no-skills'], io().io);
    const after = snapshot();
    const t = io();
    await run(['init', '--dry-run'], t.io);
    expect(t.said.join('\n')).toContain(`Cursor: already set up in ${path.join(home, '.cursor', 'mcp.json')}`);
    expect(t.said.join('\n')).toContain('Codex: already set up');
    expect(snapshot()).toEqual(after);
  });
});

describe('refusals', () => {
  it('never writes a config that would live inside a git repository', async () => {
    seedClients();
    mkdirSync(path.join(home, '.git'));
    const before = snapshot();
    const t = io();
    expect(await run(['init', '--yes', '--no-skills'], t.io)).toBe(0);
    expect(snapshot()).toEqual(before);
    expect(t.said.join('\n')).toMatch(/Cursor: not changed, because its config file would be inside a git repository/);
  });

  it('never overwrites a different convertlyft entry', async () => {
    write('.cursor/mcp.json', JSON.stringify({ mcpServers: { convertlyft: { url: 'https://old.example/mcp' } } }));
    const before = snapshot();
    const t = io();
    await run(['init', '--yes', '--no-skills'], t.io);
    expect(snapshot()).toEqual(before);
    expect(t.said.join('\n')).toContain('already has a different "convertlyft" entry');
  });

  it('Deny in the browser changes nothing', async () => {
    seedClients();
    const before = snapshot();
    const t = io({ outcome: 'denied' });
    expect(await run(['init', '--yes'], t.io)).toBe(1);
    expect(snapshot()).toEqual(before);
    expect(t.execs).toEqual([]);
    expect(t.said.join('\n')).toContain('Sign-in was denied');
  });

  // The address comes from the server's answer and is handed to the system's URL handler, which
  // would run a file:, javascript: or custom-scheme address just as readily as a web page.
  for (const bad of ['file:///C:/Windows/System32/calc.exe', 'http://as.test/app/device', 'goose://x']) {
    it(`never opens a sign-in address that is not https (${bad.split(':')[0]})`, async () => {
      const opened: string[] = [];
      const said: string[] = [];
      const fetchImpl = async () =>
        new Response(JSON.stringify({ device_code: 'dc', user_code: 'ABCD-EFGH', verification_uri: 'https://as.test/app/device', verification_uri_complete: bad }), { status: 200 });
      await expect(
        deviceSignIn({ api: 'https://as.test', fetchImpl, sleep: async () => {}, openUrl: async (u: string) => void opened.push(u), say: (l: string) => void said.push(l) }),
      ).rejects.toThrow(/not an https address/);
      expect(opened).toEqual([]);
    });
  }

  it('answering no, or no terminal to ask, changes nothing and signs nobody in', async () => {
    seedClients();
    const before = snapshot();
    const no = io({ answer: false });
    expect(await run(['init'], no.io)).toBe(1);
    const piped = io({ isTTY: false });
    expect(await run(['init'], piped.io)).toBe(1);
    expect(snapshot()).toEqual(before);
    expect([...no.as.calls, ...piped.as.calls]).toEqual([]);
  });
});

describe('lineDiff', () => {
  it('marks added and removed lines', () => {
    expect(lineDiff('a\nb\nc', 'a\nx\nc')).toBe('  a\n+ x\n- b\n  c');
    expect(lineDiff('', 'new')).toBe('+ new');
  });
});
