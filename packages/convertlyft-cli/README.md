# convertlyft

Connect the AI clients on your computer to [Convertlyft](https://convertlyft.example), web analytics that shows why visitors don't buy and what to change: funnels, visit recordings (session replays), errors, page speed and SEO for your site.

```
npx convertlyft init
```

It finds the AI clients you have — Claude Code, Cursor, VS Code, Windsurf, Zed, Gemini CLI, Cline, Codex and Goose — shows what it would change, and adds the Convertlyft MCP server (`https://mcp.convertlyft.example/mcp`) to each one you agree to. You sign in once in your browser.

```
npx convertlyft init --dry-run    show what would change, change nothing
npx convertlyft init --yes        apply without asking (after showing the plan)
npx convertlyft init --no-skills  do not install the Convertlyft skills
```

Node 18 or newer. No dependencies.

## Links

- Connect by hand, personal access tokens and the REST API: [convertlyft.example/developers](https://convertlyft.example/developers)
- Free SEO audit, no account: [convertlyft.example/seo-audit](https://convertlyft.example/seo-audit)
- Free WebMCP checker, no account: [convertlyft.example/webmcp](https://convertlyft.example/webmcp)
- The server in the official MCP Registry: `com.convertlyft/convertlyft`
