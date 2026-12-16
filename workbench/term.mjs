// The live terminal beside the workbench, in two kinds (owner ruling Q9, 23 Nov):
//   shell   a plain ROOT shell with NO AI in it: tmux session "workbench-shell" in /root.
//           You type here; nothing reads visitor text on your behalf as root.
//   claude  the LOCKED Claude (ask.mjs): user wbask, workbench tools only, in wbask's own tmux.
// Closing the pane or the window only detaches: both sessions keep running and can be reopened
// in the page, in its own window, or over ssh with  tmux attach -t workbench-shell
//
// Both take a secret on top of the localhost-only rules: the secret lives in
// ~/.config/cvl-workbench/token (readable by root only), and the page learns it once from a
// link printed by: node wb.mjs token
// This file is the only one that knows where the secret is kept: the program,
// wb and the page ask it for the link and for the words of a refusal.
import pty from 'node-pty';
import { execFileSync } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ASK_SESSION, ASK_TMUX, ensureSession } from './ask.mjs';

const SESSION = process.env.WB_TMUX_SESSION || 'workbench-shell';
const START = process.env.WB_TERM_START ?? ''; // typed into a brand-new shell session: nothing, so no AI runs as root
const FILE = join(homedir(), '.config', 'cvl-workbench', 'token');
const WB = fileURLToPath(new URL('wb.mjs', import.meta.url));

function loadToken() {
  try { return readFileSync(FILE, 'utf8').trim(); } catch { /* first start: make one */ }
  mkdirSync(join(homedir(), '.config', 'cvl-workbench'), { recursive: true, mode: 0o700 });
  const token = randomBytes(24).toString('base64url');
  writeFileSync(FILE, token, { mode: 0o600 });
  return token;
}

export function createTerm(token = loadToken(), port = Number(process.env.PORT) || 3000) {
  const views = new Map(); // view id -> pty attached to the session
  const good = (given) => typeof given === 'string' && given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token));

  function ensureShell() {
    try { execFileSync('tmux', ['has-session', '-t', `=${SESSION}`], { stdio: 'ignore' }); return; } catch { /* not there yet */ }
    execFileSync('tmux', ['new-session', '-d', '-s', SESSION, '-c', homedir(), '-x', '200', '-y', '50']);
    if (START) execFileSync('tmux', ['send-keys', '-t', `=${SESSION}:`, START, 'Enter']);
  }

  /** Server-sent stream of one view. EventSource cannot send headers, so the secret comes in the address. */
  function stream(req, res, ask) {
    if (!good(ask.get('token'))) return false;
    const cols = Math.min(500, Math.max(20, Number(ask.get('cols')) || 120)), rows = Math.min(200, Math.max(5, Number(ask.get('rows')) || 40));
    const claude = ask.get('mode') === 'claude';
    let p;
    if (claude) {
      let a;
      try { a = ensureSession(port); } catch (e) { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.end(`event: refused\ndata: ${JSON.stringify(e.message)}\n\n`); return true; }
      p = pty.spawn('tmux', [...ASK_TMUX, 'attach-session', '-t', `=${ASK_SESSION}`], { name: 'xterm-256color', cols, rows, cwd: a.home, uid: a.uid, gid: a.gid, env: { HOME: a.home, PATH: '/usr/bin:/bin', TERM: 'xterm-256color', LANG: 'C.UTF-8' } });
    } else {
      ensureShell();
      p = pty.spawn('tmux', ['attach-session', '-t', `=${SESSION}`], { name: 'xterm-256color', cols, rows, cwd: homedir(), env: { ...process.env, TERM: 'xterm-256color' } });
    }
    const id = randomBytes(9).toString('base64url');
    views.set(id, p);
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    res.write(`event: hello\ndata: ${JSON.stringify({ id, session: claude ? 'claude' : SESSION })}\n\n`);
    p.onData((d) => res.write(`data: ${JSON.stringify(d)}\n\n`));
    p.onExit(() => { views.delete(id); res.end(); });
    req.on('close', () => { views.delete(id); p.kill(); }); // detaches this view; the session lives on
    return true;
  }

  /** Keystrokes and window sizes, from the page, with the secret in a header. */
  function input(req, body) {
    if (!good(req.headers['x-wb-token'])) return 403;
    const p = views.get(String(body.id));
    if (!p) return 404;
    if (typeof body.data === 'string' && body.data.length <= 65536) p.write(body.data);
    if (body.cols && body.rows) p.resize(Math.min(500, Math.max(20, body.cols | 0)), Math.min(200, Math.max(5, body.rows | 0)));
    return 204;
  }

  /** Whether a request carries the secret in its header: 204 when it does, 403 when not. */
  const check = (req) => (good(req.headers['x-wb-token']) ? 204 : 403);

  /** The link that hands a browser on this machine the secret once. */
  const link = (port) => `http://localhost:${port}/?token=${token}`;

  // Exact links. A question that fixes its days or names an opened user is sealed with a key
  // made from the secret (AES-256-GCM), so the link shows neither and opens only in a browser
  // that holds the secret. A new secret ends every old exact link.
  const key = createHash('sha256').update(`wb-exact-link\0${token}`).digest();
  function seal(text) {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv);
    const body = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64url');
  }
  /** The sealed text, or null when the link is broken or was sealed with another secret. */
  function unseal(blob) {
    try {
      const b = Buffer.from(String(blob), 'base64url');
      if (b.length < 29 || b.length > 6000) return null;
      const d = createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    } catch { return null; }
  }

  /** What a refusal says, in words the page shows as they are. */
  const refusal = (code) => (code === 404 ? 'That terminal view has closed. Reopen the terminal pane.'
    : `The live terminal needs its secret. In any ssh session on this machine run:  node "${WB}" token  and open the link it prints, once.`);

  return { stream, input, good, check, link, refusal, seal, unseal, session: SESSION };
}
