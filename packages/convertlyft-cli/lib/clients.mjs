// THE CLIENTS `npx convertlyft init` KNOWS — the P15 list (Agent Surface D16).
//
// Each entry says how to find the client on this computer and what to add to
// its OWN user-level config. The shapes are copied from /developers
// (Home Page/site/developers.html), which S15 checked against each client's
// official docs; packages/convertlyft-cli/tests pin them equal, block for
// block, so the page and the CLI cannot drift apart.
//
// NO TOKEN IS EVER WRITTEN INTO A CLIENT FILE. A client that signs in through
// the browser by itself gets the address only, and keeps its own credential in
// its own store. Codex reads the token from the CONVERTLYFT_TOKEN environment
// variable by name (`bearer_token_env_var`), which is what the device sign-in
// fills. `mcp-remote` is for clients that can only start a local (stdio)
// server; every client on this list speaks remote MCP itself, so none uses it.
import path from 'node:path';

export const MCP_URL = 'https://mcp.convertlyft.example/mcp';
export const SERVER_NAME = 'convertlyft';
export const TOKEN_ENV = 'CONVERTLYFT_TOKEN';

/** VS Code's user directory, where its own mcp.json and its extensions' global storage live. */
function vscodeUser({ home, env, platform }) {
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Code', 'User');
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Code', 'User');
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'Code', 'User');
}

function zedDir({ home, env, platform }) {
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Zed');
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'zed');
}

function gooseDir({ home, env, platform }) {
  if (platform === 'win32') return path.join(env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), 'Block', 'goose', 'config');
  return path.join(env.XDG_CONFIG_HOME ?? path.join(home, '.config'), 'goose');
}

/**
 * kind:
 *   'json'    — set one key in a JSON file (created if missing).
 *   'toml'    — append one table to a TOML file, only if it is not there yet.
 *   'command' — run the client's own CLI.
 *   'link'    — open the client's own install link; the client asks to confirm.
 *
 * `detect` is a list of directories (any one present means installed) and/or
 * commands on PATH.
 */
export const CLIENTS = [
  {
    id: 'claude-code',
    name: 'Claude Code',
    kind: 'command',
    detect: (ctx) => ({ dirs: [path.join(ctx.home, '.claude')], commands: ['claude'] }),
    command: { file: 'claude', args: ['mcp', 'add', '--transport', 'http', '--scope', 'user', SERVER_NAME, MCP_URL] },
    next: 'Run /mcp in a Claude Code session to sign in.',
  },
  {
    id: 'cursor',
    name: 'Cursor',
    kind: 'json',
    detect: (ctx) => ({ dirs: [path.join(ctx.home, '.cursor')] }),
    file: (ctx) => path.join(ctx.home, '.cursor', 'mcp.json'),
    keyPath: ['mcpServers', SERVER_NAME],
    value: { url: MCP_URL },
    next: 'Cursor asks you to sign in the first time it uses Convertlyft.',
  },
  {
    id: 'vscode',
    name: 'VS Code',
    kind: 'json',
    detect: (ctx) => ({ dirs: [vscodeUser(ctx)] }),
    file: (ctx) => path.join(vscodeUser(ctx), 'mcp.json'),
    keyPath: ['servers', SERVER_NAME],
    value: { type: 'http', url: MCP_URL },
    next: 'VS Code asks you to sign in the first time it starts the server.',
  },
  {
    id: 'windsurf',
    name: 'Windsurf',
    kind: 'json',
    detect: (ctx) => ({ dirs: [path.join(ctx.home, '.codeium', 'windsurf')] }),
    file: (ctx) => path.join(ctx.home, '.codeium', 'windsurf', 'mcp_config.json'),
    keyPath: ['mcpServers', SERVER_NAME],
    value: { serverUrl: MCP_URL },
    next: 'Windsurf asks you to sign in the first time it uses Convertlyft.',
  },
  {
    id: 'zed',
    name: 'Zed',
    kind: 'json',
    detect: (ctx) => ({ dirs: [zedDir(ctx)] }),
    file: (ctx) => path.join(zedDir(ctx), 'settings.json'),
    keyPath: ['context_servers', SERVER_NAME],
    value: { url: MCP_URL },
    next: 'Zed asks you to sign in, because no Authorization header is set.',
  },
  {
    id: 'gemini',
    name: 'Gemini CLI',
    kind: 'json',
    detect: (ctx) => ({ dirs: [path.join(ctx.home, '.gemini')], commands: ['gemini'] }),
    file: (ctx) => path.join(ctx.home, '.gemini', 'settings.json'),
    keyPath: ['mcpServers', SERVER_NAME],
    value: { httpUrl: MCP_URL },
    next: 'Gemini CLI asks you to sign in the first time it uses Convertlyft.',
  },
  {
    id: 'cline',
    name: 'Cline',
    kind: 'json',
    detect: (ctx) => ({ dirs: [path.join(vscodeUser(ctx), 'globalStorage', 'saoudrizwan.claude-dev')] }),
    file: (ctx) => path.join(vscodeUser(ctx), 'globalStorage', 'saoudrizwan.claude-dev', 'settings', 'cline_mcp_settings.json'),
    keyPath: ['mcpServers', SERVER_NAME],
    value: { type: 'streamableHttp', url: MCP_URL },
    next: 'Cline asks you to sign in the first time it uses Convertlyft.',
  },
  {
    id: 'codex',
    name: 'Codex',
    kind: 'toml',
    detect: (ctx) => ({ dirs: [ctx.env.CODEX_HOME ?? path.join(ctx.home, '.codex')], commands: ['codex'] }),
    file: (ctx) => path.join(ctx.env.CODEX_HOME ?? path.join(ctx.home, '.codex'), 'config.toml'),
    table: `mcp_servers.${SERVER_NAME}`,
    body: [`url = "${MCP_URL}"`, `bearer_token_env_var = "${TOKEN_ENV}"`],
    next: `Codex reads your token from ${TOKEN_ENV}; open a new terminal so it is set.`,
  },
  {
    id: 'goose',
    name: 'Goose',
    kind: 'link',
    detect: (ctx) => ({ dirs: [gooseDir(ctx)], commands: ['goose'] }),
    link:
      'goose://extension?url=https%3A%2F%2Fmcp.convertlyft.example%2Fmcp&type=streamable_http&timeout=300&id=convertlyft&name=Convertlyft&description=Web%20analytics%2C%20replays%2C%20errors%20and%20SEO%20for%20your%20site',
    next: 'Goose shows its own confirm screen; press Yes there.',
  },
];
