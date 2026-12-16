/**
 * Mautic MCP server over stdio — read the CRM, and write contacts through the
 * tenant guard.
 *
 * Registered in Claude Code as:
 *   claude mcp add mautic --env CVL_CREDENTIALS_FILE=<path> \
 *     -- npx vite-node <repo>/scripts/mautic-mcp.ts
 *
 * NO SDK, AND THAT IS A REPO RULE, not a preference: CVL-180's guard
 * (apps/web/tests/355-mcp-version-pin.test.ts) fails the build the moment
 * `@modelcontextprotocol/sdk` or `mcp-handler` appears in any manifest. This
 * tree speaks the wire itself — `apps/web/lib/mcp/transport.ts` does it over
 * HTTP for the product's own server, and this file does it over stdio for a
 * local operator tool. The wire is three methods; the dependency was not worth
 * the drift.
 *
 * NOT PART OF THE PRODUCT'S MCP SERVER. `apps/web/lib/mcp/registry.ts` is what
 * customers reach, scoped by their token. Mautic is the estate's own marketing
 * back office and its admin credential opens every tenant's contacts — putting
 * these tools in that registry would be one scope bug away from a customer
 * reading the CRM.
 *
 * EVERY CALL GOES THROUGH packages/db/src/mautic. This file holds tool
 * definitions and formatting and owns no HTTP of its own; the seam's rule is
 * that the estate has exactly one place that knows how to talk to Mautic.
 * The leaf module is imported directly rather than through `@convertlyft/db`
 * for the same reason replay-retention is (CVL-204): the barrel re-exports
 * ./driver, and this process has no business loading `pg` to list segments.
 *
 * ONE WRITE TOOL, deliberately. `mautic_upsert_contact` is the only mutation
 * and it cannot be called without a workspace — a tenancy guard an agent can
 * route around is not a guard. Everything else (building a journey, editing an
 * email) belongs in Mautic's own UI, which is the thing we bought.
 */
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { NO_WORKSPACE, getMauticClient, type MauticClient } from '../packages/db/src/mautic';

/**
 * Credentials come from a file NAMED by the environment, never from the MCP
 * registration itself.
 *
 * `claude mcp add --env MAUTIC_ADMIN_PASSWORD=...` would work and would put the
 * password in plain text inside ~/.claude.json — a second copy of a secret, in
 * a file nobody treats as a secret store, that goes stale the moment the first
 * is rotated. Anything already in the environment WINS, so CI can inject
 * without a file existing at all.
 */
function loadCredentialsFile(): void {
  const path = process.env.CVL_CREDENTIALS_FILE;
  if (!path) return;
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (cause) {
    console.error(`mautic-mcp: could not read CVL_CREDENTIALS_FILE (${path}): ${String(cause)}`);
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^(MAUTIC_[A-Z_]+)=(.*)$/.exec(line.trim());
    if (match && !process.env[match[1]!]) process.env[match[1]!] = match[2]!.replace(/^["']|["']$/g, '');
  }
}

loadCredentialsFile();
const client = getMauticClient();

// --- the wire ---------------------------------------------------------------

/**
 * Revisions this server will answer to, newest first.
 *
 * A client that asks for something else is answered with the newest we speak
 * rather than refused — that is what the spec's negotiation is for, and a
 * stdio server that exits on an unknown revision is a server that breaks on
 * the next client update for no reason.
 */
const SUPPORTED_REVISIONS = ['2025-06-18', '2025-03-26', '2024-11-05'] as const;

interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  run(args: Record<string, any>): Promise<unknown>;
}

/** Mautic returns keyed objects, not arrays, everywhere. */
const rows = (obj: unknown): any[] => Object.values((obj ?? {}) as Record<string, unknown>);

async function read(path: string, shape?: (body: any) => unknown): Promise<unknown> {
  if (!client) return 'Mautic is not configured: set MAUTIC_URL, MAUTIC_ADMIN_USER, MAUTIC_ADMIN_PASSWORD.';
  const res = await (client as MauticClient).get<any>(path);
  if (!res.ok) return `Mautic read failed: ${res.error}`;
  return shape ? shape(res.value) : res.value;
}

const str = (description: string) => ({ type: 'string', description });

const TOOLS: ToolDef[] = [
  {
    name: 'mautic_contacts',
    title: 'Search Mautic contacts',
    description:
      'List or search contacts. `search` accepts Mautic search syntax, e.g. an email, ' +
      '`tag:cvl:member`, `tag:ws:<workspace-id>`, or `cvl_lifecycle:waitlist`.',
    inputSchema: {
      type: 'object',
      properties: {
        search: str('Mautic search expression; omit to list everyone'),
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 25 },
      },
    },
    run: ({ search, limit = 25 }) =>
      read(`/contacts?limit=${limit}${search ? `&search=${encodeURIComponent(search)}` : ''}`, (b) => ({
        total: b.total,
        contacts: rows(b.contacts).map((c: any) => ({
          id: c.id,
          email: c.fields?.all?.email,
          lifecycle: c.fields?.all?.cvl_lifecycle,
          workspace: c.fields?.all?.cvl_workspace_name,
          role: c.fields?.all?.cvl_role,
          digest_subscribed: c.fields?.all?.cvl_digest_subscribed,
          last_event_at: c.fields?.all?.cvl_last_event_at,
          points: c.points,
          tags: (c.tags ?? []).map((t: any) => t.tag),
        })),
      })),
  },
  {
    name: 'mautic_segments',
    title: 'List Mautic segments',
    description: 'Segments and whether they are published — the audiences campaigns pull from.',
    inputSchema: { type: 'object', properties: {} },
    run: () =>
      read('/segments?limit=200', (b) => ({
        total: b.total,
        segments: rows(b.lists).map((s: any) => ({
          id: s.id,
          name: s.name,
          alias: s.alias,
          published: s.isPublished,
        })),
      })),
  },
  {
    name: 'mautic_campaigns',
    title: 'List Mautic campaigns',
    description: 'Campaigns (journeys), their published state, and the segments that feed them.',
    inputSchema: { type: 'object', properties: {} },
    run: () =>
      read('/campaigns?limit=200', (b) => ({
        total: b.total,
        campaigns: rows(b.campaigns).map((c: any) => ({
          id: c.id,
          name: c.name,
          published: c.isPublished,
          events: Object.keys(c.events ?? {}).length,
          sources: (c.lists ?? []).map((l: any) => l.name),
        })),
      })),
  },
  {
    name: 'mautic_emails',
    title: 'List Mautic emails with send stats',
    description: 'Email templates and broadcasts with sent / read / failed counts.',
    inputSchema: { type: 'object', properties: {} },
    run: () =>
      read('/emails?limit=200', (b) => ({
        total: b.total,
        emails: rows(b.emails).map((e: any) => ({
          id: e.id,
          name: e.name,
          subject: e.subject,
          published: e.isPublished,
          sent: e.sentCount,
          read: e.readCount,
          failed: e.failedCount,
        })),
      })),
  },
  {
    name: 'mautic_get',
    title: 'Read any Mautic API endpoint',
    description:
      'Read-only escape hatch for endpoints without a named tool above, e.g. "/contacts/4", ' +
      '"/points", "/stats/email_stats?limit=10". Path only, starting with "/", no /api prefix.',
    inputSchema: {
      type: 'object',
      properties: { path: str('API path starting with /, without the /api prefix') },
      required: ['path'],
    },
    run: ({ path }) => read(String(path)),
  },
  {
    name: 'mautic_upsert_contact',
    title: 'Create or update a Mautic contact',
    description:
      'Upsert by email — Mautic dedupes, so re-running updates rather than duplicating. ' +
      'A workspace is REQUIRED: pass the workspace id, or the literal "__none__" for someone ' +
      'with no workspace yet, such as a waitlist signup.',
    inputSchema: {
      type: 'object',
      properties: {
        email: str('Contact email address'),
        workspaceId: str('Workspace UUID, or "__none__" for a contact with no workspace'),
        workspaceName: str('Display name of the workspace, for email copy'),
        lifecycle: { type: 'string', enum: ['waitlist', 'member'] },
        firstname: str('First name'),
        lastname: str('Last name'),
        role: str('Role in the workspace, e.g. owner'),
      },
      required: ['email', 'workspaceId', 'lifecycle'],
    },
    async run({ email, workspaceId, workspaceName, lifecycle, firstname, lastname, role }) {
      if (!client) return 'Mautic is not configured.';
      // The guard, stated rather than implied: a contact with no tenant at all
      // is how the single instance quietly stops being shardable later.
      if (!workspaceId) return 'Refused: workspaceId is required (use "__none__" for a waitlist signup).';
      const res = await client.upsertContact({
        email,
        firstname,
        lastname,
        role,
        lifecycle,
        tenant: { workspaceId, workspaceName: workspaceName ?? null },
        allWorkspaceIds: workspaceId === NO_WORKSPACE ? [] : [workspaceId],
      });
      return res.ok ? { upserted: email, contact_id: res.value.id } : `Upsert failed: ${res.error}`;
    },
  },
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

function send(message: unknown): void {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

async function handle(request: any): Promise<unknown | undefined> {
  const { id, method, params } = request;
  // A notification has no id and gets no reply, ever — answering one is a
  // protocol error that some clients treat as fatal.
  const isNotification = id === undefined || id === null;

  switch (method) {
    case 'initialize': {
      const asked = params?.protocolVersion;
      return {
        protocolVersion: SUPPORTED_REVISIONS.includes(asked) ? asked : SUPPORTED_REVISIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'mautic', title: 'Mautic (Convertlyft)', version: '1.0.0' },
      };
    }
    case 'tools/list':
      return {
        tools: TOOLS.map(({ name, title, description, inputSchema }) => ({
          name,
          title,
          description,
          inputSchema,
        })),
      };
    case 'tools/call': {
      const tool = BY_NAME.get(params?.name);
      if (!tool) {
        return { content: [{ type: 'text', text: `No such tool: ${params?.name}` }], isError: true };
      }
      try {
        const value = await tool.run(params?.arguments ?? {});
        const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
        return { content: [{ type: 'text', text }] };
      } catch (cause) {
        // A thrown tool is a tool result that says so, not a dead server: the
        // client keeps the session and the operator sees what broke.
        return { content: [{ type: 'text', text: `Tool ${tool.name} threw: ${String(cause)}` }], isError: true };
      }
    }
    case 'ping':
      return {};
    default:
      if (isNotification) return undefined;
      throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 });
  }
}

/**
 * Dispatch per line WITHOUT awaiting in the read loop.
 *
 * `for await (const line of readline)` looks tidier and loses replies: with the
 * input piped, stdin reaches EOF while the first tool call is still awaiting a
 * fetch, the process is considered done, and every request after it is dropped
 * silently — measured here, requests 3 and 4 of 4 never answered. Handling each
 * line as it arrives drains stdin immediately and lets replies land as they
 * resolve, which JSON-RPC allows: responses are matched by id, not by order.
 *
 * `inFlight` is what keeps the process alive to the last reply. Without it a
 * server reading a piped batch exits on EOF with work still pending, which is
 * exactly the bug above wearing a different hat.
 */
const inFlight = new Set<Promise<void>>();
let stdinClosed = false;

function dispatch(line: string): void {
  const trimmed = line.trim();
  if (!trimmed) return;
  let request: any;
  try {
    request = JSON.parse(trimmed);
  } catch {
    send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const hasId = request.id !== undefined && request.id !== null;
  const work = handle(request)
    .then((result) => {
      if (hasId) send({ jsonrpc: '2.0', id: request.id, result: result ?? {} });
    })
    .catch((cause: any) => {
      if (hasId) {
        send({
          jsonrpc: '2.0',
          id: request.id,
          error: {
            code: typeof cause?.code === 'number' ? cause.code : -32603,
            message: String(cause?.message ?? cause),
          },
        });
      }
    })
    .finally(() => {
      inFlight.delete(work);
      if (stdinClosed && inFlight.size === 0) process.exit(0);
    });
  inFlight.add(work);
}

const lines = createInterface({ input: process.stdin });
lines.on('line', dispatch);
lines.on('close', () => {
  stdinClosed = true;
  if (inFlight.size === 0) process.exit(0);
});
