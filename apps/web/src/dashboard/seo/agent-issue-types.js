/**
 * AGENT READINESS — the words for the crawler's agent-readiness findings
 * [removed when published: a note that named a real site or a private business detail]
 * and spread into the same registry, so `describeIssue` answers for them.
 *
 * Kept in their own file because the SEO folder keeps every file under 500
 * lines (tests/seo-layout-guard.test.ts), and audit-map.js was at 471.
 *
 * What an AI assistant can do with the site. Every one of these fires only
 * where the site has ALREADY published the thing and it is broken; a site
 * that has not adopted a standard gets no row here. None of them counts in
 * the site score (the crawler's `ai-access` category).
 *
 * The crawler's S37 findings (agent tools as the browser holds them, and the
 * accessibility tree) keep their words in webmcp-browser-issue-types.js and
 * join this table at its end: audit-map.js is at its 500-line ceiling, so the
 * registry reaches them through here.
 */
import { WEBMCP_BROWSER_ISSUE_TYPES } from './webmcp-browser-issue-types';

export const AGENT_ISSUE_TYPES = {
  // The three declarative-tool findings the crawler has raised since its S16,
  // written here with the rest of their section.
  'webmcp-tool-without-name': {
    severity: 'critical',
    title: 'A form is marked as a tool for AI assistants but has no name',
    explanation:
      'This page describes a form as a tool an AI assistant can use, and gives it no name. The browser registers a tool only when it has both a name and a description, so no assistant ever sees this one.',
    howToFix: 'Give the form a short, stable tool name, for example search_catalogue.',
  },
  'webmcp-tool-without-description': {
    severity: 'critical',
    title: 'A tool for AI assistants has a name but no description',
    explanation:
      'This page names a form as an assistant tool and does not say what it does. An assistant reads the description to decide which tool to use, and the browser registers no tool without one.',
    howToFix: 'Say what the form does and what it needs, in one sentence, as the tool description.',
  },
  'webmcp-tool-without-submit': {
    severity: 'warning',
    title: 'A tool for AI assistants has no way to be submitted',
    explanation:
      'This form is marked as an assistant tool and has no submit button, and it is not set to submit itself. When an assistant fills it in, the browser has nothing to press, so the tool fails.',
    howToFix: 'Add a submit button to the form, or set it to submit itself if that is safe for what it does.',
  },
  // Checked against Chromium 151.0.7922.34 with WebMCP switched on (crawler
  // S37's probe, 2026-10-02): a form named "Search flights" was still listed
  // as a tool; a tool registered from script under a name with a space was
  // refused ("Invalid tool name"). The words claim no more than that.
  'webmcp-tool-name-invalid': {
    severity: 'critical',
    title: 'A tool for AI assistants has characters in its name that Chrome may refuse',
    explanation:
      'This page marks a form as a tool an AI assistant can use, and gives it a name with a character outside the tool-name rule (letters, numbers, underscores, dots and hyphens), such as a space. Chrome 151 still lists the form as a tool, but refuses that same name from a tool a script registers, so the browser does not accept the name everywhere.',
    howToFix:
      'Use only letters, numbers, underscores, dots and hyphens in the tool name, for example search_flights instead of "Search flights".',
  },
  'webmcp-tool-name-duplicate': {
    severity: 'critical',
    title: 'Two tools for AI assistants on one page share a name',
    explanation:
      'Two forms on this page are marked as assistant tools under the same name. The browser keeps the first and quietly drops the second, so an assistant can only ever reach one of them.',
    howToFix: 'Give each tool form its own name.',
  },
  'webmcp-param-without-name': {
    severity: 'warning',
    title: 'A tool for AI assistants has a field they cannot fill',
    explanation:
      'A field inside a form marked as an assistant tool has no name, and the browser builds the tool from field names. The field is left out, so an assistant using the tool can never fill it in.',
    howToFix: 'Give the field a name attribute, or switch it off if it is not part of the tool.',
  },
  'webmcp-required-param-without-name': {
    severity: 'critical',
    title: 'A tool for AI assistants has a required field they cannot fill',
    explanation:
      'A required field inside a form marked as an assistant tool has no name, so the browser leaves it out of the tool. An assistant can never fill it in, and so can never complete the form.',
    howToFix: 'Give the required field a name attribute.',
  },
  'webmcp-param-without-description': {
    severity: 'warning',
    title: 'A tool for AI assistants has a field with no label or description',
    explanation:
      'An assistant decides what to put in a field from its label or its description. This field in a tool form has neither, so the assistant has to guess what it is for.',
    howToFix: 'Add a visible label for the field, or a short description of what it expects.',
  },
  'webmcp-tool-name-over-budget': {
    severity: 'info',
    title: 'A tool for AI assistants has a longer name than advised',
    explanation:
      'Chrome recommends keeping a tool name to 30 characters or fewer. Long names take up an assistant’s attention and are harder to tell apart.',
    howToFix: 'Shorten the tool name.',
  },
  'webmcp-tool-description-over-budget': {
    severity: 'info',
    title: 'A tool for AI assistants has a longer description than advised',
    explanation:
      'Chrome recommends keeping a tool description to 500 characters or fewer. The description is what an assistant reads to choose a tool, and a long one is harder to choose by.',
    howToFix: 'Say what the tool does and what it needs in fewer words.',
  },
  'webmcp-param-description-over-budget': {
    severity: 'info',
    title: 'A tool for AI assistants has a field description longer than advised',
    explanation:
      'Chrome recommends keeping each field description in a tool to 150 characters or fewer.',
    howToFix: 'Shorten the field’s description.',
  },
  'webmcp-tool-asks-for-password': {
    severity: 'warning',
    title: 'A tool for AI assistants asks for a password',
    explanation:
      'A form marked as an assistant tool includes a password field. The browser turns it into an ordinary text field that an assistant is asked to fill in, which puts a password in front of software the visitor may not want to give it to.',
    howToFix: 'Take the password field out of the tool, or stop marking this form as a tool.',
  },
  'webmcp-tool-hidden-param': {
    severity: 'warning',
    title: 'A tool lets AI assistants set a value the visitor never sees',
    explanation:
      'A hidden field in a tool form has a description, which makes it part of the tool. An assistant can then set a value the visitor never sees, such as a price, an account number or a role.',
    howToFix: 'Remove the description from the hidden field, or set the value on your server where nobody can choose it.',
  },
  'webmcp-autosubmit-consequential': {
    severity: 'warning',
    title: 'A tool for AI assistants sends itself and looks like a payment, order, booking or deletion',
    explanation:
      'This tool form is set to submit as soon as an assistant fills it in, and its name or address reads like a payment, an order, a booking, a deletion or a subscription. The match is on words, so check it: if the form really does commit the visitor to something, they should confirm it themselves.',
    howToFix: 'Remove the auto-submit setting from forms that pay, order, book, delete or subscribe.',
  },
  'webmcp-tool-without-parameters': {
    severity: 'info',
    title: 'A tool for AI assistants has nothing to fill in',
    explanation:
      'This tool form has no fields an assistant can fill in once disabled and read-only ones are left out. That is fine if the tool really takes no input; if its fields are added later by script, an assistant reading the page sees an empty tool.',
    howToFix: 'Check the form has the fields you expect in the page as it is first sent.',
  },
  'webmcp-trial-token-invalid': {
    severity: 'critical',
    title: 'Chrome’s trial key for your tools for AI assistants does not work (origin trial token)',
    explanation:
      'Chrome only shows a page’s assistant tools when the page carries a valid trial token for them. This page has tools and a token that has expired, belongs to another site, or is for another feature, so visitors using Chrome see no tools.',
    howToFix: 'Register this site for the WebMCP trial and replace the token on the page.',
  },
  'webmcp-trial-token-expiring': {
    severity: 'warning',
    title: 'Chrome’s trial key for your tools for AI assistants runs out soon (origin trial token)',
    explanation:
      'The trial token that turns this page’s assistant tools on in Chrome, or the trial itself, ends within 30 days. After that, visitors using Chrome see no tools.',
    howToFix: 'Renew the token if the trial is extended, and plan for the tools going quiet if it is not.',
  },
  'webmcp-tools-disabled-by-policy': {
    severity: 'critical',
    title: 'Your server switches off this page’s tools for AI assistants (Permissions-Policy header)',
    explanation:
      'This page marks forms as assistant tools, and the server sends a header (Permissions-Policy) that turns tools off for the page. The browser registers none of them.',
    howToFix: 'Allow tools on this page in the Permissions-Policy header, or stop marking its forms as tools.',
  },
  'webmcp-tools-disabled-by-origin-cluster': {
    severity: 'critical',
    title: 'Your server switches off this page’s tools for AI assistants (Origin-Agent-Cluster header)',
    explanation:
      'This page marks forms as assistant tools, and the server sends Origin-Agent-Cluster: ?0. Chrome turns tools off for any page sent with that header.',
    howToFix: 'Remove the Origin-Agent-Cluster: ?0 header, or stop marking this page’s forms as tools.',
  },
  'webmcp-tools-on-insecure-page': {
    severity: 'critical',
    title: 'Tools for AI assistants on a page that is not secure',
    explanation:
      'Assistant tools only work on secure (https) pages. This page has tools and is served over plain http, so the browser registers none of them.',
    howToFix: 'Serve the page over https.',
  },
  'webmcp-tool-form-sandboxed': {
    severity: 'warning',
    title: 'Tool forms for AI assistants sit where the browser ignores them',
    explanation:
      'The tool forms are inside a sandboxed page or frame that does not allow scripts, and Chrome registers no tools there.',
    howToFix: 'Allow scripts in that sandbox, or move the tool forms out of it.',
  },
  'agent-action-markup-malformed': {
    severity: 'info',
    title: 'Site search box details for search results do not match up (structured data)',
    explanation:
      'The structured data describes an action, usually a site search, whose address template and input do not match. No assistant is known to read this markup today, so this is housekeeping rather than a lost visitor.',
    howToFix: 'Make the input name match the placeholder in the address template, or remove the action.',
  },
  'label-not-associated': {
    severity: 'info',
    title: 'A label is not attached to any field',
    explanation:
      'A label on this page is not connected to a field, so screen readers and AI assistants that read the page structure cannot tell which field it describes.',
    howToFix: 'Connect the label to its field with a for attribute, or put the field inside the label.',
  },
  'llms-txt-server-error': {
    severity: 'critical',
    title: 'The llms.txt address returns a server error',
    explanation:
      'The server answers the address /llms.txt with an error. Chrome’s Lighthouse check for AI agents fails a site for this, whether or not it means to publish the file.',
    howToFix: 'Serve the file at that address, or answer it with a plain "not found".',
  },
  'llms-txt-invalid': {
    severity: 'info',
    title: 'llms.txt is missing what it should contain',
    explanation:
      'The site publishes an llms.txt, and it is missing a title line, a link, or enough text — the three things Chrome’s Lighthouse checks for. Search engines do not use this file; some AI tools read it.',
    howToFix: 'Start the file with a "# Site name" line and add at least one link to a page you want AI tools to read.',
  },
  'markdown-negotiation-without-vary': {
    severity: 'critical',
    title: 'Markdown is served without telling caches',
    explanation:
      'When an AI tool asks this page for markdown, the server sends markdown, but does not say the answer depends on what was asked for (the Vary: Accept header). A shared cache can then show the markdown to people in their browsers, or the web page to AI tools.',
    howToFix: 'Add Vary: Accept to every response from this address.',
  },
  'a2a-agent-card-invalid': {
    severity: 'warning',
    title: 'The site’s agent card is out of date or incomplete',
    explanation:
      'The site publishes an agent card describing an AI agent other agents can talk to, and the card is missing required parts, still uses the older format, or points at an address that is not public https. Agents that read it may not be able to reach yours.',
    howToFix: 'Update the card at /.well-known/agent-card.json to the current A2A format; the report lists what is missing.',
  },
  'mcp-ai-catalog-invalid': {
    severity: 'warning',
    title: 'The site’s AI catalog is not valid',
    explanation:
      'The site publishes a catalog of its AI services at /.well-known/ai-catalog.json, and the catalog is incomplete or has an entry that is both a link and inline data.',
    howToFix: 'Fix the catalog entries the report lists.',
  },
  'mcp-server-card-invalid': {
    severity: 'warning',
    title: 'An AI server the site advertises has an invalid card',
    explanation:
      'The site’s AI catalog points at a card describing one of its AI tool servers, and the card is missing its name or version, uses a name in the wrong form, points at an address that is not https, or cannot be read from other sites.',
    howToFix: 'Fix the card as the report describes.',
  },
  'api-catalog-invalid': {
    severity: 'warning',
    title: 'The site’s API catalog is not in the expected format',
    explanation:
      'The site publishes a list of its APIs at /.well-known/api-catalog, and the list is not in the standard format tools expect, so they may not find the APIs in it.',
    howToFix: 'Publish the list in the standard linkset format; the report lists what is wrong.',
  },
  'ucp-profile-invalid': {
    severity: 'warning',
    title: 'The site’s shopping profile for AI agents is incomplete',
    explanation:
      'The site publishes a profile that lets AI shopping agents buy from it, and the profile is missing a required part, names a service in the wrong form, points at an address that is not https, or exposes a private key.',
    howToFix: 'Fix the profile at /.well-known/ucp as the report describes. A private key in it should be replaced straight away.',
  },
  'ai-preferences-conflict': {
    severity: 'warning',
    title: 'Your site’s rules for bots contradict each other on AI use (robots.txt)',
    explanation:
      'robots.txt states the site’s preference for how AI may use its content in two ways, and the two disagree about the same use — training, or search. A tool that reads one gets a different answer from a tool that reads the other.',
    howToFix: 'Make the two lines agree.',
  },
  'content-signal-header-contradicts-robots': {
    severity: 'warning',
    title: 'Your server sends AI-use settings that contradict your rules for bots (robots.txt)',
    explanation:
      'robots.txt states how AI may use the site’s content, and a response from the site sends a header saying something different for the same use. Some content delivery networks add a permissive header when the site sends none, which is the usual cause.',
    howToFix: 'Send the header yourself with the same values robots.txt states.',
  },
  // Crawler S37: see the note at the top.
  ...WEBMCP_BROWSER_ISSUE_TYPES,
};
