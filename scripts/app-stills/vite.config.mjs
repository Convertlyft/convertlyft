// The stills harness: the real dashboard (apps/web/src/dashboard/Dashboard.jsx)
// served with every network read answered from demo fixtures (fixtures.js).
// Started by shoot.mjs; `npx vite --config scripts/app-stills/vite.config.mjs`
// opens it by hand on http://127.0.0.1:5199/.
// CVL-714: the e2e suite serves it BUILT (`vite build --mode e2e` then `vite preview --mode e2e`,
// tests/e2e/playwright.config.mjs): a load is a few chunks with production React, not ~760 dev modules.
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const repo = fileURLToPath(new URL('../../', import.meta.url));

// Prod serves apps/web/public under /app/ (the replay player the click map frames is /app/rec-player.html);
// here the public dir is served at /, so /app/<file> is passed to it.
const servePublic = (req, res, next) => {
  // The dashboard's speed beacon (internals/rum.js) goes out by sendBeacon, which the fetch mock never sees.
  // Prod answers it 204; here an unanswered 404 failed page health whenever a slow runner filled a batch.
  if (req.method === 'POST' && /^\/api\/rum(?:\?|$)/.test(req.url ?? '')) {
    res.statusCode = 204;
    res.end();
    return;
  }
  const file = req.url?.match(/^\/app\/([\w.-]+\.(?:html|js|css))(?:\?|$)/)?.[1];
  if (file && existsSync(`${repo}apps/web/public/${file}`)) req.url = `/${file}`;
  next();
};
// The same on the dev server and on the built harness's preview server (CVL-714).
const appPublic = () => ({
  name: 'app-public',
  configureServer(server) {
    server.middlewares.use(servePublic);
  },
  configurePreviewServer(server) {
    server.middlewares.use(servePublic);
  },
});

const port = Number(process.env.STILLS_PORT || 5199);

export default defineConfig(({ mode }) => ({
  root: here,
  publicDir: `${repo}apps/web/public`,
  plugins: [react(), appPublic()],
  resolve: { dedupe: ['react', 'react-dom', '@emotion/react', '@emotion/styled', '@mui/material'] },
  // Same-origin for every service, so the fetch mock sees each call (no 127.0.0.1:8788 hosts).
  define: {
    'import.meta.env.VITE_CONNECT_BASE': JSON.stringify(''),
    'import.meta.env.VITE_MCP_BASE': JSON.stringify(''),
  },
  server: { host: '127.0.0.1', port, strictPort: true, fs: { allow: [repo] } },
  preview: { host: '127.0.0.1', port, strictPort: true },
  // The e2e build takes the writer's invite page too (brief-writer-invite.spec.mjs). The /demo build (build-staging)
  // does not: that page is a test harness, never a public one.
  // Its own folder per port (#2048 review): two runs in one worktree never empty each other's build mid-run.
  ...(mode === 'e2e'
    ? { build: { outDir: `dist/e2e-${port}`, rollupOptions: { input: { index: `${here}index.html`, briefInvite: `${here}brief-invite.html` } } } }
    : {}),
  logLevel: 'warn',
}));
