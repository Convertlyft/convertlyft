import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react()],
  // THREE ENTRIES. `index.html` is the dashboard; `widget.html` is the chat
  // widget the marketing site loads in an iframe (Home Page/site/chat/
  // loader.js); `report.html` is one crawl's SEO report, what a share link
  // (/r/<token>) opens and where its PDF is printed (SEO-1 story 30). Same
  // source tree, same theme, no Dashboard import. The base stays /app/ —
  // scripts/build-staging.mjs passes it.
  //
  // `admin.html` (admin module A1) is the admin console: production builds keep
  // it and serve it only on admin.convertlyft.example; every other build removes it
  // (scripts/build-staging.mjs, apps/web/report-host.mjs adminBuildPlan).
  //
  // THE MANIFEST (SEO-1 story 31) is how the deploy knows which files are the
  // report page's: on an agency's own domain the middleware serves those and
  // 404s the dashboard's (apps/web/report-host.mjs). build-staging reads it and
  // removes it from what is served.
  build: {
    manifest: true,
    rollupOptions: { input: { main: 'index.html', widget: 'widget.html', report: 'report.html', admin: 'admin.html' } },
  },
  server: {
    port: 3000,
    proxy: {
      ...Object.fromEntries(
        [
          '/live', '/summary', '/analytics', '/sources', '/sessions', '/sessions-did', '/session', '/session-search', '/events-recent',
          '/errors', '/errors-badge', '/bots', '/errors-rows', '/paths', '/page-flow', '/pages', '/page-detail', '/page-types', '/page-types-badge', '/page-types-report', '/top-products', '/heatmap-pages', '/heatmap-list', '/heatmap-evidence', '/heatmap', '/heat-click', '/heat-markers', '/visit-rule-note', '/replays', '/replay', '/replay-picks', '/recorded-share',
          '/team', '/flags', '/digests', '/insights', '/funnel', '/funnel-stopped', '/funnel-keys', '/friction', '/screenshot', '/connections',
          '/alerts', '/install-verify', '/workspaces', '/latest-page-views', '/install-live', '/overview',
        ].map((p) => [p, 'http://127.0.0.1:8787']),
      ),
      // The SEO service (seo-server.mjs) — its own port, same loopback posture.
      // WITH THE TRAILING SLASH: vite matches keys as plain prefixes, and the
      // bare `/seo` also took /seo-url-list.mjs and the other root modules
      // src/ imports, blanking the dev app (tests/vite-proxy.test.ts).
      '/seo/': 'http://127.0.0.1:8789',
      // The credential door (mcp-server). It has no CORS of its own, so the dev
      // app reaches it same-origin here — the posture VITE_MCP_BASE='' selects.
      '/api/public': 'http://127.0.0.1:8790',
      '/mcp': 'http://127.0.0.1:8790',
      // The connect service, same-origin, so the `__Host-cvl_account` cookie rides
      // and the owner-gated ask routes answer locally — the posture
      // VITE_CONNECT_BASE='' selects (cross-origin, the default, sends no
      // cookie and every gated route is 401). CONNECT_PORT matches server.ts.
      '/connect': `http://127.0.0.1:${process.env.CONNECT_PORT || 8788}`,
      // The token routes (list, create, revoke) live on the connect service at
      // /api/tokens, not under /connect. Without this key vite answered with
      // its own index.html, and the Developer page read "no tokens" for a
      // workspace holding a live one (app audit 2026-09-30).
      '/api/tokens': `http://127.0.0.1:${process.env.CONNECT_PORT || 8788}`,
      '/auth': `http://127.0.0.1:${process.env.CONNECT_PORT || 8788}`,
    },
  },
});
