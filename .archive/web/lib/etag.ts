import { createHash } from 'node:crypto';

/**
 * Agent Surface S12 (P9) — `ETag` on the documents a program re-reads: the
 * capabilities manifest, `llms.txt`, `llms-full.txt`, `/openapi.json`. A
 * client that sends the tag back in `If-None-Match` gets a 304 and no body.
 *
 * THE TAG IS A HASH OF THE BYTES SERVED, not `contractFingerprint()`. That
 * fingerprint covers the PAT route table only — by design it leaves out the
 * tool catalogue and every sentence of prose — so a tool added, or a doc line
 * changed, would keep the old tag and a client holding the old copy would be
 * told it was current. The bytes cannot disagree with themselves.
 */
export function etagged(req: Request | undefined, body: string, headers: Record<string, string>): Response {
  const etag = `"${createHash('sha256').update(body).digest('hex').slice(0, 32)}"`;
  const asked = req?.headers.get('if-none-match');
  if (asked && matches(asked, etag)) {
    const { 'content-type': _type, ...rest } = headers;
    return new Response(null, { status: 304, headers: { ...rest, etag } });
  }
  return new Response(body, { headers: { ...headers, etag } });
}

/**
 * HEAD for an etagged document: GET's status and headers (ETag, and 304 on a
 * matching If-None-Match), no body. Exported per route as `HEAD`, because the
 * archive router answers 405 to a method a route does not export and does not
 * synthesise HEAD from every GET (some GETs do work a probe should not start).
 */
export function headOf(get: (req?: Request) => Promise<Response>) {
  return async (req?: Request): Promise<Response> => {
    const res = await get(req);
    return new Response(null, { status: res.status, headers: res.headers });
  };
}

/** RFC 9110 §13.1.2: a weak comparison, over a list or `*`. */
function matches(header: string, etag: string): boolean {
  if (header.trim() === '*') return true;
  return header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);
}
