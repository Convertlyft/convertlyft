# Contributing

Thanks for looking. Bug reports, fixes and small improvements are welcome.

## Before you start

- For a bug, open an issue with steps to reproduce it. For anything larger than a fix, open an issue
  first so the idea can be discussed before you write code.
- Security problems go through `SECURITY.md`, never a public issue.
- Questions about the hosted service at convertlyft.com go to support@convertlyft.com.

## How this repository is produced

This repository is published from a private working copy by an export script that replaces real
site names, ids and account details with stand-ins. Two things follow from that:

- A pull request is reviewed here, applied to the working copy, and lands in this repository with
  the next export. Your authorship is kept with a `Co-authored-by` line.
- Dependency updates are made in the working copy too, so there are no automatic update pull
  requests here. Security alerts for dependencies are on.
- Site names left in code are stand-ins (`northlaw.example`, `demo-site-07.example` and so on).
  Tests and comments that named a real site were removed. Never add a real customer's name, domain, id or data anywhere. Use `.example` domains.

## Working on the code

You need Node 24 (see `.node-version`).

```bash
npm ci
npm run typecheck
npx vitest run path/to/the.test.ts   # one file
npx vitest run                        # every published test
npm run demo                          # the whole thing on demo data
```

Only part of the test suite is published (see the README). A change to an area without published
tests is run against the full suite in the working copy before it is merged.

- Write or update a failing test before the fix. Do not leave the suite red.
- Tests must not need a network connection, an account or a secret. They run on an in-process
  database.
- Words shown to people in the product come from `packages/db/src/owner-words.ts`. Writing rules
  are in `.claude/rules/voice.md`.
- Never show an invented number. A figure in the product is counted, read from a stored record, or
  labelled as an estimate.
- Keep files under 500 lines where you can, and match the style of the code around your change.

`docs/architecture.md` explains the layout, including why live code sits under `.archive/web`.

## Using AI tools

Much of this code was written with AI coding agents, and pull requests made with them are welcome.
You answer for what you send: read it, run the tests, and say in the pull request what you checked
yourself. `AGENTS.md` holds the rules an agent should follow here.

## Licence of contributions

By opening a pull request you agree that your contribution is licensed under the MIT licence in
`LICENSE`, and that you have the right to submit it.
