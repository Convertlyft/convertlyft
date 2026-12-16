// Static server for the real marketing site (the CI-run build). Local review only.
import http from 'node:http';
import { mkdtempSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PUBLIC_TOOLS, buildPublicTools } from '../../scripts/build-public-tools.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.js': 'text/javascript', '.txt': 'text/plain; charset=utf-8', '.mp4': 'video/mp4', '.jpg': 'image/jpeg' };

// S39: the free tools' scripts are built from apps/web, never kept here, so a
// local preview builds them the way the deploy does (no origin-trial token).
const built = mkdtempSync(join(tmpdir(), 'cvl-site-'));
await buildPublicTools({ outdir: built });

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let p = decodeURIComponent(url.pathname);
    if (p === '/') p = '/index.html';
    else if (!extname(p)) p = p + '.html'; // clean URLs: /pricing -> pricing.html
    const base = Object.hasOwn(PUBLIC_TOOLS, p.slice(1)) ? built : root;
    const file = normalize(join(base, p));
    if (!file.startsWith(normalize(base))) { res.writeHead(403); res.end(); return; }
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  }
}).listen(5000, () => console.log("marketing site on http://localhost:5000"));
