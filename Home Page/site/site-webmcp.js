/*
 * THE MARKETING SITE'S SCRIPT TOOLS (SEO room rebuild S20, 2026-10-07).
 *
 * READ-ONLY WebMCP tools an assistant in Chrome can call on convertlyft.example, beside
 * the declarative tool forms (/seo-audit, /agent-readiness, /webmcp, /start):
 *   read_convertlyft_api_index  — the public API and MCP endpoints, from /llms-full.txt
 *   list_convertlyft_free_tools — the free tools on this site and where each lives
 *   get_convertlyft_pricing     — the steps /pricing publishes (its v2-ladder block, built from pricing-v2.ts)
 *   get_mcp_connect_steps       — the app's Connect your AI steps at the bare address (CONNECT, pinned to
 *                                 connect-your-ai.js APP_TABS by scripts/tests/site-webmcp.test.ts)
 *   search_convertlyft_docs     — the sections of /llms-full.txt that mention the words asked for
 * None starts anything or changes anything: a scan or a sign-up still starts only
 * when a person presses its button. Same registration shape as the dashboard's adapter
 * (apps/web/src/dashboard/internals/webmcp/adapter.js): `document.modelContext`,
 * secure context only, exposed to our own origins, after the origin-trial token
 * (/webmcp-trial.js, loaded before this file) is on the page.
 */
(function () {
  var EXPOSED_TO = ['https://convertlyft.example', 'https://www.convertlyft.example', 'https://staging.convertlyft.example', 'https://mcp.convertlyft.example'];
  var FREE_TOOLS = [
    { name: 'Free SEO audit', path: '/seo-audit', what: 'A real crawl of up to 25 pages of one website: the homepage audited in full, robots.txt and the sitemap read, problems in its own markup, and what the scan could not check. No account to start.' },
    { name: 'AI agent readiness check', path: '/agent-readiness', what: 'A crawl that reads robots.txt for each AI agent, llms.txt and agent files, and the WebMCP tool forms in the HTML; gives a level from L0 to L3 on the free scan (L4 needs pages loaded in a browser, which an account crawl does). No account to start.' },
    { name: 'WebMCP checker', path: '/webmcp', what: 'A crawl that finds the WebMCP tool forms in the HTML of one website and what is wrong with them, with a plain-English guide to adding WebMCP tools. No account to start.' },
  ];
  var text = function (s) { return { content: [{ type: 'text', text: s }] }; };
  // The app's Connect your AI tabs (connect-your-ai.js APP_TABS) at the bare address; a test keeps them equal.
  var CONNECT = [{"id":"claude","label":"Claude","copy":"https://mcp.convertlyft.example/mcp","steps":["In Claude, open Customize › Connectors and choose Add custom connector.","Name it convertlyft, paste the address below and press Add.","Sign in to Convertlyft, check the site is the right one and press Allow."],"note":"Works on the web, the desktop app and the phone app. Free Claude allows one custom connector. On a Team or Enterprise plan, an owner adds it once under Organization settings › Connectors."},{"id":"claude-code","label":"Claude Code","copy":"claude mcp add --transport http --scope user convertlyft https://mcp.convertlyft.example/mcp","steps":["Run this command in a terminal.","In Claude Code type /mcp, choose convertlyft, sign in and press Allow."]},{"id":"chatgpt","label":"ChatGPT","copy":"https://mcp.convertlyft.example/mcp","steps":["On chatgpt.com, open Apps and choose to add a custom MCP server. On some plans you first turn on Developer mode in Settings.","Name it convertlyft, paste the address below, choose OAuth and press Create.","Sign in to Convertlyft and press Allow. In a chat, pick it with @."],"note":"Needs a paid ChatGPT plan. OpenAI renames these menus often."},{"id":"cursor","label":"Cursor","copy":"https://mcp.convertlyft.example/mcp","links":[{"label":"Add to Cursor","href":"cursor://anysphere.cursor-deeplink/mcp/install?name=convertlyft&config=eyJ1cmwiOiJodHRwczovL21jcC5jb252ZXJ0bHlmdC5jb20vbWNwIn0="}],"steps":["Press Add to Cursor, then Install.","In Cursor’s settings press Connect next to it, sign in and press Allow."]},{"id":"vscode","label":"VS Code","copy":"https://mcp.convertlyft.example/mcp","links":[{"label":"Add to VS Code","href":"vscode:mcp/install?%7B%22name%22%3A%22convertlyft%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fmcp.convertlyft.example%2Fmcp%22%7D"},{"label":"Add to VS Code Insiders","href":"vscode-insiders:mcp/install?%7B%22name%22%3A%22convertlyft%22%2C%22type%22%3A%22http%22%2C%22url%22%3A%22https%3A%2F%2Fmcp.convertlyft.example%2Fmcp%22%7D"}],"steps":["Press Add to VS Code, then Install.","Accept the sign-in prompt, sign in and press Allow."]},{"id":"antigravity","label":"Gemini · Antigravity","copy":"{\"mcpServers\":{\"convertlyft\":{\"serverUrl\":\"https://mcp.convertlyft.example/mcp\"}}}","steps":["In Antigravity’s agent panel open … › MCP Servers › Manage › View raw config.","Add these lines inside the file and save it.","Under Customizations press Authenticate, sign in and press Allow."],"note":"The Gemini app on gemini.google.com is not supported yet."},{"id":"other","label":"Other apps","copy":"https://mcp.convertlyft.example/mcp","steps":["Any app that connects to a remote MCP server with sign-in: paste this address, then sign in and press Allow."]}];
  var fmt = function (n) { return Number(n).toLocaleString('en-US'); };
  var get = function (path) {
    return fetch(path, { credentials: 'omit' }).then(function (r) {
      return r.ok ? r.text() : Promise.reject(new Error(path + ' answered ' + r.status));
    });
  };

  var TOOLS = [
    {
      name: 'read_convertlyft_api_index',
      title: 'Convertlyft API and MCP index',
      description: 'Returns Convertlyft\'s worked examples for machines (llms-full.txt): each REST read endpoint, the scopes it needs and an example call, and the MCP server address. Read-only.',
      inputSchema: { type: 'object', properties: {} },
      execute: function () {
        return get('/llms-full.txt').then(function (body) { return text(body.slice(0, 20000)); });
      },
    },
    {
      name: 'list_convertlyft_free_tools',
      title: 'Convertlyft free tools',
      description: 'Lists the free tools on convertlyft.example, what each one checks and the page it lives on. Read-only; it starts no scan.',
      inputSchema: { type: 'object', properties: {} },
      execute: function () {
        return Promise.resolve(text(FREE_TOOLS.map(function (t) {
          return t.name + ' — https://convertlyft.example' + t.path + ' — ' + t.what;
        }).join('\n')));
      },
    },
    {
      name: 'get_convertlyft_pricing',
      title: 'Convertlyft pricing',
      description: 'Returns Convertlyft\'s prices as /pricing publishes them: Free and each Pro step by visits a month, the monthly and yearly price in USD, and what each step includes. Read-only.',
      inputSchema: { type: 'object', properties: {} },
      execute: function () {
        return get('/pricing').then(function (html) {
          var m = /<script type="application\/json" id="v2-ladder">([^<]*)<\/script>/.exec(html);
          if (!m) throw new Error('/pricing carries no price list');
          var d = JSON.parse(m[1]);
          var w = d.words;
          var lines = d.steps.map(function (s) {
            return (s.priceUsdMonthly === 0 ? 'Free' : 'Pro') + ', ' + fmt(s.visits) + ' visits a month: $' + fmt(s.priceUsdMonthly) + ' a month'
              + (s.priceUsdMonthly === 0 ? '' : ' or $' + fmt(s.priceUsdYearly) + ' a year')
              + '. ' + w.pagesScanned + ': ' + fmt(s.pagesPerMonth) + '. ' + w.keywordsTracked + ': ' + fmt(s.keywordsTracked) + ' (' + (s.keywordsCadence === 'weekly' ? w.checkedWeekly : w.checkedDaily) + ')'
              + '. ' + w.pagePlans + ': ' + fmt(s.pagePlans) + '. ' + w.competitorsWatched + ': ' + fmt(s.competitorsWatched) + '.';
          });
          return text(lines.join('\n') + '\nMore visits than the top step: ' + d.talkTo + '. Every feature is on every plan. Details: https://convertlyft.example/pricing');
        });
      },
    },
    {
      name: 'get_mcp_connect_steps',
      title: 'Connect your AI to Convertlyft',
      description: 'Returns the steps to connect an AI app (Claude, Claude Code, ChatGPT, Cursor, VS Code, Gemini Antigravity or another MCP client) to Convertlyft\'s MCP server, the same steps the app shows. Read-only.',
      inputSchema: { type: 'object', properties: { app: { type: 'string', enum: CONNECT.map(function (t) { return t.id; }), description: 'The AI app to connect. Leave it out for every app.' } } },
      execute: function (args) {
        var app = args && args.app;
        var tabs = CONNECT.filter(function (t) { return !app || t.id === app; });
        return Promise.resolve(text(tabs.map(function (t) {
          return t.label + ':\n' + t.steps.map(function (s, i) { return (i + 1) + '. ' + s; }).join('\n')
            + '\nAddress or command: ' + t.copy
            + (t.links ? '\n' + t.links.map(function (l) { return l.label + ': ' + l.href; }).join('\n') : '')
            + (t.note ? '\n' + t.note : '');
        }).join('\n\n')));
      },
    },
    {
      name: 'search_convertlyft_docs',
      title: 'Search Convertlyft docs',
      description: 'Searches Convertlyft\'s docs for machines (llms-full.txt) and returns up to 3 sections that mention the words asked for, best match first. Read-only.',
      inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'What to look for, in a few words, for example "personal access token scopes"' } }, required: ['query'] },
      execute: function (args) {
        var words = String((args && args.query) || '').toLowerCase().split(/[^a-z0-9_]+/).filter(function (x) { return x.length > 1; });
        if (!words.length) return Promise.resolve(text('Say what to look for, in a few words.'));
        return get('/llms-full.txt').then(function (body) {
          var hits = body.split(/\n(?=#{1,3} )/).map(function (sec) {
            var low = sec.toLowerCase();
            var score = words.reduce(function (n, x) { return n + (low.indexOf(x) === -1 ? 0 : 1); }, 0);
            return { sec: sec, score: score };
          }).filter(function (h) { return h.score > 0; }).sort(function (a, b) { return b.score - a.score; }).slice(0, 3);
          return text(hits.length ? hits.map(function (h) { return h.sec.slice(0, 4000); }).join('\n\n---\n\n') : 'Nothing in the docs mentions that. All docs: https://convertlyft.example/llms-full.txt');
        });
      },
    },
  ];

  var ctx = document.modelContext;
  if (!ctx || typeof ctx.registerTool !== 'function') return;
  if (window.isSecureContext === false) return;
  // registerTool answers a Promise that rejects on a bad tool or option (one bad EXPOSED_TO entry rejects every tool):
  // each failure is said in the console, never left as an unhandled rejection on the page.
  var notRegistered = function (name) {
    return function (err) { try { console.warn('WebMCP tool not registered: ' + name, err && err.name ? err.name : err); } catch (e) { /* no console */ } };
  };
  for (var i = 0; i < TOOLS.length; i++) {
    var t = TOOLS[i];
    try {
      var registered = ctx.registerTool({
        name: t.name,
        title: t.title,
        description: t.description,
        inputSchema: t.inputSchema,
        annotations: { readOnlyHint: true, untrustedContentHint: false },
        execute: t.execute,
      }, { exposedTo: EXPOSED_TO });
      if (registered && typeof registered.catch === 'function') registered.catch(notRegistered(t.name));
    } catch (err) {
      notRegistered(t.name)(err);
    }
  }
})();
