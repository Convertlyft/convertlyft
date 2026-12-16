# How the repository is laid out

One npm workspace (`apps/*`, `packages/*`) plus the deployable, the jobs and the workbench.

| Path | What it is |
|---|---|
| `packages/tracker` | The snippet a site installs, the recorder and the replay player. The recorder builds on Microsoft Clarity (MIT), vendored under `vendor/`; see `THIRD-PARTY-NOTICES.md` there. |
| `apps/web` | The dashboard (a Vite single-page app in `src/`), the stats server (`server.mjs`), the SEO server (`seo-server.mjs`) and the SQL modules they share. |
| `apps/connect-server` | Accounts, API tokens, connections to other services, and Ask. |
| `apps/mcp-server` | The MCP server and its OAuth sign-in: how Claude, ChatGPT, Cursor and other AI tools read a site's numbers. |
| `apps/shopify` | The Shopify app. |
| `packages/db` | The shared data layer: database driver, migrations runner, emails, alerts, job registry, the words shown in the product. |
| `packages/tools` | Checks every tool call goes through, shared by the MCP server and the API. |
| `packages/operator`, `packages/stats` | Calls to Google and other vendors for the SEO and ads reads; the statistics helpers. |
| `packages/convertlyft-cli` | `npx convertlyft init`: connects a person's AI tools to their account. |
| `.archive/web` | The older application. **Still live**: its route handlers (`app/api/**`) and library code (`lib/**`) serve `/api/*`, including ingest, sign-up and the MCP endpoint. Not an npm workspace. |
| `staging/` | What is deployed: serverless functions (`api/`), `middleware.js`, `vercel.json`. Built by `scripts/build-staging.mjs`, which also wraps each archived route as a function. |
| `supabase/migrations` | The database schema, in order, without comments. Applied on a fresh Postgres by the demo. |
| `scripts/` | Scheduled jobs (rollups, digests, SEO, emails), the build, the demo stack (`scripts/perf/local-stack.ts`), CI helpers, and their tests. |
| `docker/jobs.Dockerfile` | One image (Node, Chromium, Python) that every scheduled job runs in. |
| `Home Page/site` | The convertlyft.com marketing site and the sign-up pages, as plain HTML, CSS and JS. |
| `skills/` | A pinned copy of the skills from [Convertlyft/skills](https://github.com/Convertlyft/skills); `skills-source.json` records the version. |
| `workbench/` | The operator workbench: a separate small program for slicing a site's data from a screen or a terminal. See its README. |

## How a visit becomes a number

1. A site loads the snippet built from `packages/tracker`. It posts events to `/api/ingest` on the
   origin that served it.
2. Ingest (`.archive/web/app/api/ingest`) checks the workspace key and its limits, marks visits
   that look like bots, and writes sessions and events to Postgres.
3. Scheduled jobs roll events up by hour and day (`npm run rollup`). Reads use the rollups when
   they are ready and the raw rows when they are not.
4. The dashboard asks the stats, SEO and connect services, which run SQL from the modules in
   `apps/web` and `packages/db`.
5. AI tools ask the MCP server, which answers from the same SQL with the same access rules.

## How the hosted service runs it

Vercel serves the site, the dashboard and the functions in `staging/`. Supabase provides Postgres,
sign-in and file storage. Scheduled jobs run from the `docker/jobs.Dockerfile` image on Railway,
with a few on Vercel cron and in the database. `docs/self-hosting.md` covers running your own.
