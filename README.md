<h1 align="center">
  <a href="https://convertlyft.com">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="docs/img/logo-dark.png">
      <img src="docs/img/logo.png" alt="Convertlyft" width="380">
    </picture>
  </a>
</h1>

<p align="center">
  <strong>Web analytics that shows why visitors don't buy and what to change.</strong><br>
  Open source, and built so AI agents can read it.
</p>

One snippet on your site counts every visit, click, error and load time. Convertlyft turns that into
funnels, recordings, heatmaps, rage and dead clicks, abandoned forms, errors, page speed and SEO, and
names one change at a time with the evidence behind it. An MCP server lets Claude, ChatGPT, Cursor
and other AI tools read the same numbers, so your agent can answer "why did sales drop?" from data
instead of guessing.

![The dashboard running on demo data](docs/img/demo-home.png)

## Three ways to use it

| | |
|---|---|
| **Hosted** | [convertlyft.com](https://convertlyft.com). We run it, you add the snippet. Start free. |
| **On your machine** | `npm ci && npm run demo` gives you the dashboard on demo data in a few minutes. See below. |
| **Your own deployment** | Everything the hosted service runs is in this repository. [docs/self-hosting.md](docs/self-hosting.md) says what it takes and what is not included. |

Use whichever suits you. If the hosted service saves you the work, we are glad to have you. If you
would rather run it yourself, the code is yours under the MIT licence.

## Try it on your machine

You need Node 24 and a normal user account (not root: the bundled database refuses to run as root).

```bash
git clone https://github.com/Convertlyft/convertlyft.git
cd convertlyft
npm ci
npm run demo
```

It builds the dashboard, starts a throwaway Postgres, applies every migration, loads 28 days of
invented visits for a shop called "Northwind Supply", and prints an address like
`http://127.0.0.1:39551/app#/?ws=…`. Open it. Everything listens on this machine only, needs no
account and no keys, and is deleted when you stop it with Ctrl+C.

Ask (the built-in assistant) and the paid SEO data stay off in the demo because they need keys from
other services.

## What is in it

- **Traffic and funnels**: visits, sources, the steps people take and where they stop.
- **Recordings and heatmaps**: replays of real visits, clicks, scroll depth, rage and dead clicks.
- **Forms and errors**: fields people give up on, script and resource errors grouped by cause.
- **Page speed and SEO**: load times from real visits, rank tracking, a site audit, Search Console
  beside the visits.
- **What to do**: one named change at a time, with the numbers it rests on.
- **Evidence on every number**: each figure says whether it was counted from your visitors, read
  from a stored record, or estimated by a provider.

## For AI agents

- **MCP server** (`apps/mcp-server`, served at `/mcp` when deployed and `/api/mcp` in the demo):
  reads for traffic, funnels, recordings, clicks, forms, errors, speed and SEO, with the same access
  rules as the dashboard.
- **Skills**: step-by-step playbooks for jobs such as diagnosing a conversion drop. They live in
  their own repository, [Convertlyft/skills](https://github.com/Convertlyft/skills), so you can
  install them in your AI tool without this codebase. A pinned copy sits in `skills/`.
- **CLI** (`packages/convertlyft-cli`): `npx convertlyft init` connects your AI tools to an account.
- **Workbench** (`workbench/`): a small separate program for slicing a site's visitors from a
  screen or a terminal, with its own MCP endpoint and an Ask panel that uses your own Claude.
  It runs on invented sample data out of the box. See [workbench/README.md](workbench/README.md).

## Where things live

`docs/architecture.md` has the map. The short version: `packages/tracker` is the snippet,
`apps/web` the dashboard, `apps/mcp-server` and `apps/connect-server` the services, `staging/` and
`.archive/web` the deployed API (the second one is live code despite its name), `supabase/migrations`
the database, `scripts/` the scheduled jobs.

## Honest limits

- This is the code of a hosted product, published as it is. It was built for Vercel, Supabase and
  Railway. There is no Docker setup for a production deployment yet.
- Running your own copy is unsupported. We do not answer deployment questions and we give no
  guarantees for it. Bug reports with steps to reproduce are welcome.
- The site crawler that powers the SEO audit is a separate service that is not in this repository.
  Without one, crawl features stay off.
- Rank tracking, keyword data, Ask, billing and email each need your own account with the provider.
- Most of the test suite is not published. It was written against real sites' data, so only the
  tests of the tracker, the MCP and connect services, the Shopify app and a few small packages are
  here. The private working copy runs the full suite before every export.
- The prompt pack that the scheduled narration jobs load is not published either (it held notes
  measured on real accounts). Those jobs refuse to start without one.
- For the same reason the comments in the database migrations were removed, along with comments
  elsewhere that named a real site; a note marks each place. Site names that had to stay in code are
  stand-ins, and `convertlyft.example` stands where the hosted service's address was.

## Contributing and security

- [CONTRIBUTING.md](CONTRIBUTING.md): how to report a bug or send a fix, and how to run the tests.
- [SECURITY.md](SECURITY.md): how to report a security problem privately.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Licence

MIT. See [LICENSE](LICENSE). The recorder builds on Microsoft Clarity (MIT); notices for it and other
included work are in `packages/tracker/THIRD-PARTY-NOTICES.md`.

"Convertlyft" and the Convertlyft logo are names of this project and its hosted service. The MIT
licence covers the code, not the name or logo: please give your own deployment or fork its own name.
