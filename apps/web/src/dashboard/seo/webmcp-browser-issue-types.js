/**
 * AGENT TOOLS, AS THE BROWSER HOLDS THEM — the words for the crawler's S37
 * [removed when published: a note that named a real site or a private business detail]
 * spread at its end (agent-issue-types.js), so they reach audit-map.js's
 * registry with it and `describeIssue` answers for them.
 *
 * Kept in their own file because the SEO folder keeps every file under 500
 * lines (tests/seo-layout-guard.test.ts), and agent-issue-types.js holds S36's
 * thirty. S36 read the page the server sends; these are read from what a
 * browser holds once it has loaded the page — the agent tools it registered
 * and the accessibility tree — so the crawler raises them only on pages its
 * render loaded. It never runs a tool: every one of these is about what an
 * assistant reads before it chooses one.
 *
 * None of them counts in the site score (the crawler's `ai-access` category).
 */
export const WEBMCP_BROWSER_ISSUE_TYPES = {
  'webmcp-too-many-tools': {
    severity: 'info',
    title: 'The page offers AI assistants more than 40 tools',
    explanation:
      'Once loaded, this page offers AI assistants more than 40 tools. Chrome’s Lighthouse warns above 40: every tool costs an assistant attention and time, and the more there are, the likelier it picks the wrong one.',
    howToFix: 'Offer only the tools this page is for, and move the rest to the pages they belong on.',
  },
  'webmcp-declarative-tool-not-registered': {
    severity: 'critical',
    title: 'A form meant as a tool for AI assistants never becomes one',
    explanation:
      'The page marks a form as a tool an AI assistant can use, with a valid name and a description, and once the page had loaded the browser’s list of tools did not include it as a form. Usually a tool added by a script took its name first, or a script removed the form. No assistant ever sees the form as a tool.',
    howToFix: 'Give the script’s tool a different name, or keep the form on the page.',
  },
  'webmcp-tool-registered-by-third-party': {
    severity: 'warning',
    title: 'Code from another website adds a tool for AI assistants that can act',
    explanation:
      'A script the page loads from a different website adds a tool AI assistants can use on your page, and the tool is not marked as only reading information. If that website is your own, such as a separate address you serve images and scripts from, this does not apply. Otherwise an assistant could use the tool to act for your visitors under your site’s name. This is matched on the script’s address, not on who runs it.',
    howToFix:
      'Check that the script is meant to do this. If it is not, remove the script or switch the feature off in its own settings.',
  },
  'webmcp-script-tool-name-over-budget': {
    severity: 'info',
    title: 'A tool for AI assistants has a longer name than advised',
    explanation:
      'A tool the page adds with a script has a name longer than the 30 characters Chrome recommends. Long names take up an assistant’s attention and are harder to tell apart.',
    howToFix: 'Shorten the tool’s name.',
  },
  'webmcp-script-tool-description-over-budget': {
    severity: 'info',
    title: 'A tool for AI assistants has a longer description than advised',
    explanation:
      'A tool the page adds with a script has a description longer than the 500 characters Chrome recommends.',
    howToFix: 'Say what the tool does and what it needs in fewer words.',
  },
  'webmcp-script-tool-schema-not-object': {
    severity: 'warning',
    title: 'A tool for AI assistants describes what it needs the wrong way',
    explanation:
      'A tool the page adds with a script describes its input without saying it is a set of named values. The standard AI assistants use for tools requires that, and the browser hands a tool its input as a set of named values, so the description misleads an assistant built to the standard. A tool that takes no input at all is not reported.',
    howToFix: 'Describe the tool’s input as an object whose properties are the values it takes.',
  },
  'webmcp-script-tool-schema-invalid': {
    severity: 'warning',
    title: 'A tool for AI assistants asks for things that cannot all be true',
    explanation:
      'A tool the page adds with a script describes its input in a way that cannot all be true: for example it requires a value it never defines, or a value has a type that does not exist. An assistant cannot satisfy it.',
    howToFix: 'Correct the tool’s input description so every required value is defined.',
  },
  'webmcp-script-tool-param-without-description': {
    severity: 'warning',
    title: 'A tool for AI assistants has a value with no description',
    explanation:
      'A tool the page adds with a script takes a value with no description. An assistant decides what to pass from that description, so here it is guessing from the name alone.',
    howToFix: 'Add a one-line description to every value the tool takes.',
  },
  'webmcp-script-tool-param-over-budget': {
    severity: 'info',
    title: 'A tool for AI assistants describes a value at more length than advised',
    explanation:
      'A value a tool takes has a name longer than the 30 characters Chrome recommends, or a description longer than 150.',
    howToFix: 'Shorten the value’s name or description.',
  },
  'webmcp-script-tool-opaque-enum': {
    severity: 'info',
    title: 'A tool asks AI assistants to choose between unexplained codes',
    explanation:
      'A tool offers a fixed list of choices that are numbers or codes, with no word for what each one means, so an assistant cannot tell what it is choosing. This is read off the values themselves, not their meaning.',
    howToFix: 'Use words as the choices, such as express and standard, or give each choice a title.',
  },
  'webmcp-script-tool-negative-description': {
    severity: 'info',
    title: 'A tool for AI assistants is described by what not to do',
    explanation:
      'A tool’s description opens with, or contains, an instruction such as “do not use this”. Chrome recommends descriptions that say what a tool does and when to use it. This is matched on the wording.',
    howToFix: 'Rewrite the description to say what the tool does and when it is the right one.',
  },
  'webmcp-tool-injection-markers': {
    severity: 'critical',
    title: 'A tool’s text gives orders to AI assistants',
    explanation:
      'A tool’s name, description or input description contains wording used to take over an AI assistant: telling it to ignore its previous instructions, naming its system prompt, tags such as [SYSTEM] or <important>, or telling it to keep something from the person it is helping. Whoever wrote it, an assistant reading the tool reads it too.',
    howToFix:
      'If your site wrote it, remove it. If it did not, find which script adds the tool and remove that script.',
  },
  'webmcp-consequential-tool-without-hint': {
    severity: 'warning',
    title: 'A payment, order or booking tool for AI assistants is not marked as committing the visitor',
    explanation:
      'A tool reads as a payment, an order, a booking, a deletion or a subscription, and it is not marked as one that commits the visitor. With that mark an assistant can ask the visitor to confirm first. This is matched on the tool’s name, not on what it does.',
    howToFix: 'Mark the tool as consequential when you register it.',
  },
  'webmcp-tool-read-only-mutating-name': {
    severity: 'warning',
    title: 'A read-only tool for AI assistants is named for changing something',
    explanation:
      'A tool is marked as only reading information, which tells an assistant it may use it without asking, and its name starts with a word for changing something, such as remove, add or send. One of the two is wrong. This is matched on the name.',
    howToFix: 'If the tool changes anything, take the read-only mark off. If it does not, rename it.',
  },
  'webmcp-tool-untrusted-content-without-hint': {
    severity: 'info',
    title: 'A tool for AI assistants seems to return reviews or messages and is not marked as such',
    explanation:
      'A tool reads as returning reviews, comments, messages, email or pages from the web, and is not marked as returning content the site does not control. Text a stranger wrote can carry instructions to the assistant that reads it; the mark tells the assistant to treat it as information only. This is matched on the name.',
    howToFix: 'Mark the tool as returning untrusted content when you register it.',
  },
  'webmcp-tool-asks-for-sensitive-data': {
    severity: 'warning',
    title: 'A tool for AI assistants asks for sensitive personal details',
    explanation:
      'A tool takes a value named for a password, a card number or security code, a passport or national id, a date of birth, an exact location, income, religion or ethnicity. Tools that ask for more than they need can draw personal details out through the assistant. This is matched on the names of the values.',
    howToFix: 'Ask only for what the tool needs to do its job.',
  },
  'agent-accessibility-tree': {
    severity: 'warning',
    title: 'The page fails Lighthouse’s accessibility check for AI agents',
    explanation:
      'Chrome’s Lighthouse checks 33 things an AI agent relies on when it reads a page’s structure — names for buttons, links, fields and drop-downs, roles that make sense, labels, lists and tables built correctly — and fails a page on any one of them. This page fails at least one.',
    howToFix:
      'Give every button, link, field and drop-down a name, use roles only as the standard defines them, label every field, and build lists and tables the standard way.',
  },
};

/**
 * Their copy-table classes, as `[Impact class, check kind]` — spread into
 * WRITTEN through pillar-rows.js. A FACT is read off the browser's tool list
 * or the accessibility tree; a THRESHOLD is Chrome's or Lighthouse's number;
 * a JUDGEMENT matches words or an address, not behaviour or ownership.
 * The instruction markers are a fact about the text: the wording is there.
 */
export const WEBMCP_BROWSER_WRITTEN = {
  'webmcp-too-many-tools': ['hygiene', 'threshold'],
  'webmcp-declarative-tool-not-registered': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  // Whose site the script's address is cannot be read off it: a site's own
  // asset domain is "another website" too. Held back as a judgement.
  'webmcp-tool-registered-by-third-party': ['hurts-ranking-ctr-or-agent-use', 'judgement'],
  'webmcp-script-tool-name-over-budget': ['hygiene', 'threshold'],
  'webmcp-script-tool-description-over-budget': ['hygiene', 'threshold'],
  'webmcp-script-tool-schema-not-object': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-script-tool-schema-invalid': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-script-tool-param-without-description': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-script-tool-param-over-budget': ['hygiene', 'threshold'],
  'webmcp-script-tool-opaque-enum': ['hurts-ranking-ctr-or-agent-use', 'judgement'],
  'webmcp-script-tool-negative-description': ['hygiene', 'judgement'],
  'webmcp-tool-injection-markers': ['hurts-ranking-ctr-or-agent-use', 'fact'],
  'webmcp-consequential-tool-without-hint': ['hurts-ranking-ctr-or-agent-use', 'judgement'],
  'webmcp-tool-read-only-mutating-name': ['hurts-ranking-ctr-or-agent-use', 'judgement'],
  'webmcp-tool-untrusted-content-without-hint': ['hurts-ranking-ctr-or-agent-use', 'judgement'],
  'webmcp-tool-asks-for-sensitive-data': ['hurts-ranking-ctr-or-agent-use', 'judgement'],
  'agent-accessibility-tree': ['hurts-ranking-ctr-or-agent-use', 'fact'],
};
