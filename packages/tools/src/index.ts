/**
 * `packages/tools` — one tool definition, three doors (docs/DESIGN.md §10d.3).
 *
 * Name, description, JSON Schema and consent class live here and nowhere else.
 * The server MCP, the REST mirror and WebMCP all read this list; none of them
 * carries a copy of a string that is in it.
 *
 * NOTHING IN THIS PACKAGE IMPORTS A RUNTIME. It is data and four filters, so a
 * browser bundle, a Node server and a test runner can all load it — which is
 * the property that lets it be the single source rather than the server half of
 * two sources.
 */
export { TOOL_CLASSES, executesImmediately, needsApproval } from './classes';
export { NO_PRICE_REFUSAL, NOT_EXECUTED_SENTENCE, QUEUED_SENTENCE, draftedSentence, priceSentence } from './classes';
export type { ToolClass } from './classes';
export { NO_ARGS } from './spec';
export type { ToolInputSchema, ToolSpec, ToolSurface } from './spec';
export { TOOL_SPECS, spec, specFor, toolNames } from './registry';
export { allWebSpecs, mcpSpecs, restMirror, webSpecs } from './projections';
export { SERVER_TOOL_SPECS } from './server-tools';
export { WEB_TOOL_SPECS } from './web-tools';
