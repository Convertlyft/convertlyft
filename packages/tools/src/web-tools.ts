import { PRICING } from '../../db/src/owner-words';
import { NO_ARGS, type ToolSpec } from './spec';

/**
 * THE TOOLS A TAB REGISTERS — WebMCP's half of the registry (docs/DESIGN.md
 * §10d.4 and §10d.5).
 *
 * WHY THEY ARE NOT THE `cvl_*` TWENTY-ONE. The server door answers an agent
 * that is NOT in the browser: it authenticates a personal access token, names
 * its workspace in a URL, and can be called with no tab open. These answer an
 * agent sitting in the tab the owner is looking at, borrowing the session they
 * are already signed in with, able to change what is on screen. Same product,
 * two audiences, and §10d.3 is explicit that both exist on purpose.
 *
 * EVERY ONE IS A THIN WRAPPER OVER A FUNCTION THE UI ALREADY CALLS. That is
 * the §10d.6 law and it is what makes the degrade case free: with no WebMCP in
 * the browser, nothing here registers, every button still works, and no
 * capability is missing — because no capability is reachable only from here.
 *
 * `room` SAYS WHO MAY REGISTER IT, and `'*'` means any room that can answer it
 * — Analytics has a date range and Settings does not, so Settings simply never
 * offers `convertlyft-set-range`. The field is a permission, not a promise that
 * every room registers every starred tool. What IS promised is the converse: a
 * room may not register a name this file does not carry, which is what stops a
 * room inventing a tool with a description nobody reviewed.
 *
 * THE `site:` ROOMS ARE THE MARKETING SITE. They are declared here and built by
 * the marketing lane through `apps/web-w7/lib/webmcp/site.ts`, which registers
 * only the ones it is handed an executor for. A declared tool with no executor
 * never reaches a browser, so this list cannot advertise a page that does not
 * exist yet.
 */

/** No tool here reads a workspace scope: the session cookie already decided
 *  what this browser may see, and a second vocabulary in the tab would be a
 *  second answer to a question the server already answered. */
const SESSION: readonly [] = [];

export const WEB_TOOL_SPECS: readonly ToolSpec[] = [
  {
    name: 'convertlyft-read-room',
    title: 'What this room is showing',
    description:
      'The reading on screen right now — the room, its one-sentence result, the window it covers, and the figures behind it. Exactly what a person is looking at, in the same words, with the same limits stated. Nothing is fetched that the page has not already read.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: '*',
    untrustedContent: true,
  },
  {
    name: 'convertlyft-list-rooms',
    title: 'The rooms in this dashboard',
    description:
      'Every room this dashboard has, grouped the way the navigation groups them, with the path each one lives at. Call it to find where a question is answered before opening anything.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: '*',
  },
  {
    name: 'convertlyft-queued-changes',
    title: 'What is waiting for a press in this tab',
    description:
      'The changes and spends queued in this tab and not applied. Every write and every spend ends up here rather than happening, so this is how to read back what was proposed. Nothing here has taken effect.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: '*',
    untrustedContent: true,
  },
  {
    name: 'convertlyft-open-room',
    title: 'Open a room',
    description:
      'Navigate this tab to another room of the dashboard. Changes nothing but which page is on screen, and carries the workspace and date range across so the next room reads the same window.',
    inputSchema: {
      type: 'object',
      properties: {
        room: {
          type: 'string',
          description:
            'The room slug, as convertlyft-list-rooms reports it — "funnels", "analytics", "seo". Empty string opens Home.',
        },
      },
      required: ['room'],
    },
    class: 'view',
    surfaces: ['web'],
    scopes: SESSION,
    room: '*',
  },
  {
    name: 'convertlyft-set-range',
    title: 'Change the date range',
    description:
      'Set the window this room reads, as two plain dates. Changes only what is on screen — the same thing the range control does. Rooms whose answer has no time range do not offer this.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'First day to count, as YYYY-MM-DD.' },
        to: { type: 'string', description: 'Last day to count, as YYYY-MM-DD.' },
      },
      required: ['from', 'to'],
    },
    class: 'view',
    surfaces: ['web'],
    scopes: SESSION,
    room: '*',
  },
  {
    name: 'convertlyft-funnel-leak',
    title: 'The biggest drop-off',
    description:
      'The step of the funnel on screen that loses the most people, with how many arrived, how many went on, and over which window. Reads what the room already loaded; it names the leak and does not claim a cause.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'funnels',
    untrustedContent: true,
  },
  {
    name: 'convertlyft-create-funnel',
    title: 'Propose a funnel',
    description:
      'Queue a new named funnel for the owner to approve. It does NOT create anything: it returns a proposal that appears in the app for a person to press. Steps are event keys, optionally narrowed by a path fragment.',
    inputSchema: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'What to call it, in the owner language.' },
        steps: {
          type: 'array',
          description: 'The steps in order. At least two.',
          items: {
            type: 'object',
            properties: {
              event: { type: 'string', description: 'The event key, as the funnels room lists it.' },
              path: {
                type: 'string',
                description: 'Optional path fragment the event must have happened on.',
              },
            },
            required: ['event'],
          },
        },
      },
      required: ['name', 'steps'],
    },
    class: 'write',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'funnels',
  },
  {
    name: 'convertlyft-set-alert',
    title: 'Propose an alert change',
    description:
      'Queue turning one alert on or off for the owner to approve. It does NOT change the rule: it returns a proposal that waits for a person to press it. An alert subscribes to a to-do the daily email already makes; it measures nothing of its own.',
    inputSchema: {
      type: 'object',
      properties: {
        rule: { type: 'string', description: 'The rule id, as the alerts room lists it.' },
        enabled: { type: 'boolean', description: 'True to watch it, false to stop watching.' },
      },
      required: ['rule', 'enabled'],
    },
    class: 'write',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'alerts',
  },
  {
    name: 'convertlyft-connect-source',
    title: 'Propose connecting an account',
    description:
      'Queue connecting a third-party account — Search Console or Business Profile. It does NOT connect anything and cannot: the consent screen is on the provider side and only a person can sign in there. This returns a proposal that puts the owner in front of that screen.',
    inputSchema: {
      type: 'object',
      properties: {
        provider: {
          type: 'string',
          description: 'The provider key, as the connections room lists it.',
        },
      },
      required: ['provider'],
    },
    class: 'write',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'connections',
  },
  {
    name: 'convertlyft-request-heatmap',
    title: 'Propose photographing a page',
    description:
      'Queue a request to capture this page on the next run, so its heatmap has a picture behind it. It does NOT capture anything now; it returns a proposal for a person to press.',
    inputSchema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'The page path, as the heatmaps room lists it.' },
      },
      required: ['path'],
    },
    class: 'write',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'heatmaps',
  },
  {
    name: 'convertlyft-track-finding',
    title: 'Propose putting a to-do on the board',
    description:
      'Queue moving one to-do onto the board, or to another state on it. It does NOT move anything: it returns a proposal for a person to press. Read the board first — a to-do already on it does not need raising again.',
    inputSchema: {
      type: 'object',
      properties: {
        ref: { type: 'string', description: 'The to-do reference, as the tasks room lists it.' },
        status: { type: 'string', description: 'The state to move it to, as the room offers it.' },
      },
      required: ['ref', 'status'],
    },
    class: 'write',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'tasks',
  },
  {
    name: 'convertlyft-run-site-audit',
    title: 'Propose a site audit',
    description:
      'Queue a technical crawl of this site. It counts toward the plan’s “' + PRICING.pagesScanned + '”, so it never runs on its own: it waits for a person to press it.',
    inputSchema: NO_ARGS,
    class: 'spend',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'seo',
  },
  {
    name: 'convertlyft-ask',
    title: 'Propose a question to the agent',
    description:
      'Queue one question for the workspace agent — the same turn a person gets, where every figure is a citation from a stored reading and an ungrounded answer is refused rather than invented. A turn SPENDS against the workspace ceiling, so it is queued with its price rather than run.',
    inputSchema: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'The question, in plain English.' },
      },
      required: ['question'],
    },
    class: 'spend',
    surfaces: ['web'],
    scopes: SESSION,
    room: '*',
  },

  /* ---------------------------------------------------------------------- *
   * THE MARKETING SITE (§10d.5). No tool here may create an account, take
   * payment, or submit anything on a visitor's behalf — and none of them can:
   * every one is a read of copy or of the demo workspace that is already on
   * the page. Discovery is per-tab, so this is not an SEO mechanism and must
   * never be sold as one.
   * ---------------------------------------------------------------------- */
  {
    name: 'convertlyft-demo-drive',
    title: 'Drive the live demo',
    description:
      'Change what the demo on this page is showing — its date range, which funnel is open, or which role tour is running. It drives the same demo a visitor clicks, on the seeded demo workspace, and touches nothing belonging to anybody real.',
    inputSchema: {
      type: 'object',
      properties: {
        range: { type: 'string', description: 'A range the demo offers, as it labels them.' },
        funnel: { type: 'string', description: 'A funnel the demo offers, by name.' },
        tour: { type: 'string', description: 'A role tour the demo offers, by name.' },
      },
    },
    class: 'view',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'site:home',
  },
  {
    name: 'convertlyft-demo-finding',
    title: 'What the demo is showing right now',
    description:
      'The to-do the live demo currently names, in the words on screen, with the window it covers. It is a real reading of a seeded demo workspace, and it says so.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'site:home',
  },
  {
    name: 'convertlyft-plan-for-visits',
    title: 'Which plan fits a site this size',
    description:
      'Which published plan covers a given number of monthly visits, quoted from the published pricing table on this page and nothing else. It quotes no figure the table does not carry, and it cannot buy anything.',
    inputSchema: {
      type: 'object',
      properties: {
        monthly_visits: {
          type: 'number',
          description: 'Roughly how many visits the site gets in a month.',
        },
      },
      required: ['monthly_visits'],
    },
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'site:pricing',
  },
  {
    name: 'convertlyft-audit-explains',
    title: 'What a site audit covers',
    description:
      'What the audit looks at and what it reports, from the copy on this page. The audit itself needs an account, and this tool cannot create one — it can only say what signing up would get you.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'site:site-audit',
  },
  {
    name: 'convertlyft-tool-catalogue',
    title: 'The machine surface',
    description:
      'The tools the server door publishes, the scopes each one needs, the OAuth connect URL, and where llms.txt lives. This is the catalogue for an agent that is NOT in a browser tab.',
    inputSchema: NO_ARGS,
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'site:developers',
  },
  {
    name: 'convertlyft-capability',
    title: 'What one capability does',
    description:
      'What a named capability of the product does, from the same copy a person reads on its page. No claim beyond what is written there.',
    inputSchema: {
      type: 'object',
      properties: {
        capability: {
          type: 'string',
          description: 'Which one — "analytics", "seo", "ask".',
        },
      },
      required: ['capability'],
    },
    class: 'read',
    surfaces: ['web'],
    scopes: SESSION,
    room: 'site:capability',
  },
];

/**
 * The spec of a BROWSER tool, or a throw — `spec()` (registry.ts) over this list only. The dashboard
 * looks its tools up here, so the browser bundle carries the web tools and none of the server door's
 * specs (their descriptions are about 15 KB brotli the tab never shows, on the
 * Dashboard entry chunk).
 */
export function webSpec(name: string): ToolSpec {
  const found = WEB_TOOL_SPECS.find((s) => s.name === name);
  if (found === undefined) {
    throw new Error(`No tool spec named ${name}. Tool definitions live in packages/tools — a door may not invent one.`);
  }
  return found;
}
