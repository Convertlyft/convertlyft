/**
 * THE JSON-RPC ENVELOPE — the shape every answer travels in, and nothing else.
 *
 * Split out of `transport.ts` on the seam that file's own header already
 * named: "the JSON-RPC envelope and the door's gates stay here". They were
 * one file because the envelope was six lines. It stopped being six lines when
 * `resultType` and the `serverInfo` `_meta` field moved INTO the builder — the
 * whole point of which is that no result path can miss them — and the door
 * then crossed this repo's 500-line cap.
 *
 * NOTHING HERE MAKES A DECISION. No credential, no quota, no method. It shapes
 * a Response and it is the only place that knows what a well-formed MCP result
 * looks like. `transport.ts` re-exports all of it, so every existing import
 * keeps working and no call site moved for a line count.
 */
export const SERVER_INFO = {
  name: 'convertlyft',
  title: 'Convertlyft',
  version: '1.0.0',
} as const;

export const PARSE_ERROR = -32700;
export const INVALID_REQUEST = -32600;
export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

export type JsonRpcId = string | number | null;

/** The inbound shape, before anything is known to be true about it. */
export interface JsonRpcRequest {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

export function rpcError(
  id: JsonRpcId,
  code: number,
  message: string,
  status = 200,
  data?: unknown,
): Response {
  return Response.json(
    { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } },
    { status },
  );
}

/**
 * THE RESULT ENVELOPE — and the one place two spec fields are stamped.
 *
 * `resultType` and `_meta['io.modelcontextprotocol/serverInfo']` are added HERE
 * rather than in `dispatch.ts`'s `textContent`, and the difference is not
 * stylistic. `textContent` is one of five things that can come back from a tool
 * call; the scope refusal and both shaping refusals build their own object and
 * would have been missed. AN `isError` RESULT IS A COMPLETE RESULT — the
 * request finished and the answer is a refusal the model can read — so it
 * carries `resultType: 'complete'` like everything else.
 *
 *   "The `result` MUST include a `resultType` field to indicate the type of the
 *    result." — /specification/2026-07-28/basic/index#resulttype
 *   "Servers SHOULD include the following io.modelcontextprotocol/* field in
 *    every result's `_meta` … to identify themselves without relying on any
 *    prior connection state." — /specification/2026-07-28/basic/index#_meta
 *
 * SAFE FOR OLDER CLIENTS IN BOTH DIRECTIONS. The same page says "clients MUST
 * treat an absent `resultType` as `complete`", so a client written against the
 * revision we pin ignores a field it does not know, and a newer one gets the
 * field it looks for. Nothing has to choose.
 */
export function rpcResult(id: JsonRpcId, result: unknown): Response {
  const body =
    typeof result === 'object' && result !== null && !Array.isArray(result)
      ? (result as Record<string, unknown>)
      : { value: result };
  return Response.json({
    jsonrpc: '2.0',
    id,
    result: {
      resultType: 'complete',
      ...body,
      _meta: {
        ...((body._meta as Record<string, unknown> | undefined) ?? {}),
        'io.modelcontextprotocol/serverInfo': SERVER_INFO,
      },
    },
  });
}
