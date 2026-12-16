import { isWriteScope, type ApiScope } from '@convertlyft/db';
import { API_VERSION } from './api-version';
import { API_ORIGIN } from './distribution';
import { publishedInputSchema } from './mcp/door-shape';
import { publishedOutputSchema } from './mcp/output-schema';
import { FIELDS_GUIDE } from './mcp/response-budget';
import type { McpTool } from './mcp/registry';
import { optInWrite } from './tool-route';
import { PUBLIC_TOOL_NAMES } from '../../../packages/tools/src/public-tool-specs';

/**
 * Agent Surface S12 (D32) — `/openapi.json`, GENERATED from the tool registry.
 *
 * Every tool's REST twin is `/api/tools/<name>` (lib/tool-route.ts): a read is
 * a GET with its arguments on the query string, an opt-in write
 * (`executesWithScope`) is a POST with a JSON body. Every other write or spend
 * is reachable on the MCP door only, and is named under `x-mcp-only` rather
 * than left out — so the document and the capabilities manifest cover the same
 * tools, which `491-etag-and-openapi` checks in CI. A tool's declared mirror
 * path (`mirrors`) is listed on its operation as `x-mirrors`: a bearer caller
 * there is redirected to the twin.
 *
 * Nothing in here is typed by hand: the parameters are the inputSchema the MCP
 * door publishes, the 200 is the outputSchema it publishes (S1), the scopes are
 * the tool's own.
 */

type Schema = { type?: string; description?: string; [key: string]: unknown };
const QUERY_TYPES = new Set(['string', 'number', 'integer', 'boolean', 'array']);
/** Read by the door itself, never handed to the tool (tool-route.ts RESERVED). */
const RESERVED = new Set(['ws', 'workspace_id']);

const problem = (description: string, headers?: Record<string, unknown>) => ({
  description,
  ...(headers ? { headers } : {}),
  content: { 'application/problem+json': { schema: { $ref: '#/components/schemas/Problem' } } },
});

function queryParameters(tool: McpTool): unknown[] {
  const schema = publishedInputSchema(tool.inputSchema);
  const required = new Set(schema.required ?? []);
  const params: unknown[] = [];
  for (const [name, raw] of Object.entries(schema.properties)) {
    const prop = raw as Schema;
    if (RESERVED.has(name) || !QUERY_TYPES.has(String(prop.type))) continue;
    const { description, ...shape } = prop;
    params.push({
      name,
      in: 'query',
      required: required.has(name),
      ...(description ? { description } : {}),
      schema: shape,
      ...(prop.type === 'array' ? { style: 'form', explode: false } : {}),
    });
  }
  // Backlog item 8: the guide once, under components, not on every operation.
  params.push({ $ref: '#/components/parameters/Fields' });
  return params;
}

function operation(tool: McpTool, method: 'get' | 'post'): Record<string, unknown> {
  return {
    operationId: tool.name,
    summary: tool.title,
    description: tool.description,
    security: [{ bearer: [...tool.scopes] }],
    ...(method === 'get'
      ? { parameters: queryParameters(tool) }
      : { requestBody: { required: true, content: { 'application/json': { schema: publishedInputSchema(tool.inputSchema) } } } }),
    responses: {
      '200': {
        description: 'The tool’s answer, as structuredContent on the MCP door.',
        headers: {
          RateLimit: { $ref: '#/components/headers/RateLimit' },
          'RateLimit-Policy': { $ref: '#/components/headers/RateLimit-Policy' },
        },
        content: { 'application/json': { schema: publishedOutputSchema(tool) } },
      },
      '400': { $ref: '#/components/responses/BadInput' },
      '401': { $ref: '#/components/responses/Unauthenticated' },
      '403': { $ref: '#/components/responses/Forbidden' },
      '409': { $ref: '#/components/responses/Refused' },
      '429': { $ref: '#/components/responses/RateLimited' },
    },
    ...(tool.mirrors ? { 'x-mirrors': [tool.mirrors] } : {}),
  };
}

export function openApiDocument(tools: readonly McpTool[]): Record<string, unknown> {
  const paths: Record<string, unknown> = {};
  const mcpOnly: string[] = [];
  for (const tool of tools) {
    const writes = tool.scopes.some((s) => isWriteScope(s as ApiScope));
    const method = !writes ? 'get' : optInWrite(tool.name) ? 'post' : null;
    if (method === null) mcpOnly.push(tool.name);
    else paths[`/api/tools/${tool.name}`] = { [method]: operation(tool, method) };
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Convertlyft',
      version: API_VERSION,
      description: `Generated from the tool registry: one operation per tool on its REST twin. Tools that write or spend without an opt-in scope run on the MCP door only (x-mcp-only). The full machine manifest is ${API_ORIGIN}/.well-known/convertlyft-capabilities.json.`,
    },
    servers: [{ url: API_ORIGIN }],
    paths,
    'x-mcp-only': mcpOnly,
    // Agent Surface S5: callable on the MCP door with no token (their REST twins still take a bearer).
    'x-mcp-no-token': tools.filter((t) => PUBLIC_TOOL_NAMES.has(t.name)).map((t) => t.name),
    components: {
      parameters: {
        Fields: {
          name: 'fields',
          in: 'query',
          required: false,
          description: `Comma-separated here. ${FIELDS_GUIDE}`,
          schema: { type: 'array', items: { type: 'string' } },
          style: 'form',
          explode: false,
        },
      },
      securitySchemes: {
        bearer: { type: 'http', scheme: 'bearer', description: 'A cvl_pat_ personal access token, in the Authorization header only.' },
      },
      headers: {
        RateLimit: { description: 'draft-ietf-httpapi-ratelimit-headers: the bucket closest to its limit.', schema: { type: 'string' } },
        'RateLimit-Policy': { description: 'draft-ietf-httpapi-ratelimit-headers: every bucket this call spent from.', schema: { type: 'string' } },
      },
      schemas: {
        Problem: {
          type: 'object',
          description: 'RFC 9457 problem details. `code` and `error` are kept for clients that branch on them.',
          required: ['type', 'title', 'status'],
          properties: {
            type: { type: 'string' },
            title: { type: 'string' },
            status: { type: 'integer' },
            detail: { type: 'string' },
            code: { type: 'string' },
            error: { type: 'string' },
          },
        },
      },
      responses: {
        BadInput: problem('The arguments do not fit the tool (code invalid_arguments, bad_request, …).'),
        Unauthenticated: problem('No credential, or one we do not accept.', { 'WWW-Authenticate': { schema: { type: 'string' } } }),
        Forbidden: problem('The credential is missing a scope this tool needs (code missing_scope).'),
        Refused: problem('The tool refused the request against the current state.'),
        RateLimited: problem('A quota bucket is spent; Retry-After says when it resets.', { 'Retry-After': { schema: { type: 'integer' } } }),
      },
    },
  };
}
