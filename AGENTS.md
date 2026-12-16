# Working in this repository (for coding agents and people)

Convertlyft is web analytics that shows why visitors do not buy and what to change: one snippet,
then funnels, recordings, heatmaps, errors, page speed and SEO, plus an MCP server so AI tools can
read the same numbers. `README.md` says what it is; `docs/architecture.md` says where things live.

## Commands

```bash
npm ci                               # Node 24, see .node-version
npm run typecheck                    # every workspace, then the root scripts
npx vitest run path/to/x.test.ts     # one test file
npx vitest run                       # every published test
npm run demo                         # the dashboard on demo data, on this machine only
```

Tests need no network, no account and no secret. They build their own in-process database from
`supabase/migrations`.

## Rules that matter here

- **Test first.** Write or update a failing test before the change. Never leave the suite red.
- **Never invent a number.** Every figure shown to a person is counted, read from a stored record,
  or labelled as an estimate. Numbers come from code; prose only narrates them.
- **Use the product's words.** Labels come from `packages/db/src/owner-words.ts`. Writing rules are in `.claude/rules/voice.md`: plain English,
  "people" not "users", a limit stated next to the finding.
- **No real sites.** Names such as `northlaw.example` and `demo-site-07.example` are stand-ins put
  in by the export script, and `convertlyft.example` stands where the hosted address was. Never add a real customer's name, domain, id, email or data. Use `.example`.
- **No secrets, and no defaults that point at someone's account.** Configuration comes from the
  environment. `docs/self-hosting.md` lists it.
- **Small and plain.** Match the code around you. Keep files under 500 lines where you can. No new
  dependency for what a few lines do.

## Things that surprise people

- `.archive/web` is not dead code. It is the older application whose route handlers and library
  code still serve `/api/*`; `scripts/build-staging.mjs` wraps each route as a serverless function.
- `staging/` is the deployable: the serverless functions, the middleware and `vercel.json`.
- `apps/web` holds both the dashboard (`src/`) and many plain `.mjs` SQL modules at its top level,
  which the functions import directly.
- Comments cite ticket numbers (`CVL-123`) and design notes (`docs/design/...`) from the private
  working copy. Those notes are not published. Neither is most of the test suite, nor the comments
  in `supabase/migrations`: they described real sites. A marker stands where a comment was removed.
- `Home Page/site` is the convertlyft.com marketing site and the sign-up pages. Its analytics and
  advertising tag ids are placeholders.
