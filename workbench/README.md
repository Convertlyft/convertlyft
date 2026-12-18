# Workbench

A small program for slicing a site's visitors: events are rolled up to one row per person, and you
group, filter and compare them from a browser screen or from a terminal. It is separate from the
main product and has four dependencies.

It has two sources, and every answer says which one it came from:

- **sample**: invented people and events. This is what you get out of the box.
- **live**: a Convertlyft database, read-only, one site at a time, through a database login that
  can read only the visit tables and safe columns.

## Run it

```bash
cd workbench
npm ci
npm start            # http://localhost:3000, sample data
```

Then, in another terminal:

```bash
node wb.mjs help     # every command
node wb.mjs connect
node wb.mjs group first_channel
node wb.mjs answer
```

The terminal moves the same question the screen shows, so a person and an AI agent can work on one
view together. `npm run check` runs the program's own checks (they need `tmux`).

## Live data

Set `WORKBENCH_READER_DB_URL` to a Postgres address for the `workbench_reader` login. Migration
`0603` in `supabase/migrations` creates that login with read-only access to the visit tables; set
its password yourself. Without it the workbench stays on sample data.

## Recordings and click maps

With live data the workbench can play a visit's recording (`play.html`) and draw a page's click map
(the Pages view's Map tab), using a copy of the product's own player. The recording files are read
from storage by the workbench's server, so two more settings are needed: `SUPABASE_URL` and
`CONVERTLYFT_SUPABASE_SERVICE_KEY` (the project's service-role key). That key can read everything
in the project, so set it only on a machine you trust; `rec.mjs` sends it to that project's address
and nowhere else, and nothing is written. Without the two settings, recording links point at the
app's player instead (the `PLAYER` address in `heat.js`: change it to your own app's address) and
the Map tab says it has no storage key.

## For AI agents

- **MCP endpoint**: `POST /mcp` on the workbench serves its tools (`contract.js` is the list). By
  default only this machine may call it.
- **Skills**: `skills/` holds playbooks for common jobs (building a funnel, checking a number,
  diagnosing a drop). `node wb.mjs skills` lists them.
- **Ask panel**: answers questions with Claude, using the Claude Code sign-in of the person running
  the workbench. It is locked down on purpose, because it reads text that strangers typed into
  websites: it runs as a separate Linux user named `wbask`, with no shell, file or web tools, and
  can only call the workbench's own read and preview tools. It needs Linux, Claude Code installed,
  and that user created by you. `ask.mjs` explains the fence. Without that setup the rest of the
  workbench works and Ask stays off.

## Reaching it from outside

The program listens on `127.0.0.1` only. `access.mjs` can accept requests that arrive through a
Cloudflare tunnel with Cloudflare Access in front (`WB_PUBLIC_HOST`, `WB_ACCESS_TEAM`,
`WB_ACCESS_AUD`): every such request must carry Access's signed token. Do not expose the port any
other way.
