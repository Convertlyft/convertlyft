# Running your own copy

Read this first: **running your own copy is unsupported.** This repository is the code of the
hosted service at convertlyft.com, published as it is. Nothing here was built as a packaged
product for other people's servers. The demo below is checked on every change. The deployment
outline after it describes how the hosted service is put together; we have not tested those steps
on anyone else's accounts, so expect to read code.

## 1. The demo (checked)

```bash
npm ci
npm run demo
```

Needs Node 24 and a normal user account (not root). It starts a throwaway Postgres 17, applies every
file in `supabase/migrations`, loads invented data, and serves the dashboard, the stats, SEO and
connect services, and the API routes (including the MCP endpoint at `/api/mcp`) on `127.0.0.1`. It
refuses to start if a database address in the environment is not on this machine or if a production
key is present. Stop it with Ctrl+C and the data is gone.

What the demo is not: it has no sign-up, no mail, no recordings storage and no scheduled jobs. It
signs you in as an invented owner with a cookie that only that run accepts.

## 2. What the hosted service runs on

| Piece | Used for | In this repository |
|---|---|---|
| Vercel | The site, the dashboard and the API as serverless functions | `staging/`, built by `scripts/build-staging.mjs` |
| Supabase | Postgres, sign-in (Auth), file storage for recordings and screenshots, Vault | `supabase/migrations` |
| Railway | Scheduled jobs | `docker/jobs.Dockerfile`, `scripts/*.ts`, the list in `packages/db/src/job-registry.mjs` |
| Resend | Email, including the sign-up verification mail | settings only |
| A crawler service | The SEO site audit | **not included** |
| OpenRouter, DataForSEO, Stripe, Pipedream, Google | Ask, paid SEO data, billing, connections, Google sign-in and Search Console | settings only |

## 3. Outline of a deployment (not tested outside the hosted service)

1. **Database.** Create a Supabase project. Apply `supabase/migrations/*.sql` in file-name order.
   `packages/db/src/migrate.ts` is the runner the tests and the demo use, and it records each file
   in `public.schema_migrations`. The migrations create several login roles (`cvl_dashboard`,
   `cvl_ingest`, `cvl_admin` and others) without passwords: set a password on each role you use.
   The role the scheduled jobs connect as (`cvl_cron`) is not created by a migration; create it and
   grant it what the jobs need.
2. **Sign-in.** Sign-up, Google sign-in and two-step verification go through Supabase Auth. The
   verification mail is sent through Resend, not by Supabase.
3. **Settings.** `.env.example` lists the ones you cannot do without.
   `.archive/web/lib/env-manifest.ts` is the full list: for every setting it says what it turns on
   and what happens when it is missing, and a test fails if the code reads a setting that is not in it.
4. **Build and deploy.** `node scripts/build-staging.mjs` assembles the site, the dashboard and one
   function per API route into `staging/`. `staging/vercel.json` holds the routes and the cron
   entries.
5. **Jobs.** Build `docker/jobs.Dockerfile` and run the jobs you want on a schedule. None is
   required for small sites: ingest writes visits directly and reads fall back to raw rows. `npm
   run rollup` matters once a site is busy.
6. **Install the snippet** on a site: the dashboard shows it. It posts to `/api/ingest` on the
   origin that served it.

## 4. Things you must change before real use

The scrub that produced this repository replaced the hosted service's own values with placeholders.
A copy deployed unchanged will not work until you replace them, and a few still name the hosted
service:

- **Your own address.** Everywhere the hosted service's address was written into the code, this
  repository says `convertlyft.example` instead: the install snippet, the "connect your AI" screen,
  sign-in callbacks, email senders, the marketing pages. Nothing in a copy deployed unchanged points
  at convertlyft.com, and nothing works until you put your own address in. Some places read
  `CONVERTLYFT_APP_URL`; the rest are constants. `grep -rn "convertlyft.example" --exclude-dir=node_modules .`
  lists them all.
- **The database project id** is twenty `x` characters wherever a default is needed. Set
  `SUPABASE_PROJECT_REF`, `SUPABASE_POOLER_HOST` and the database addresses yourself. The
  standalone `apps/web/seo-server.mjs` and `apps/mcp-server/server.ts` entry points build their
  database address from that placeholder; in a deployment they run as functions that take their
  pool from the settings.
- **The sign-in allow-list of the connect service** defaults to placeholder addresses. Set
  `AUTH_ALLOWED_EMAILS` and `AUTH_ALLOWED_LOGINS`.
- **Error reporting.** `scripts/build-staging.mjs` holds a placeholder Sentry address. Put your
  own there or remove it.
- **The marketing pages** in `Home Page/site` are convertlyft.com's own site, with its copy, its
  legal pages and placeholder ids for its analytics and advertising tags. Replace them with your
  own pages. Do not publish the legal pages as yours.
- **Two old migrations** (`0022`, `0126`) call a helper with a placeholder address. They do nothing
  on a new database.

## 5. Protections that stay off until you set them

- **Sign-up through Supabase's own endpoint.** Supabase Auth accepts sign-ups from anyone who holds
  the public key unless you install the "before user created" hook and set `GOTRUE_HOOK_SECRET`.
  `.archive/web/lib/gotrue-hook.ts` explains the hole and the hook.
- **The human check on sign-up, password reset and repeated failed sign-ins** (Cloudflare
  Turnstile) is off until both `TURNSTILE_SECRET_KEY` and `TURNSTILE_SITE_KEY` are set.
- **The stats, SEO and connect services trust whoever calls them** when you run them on their own.
  They listen on `127.0.0.1` and expect the deployed wrapper to check the sign-in cookie first.
  Never put those ports on the internet.
- **Rate limits are counted in memory, per running instance** (`staging/api/_lib/rate-limit.mjs`).
  Add a limit at your edge for the sign-in routes.
- **The connect service's own sign-in** lets in nobody until you set `AUTH_ALLOWED_EMAILS` or
  `AUTH_ALLOWED_LOGINS`.

## 6. Does it report anything to Convertlyft?

We found no code that reports usage or errors from your copy to us. The hosted address was
replaced by `convertlyft.example` throughout (section 4), and the built-in error reporting and tag
ids are placeholders that point nowhere. If you find a request to convertlyft.com in this
repository's code, please report it as a bug.

## 7. Scale

We have not measured what a single small server can carry. The rollup jobs exist because reading
raw rows gets slow on a busy site; `apps/web/rollup-read.mjs` says when a site counts as busy.
