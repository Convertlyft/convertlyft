import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import ts from 'typescript';
import { TOOLS } from '../lib/catalogue';

/**
 * Backlog 14 (2026-10-10) — internal ticket ids ("CVL-184", "Before CVL-184")
 * reached answers. They mean nothing to an agent or a site owner. Code comments
 * may keep them; any STRING a tool can hand out may not: tool descriptions and
 * schemas, refusal messages, hints, and payload literals.
 *
 * The scan reads string literals only (the TypeScript parser drops comments),
 * over every source file the MCP door and the REST tools serve from. A literal
 * that is SQL is not answer text and is skipped.
 */

const ROOT = resolve(__dirname, '../../..');
const TICKET = /\bCVL-\d+\b/;

const SERVED = [
  'packages/tools/src',
  'apps/mcp-server/lib',
  '.archive/web/lib/mcp',
  '.archive/web/lib/composers',
  '.archive/web/lib/api-version.ts',
  '.archive/web/lib/tool-route.ts',
  // Insight rules: refusal guards and wording reach the dashboard, webhooks and cvl_explain.
  'packages/db/src/insight',
  // The handlers' SQL and payload builders (top level only; src/ is the dashboard).
  'apps/web',
];

function files(path: string, top: boolean): string[] {
  const abs = join(ROOT, path);
  if (!statSync(abs).isDirectory()) return [abs];
  const out: string[] = [];
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (!top && !['node_modules', 'tests', 'dist'].includes(entry.name)) out.push(...files(join(path, entry.name), false));
    } else if (/\.(ts|mjs)$/.test(entry.name) && !/\.(test|gen)\./.test(entry.name)) {
      out.push(join(abs, entry.name));
    }
  }
  return out;
}

const SQL = /^\s*(select|with|insert|update|delete|create|alter)\b/i;

function ticketLiterals(file: string): string[] {
  const src = readFileSync(file, 'utf8');
  if (!TICKET.test(src)) return [];
  const sf = ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      // A middle or tail is SQL when its template is: a statement with a substitution in it (K2's zone).
      const opening = ts.isTemplateMiddle(node) || ts.isTemplateTail(node) ? (node.parent.parent as ts.TemplateExpression).head.text : node.text;
      if (TICKET.test(node.text) && !SQL.test(opening)) {
        const line = sf.getLineAndCharacterOfPosition(node.getStart()).line + 1;
        hits.push(`${relative(ROOT, file)}:${line}: ${node.text.slice(0, 120)}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return hits;
}

describe('no internal ticket id in anything a tool says', () => {
  it('no string literal on the served surface names a CVL ticket', () => {
    const hits = SERVED.flatMap((path) => files(path, path === 'apps/web')).flatMap(ticketLiterals);
    expect(hits).toEqual([]);
  });

  it('no catalogue tool publishes one in its name, title, description or schema', () => {
    const offending = TOOLS.filter((tool) =>
      TICKET.test(JSON.stringify({ n: tool.name, t: tool.title, d: tool.description, s: tool.inputSchema })),
    ).map((tool) => tool.name);
    expect(offending).toEqual([]);
  });
});
