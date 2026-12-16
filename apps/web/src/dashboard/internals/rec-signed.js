import { REC_BLOB_HASH, assembleRecUploads, packedChunksToResponse, recBlobHashes, recPackItems, restoreRecBlobs } from '../../../rec-assemble.mjs';

/**
 * CVL-582 S18: a recording /replay answered as signed links (`signed`, 15 minutes) becomes the same answer the bytes
 * path gives, built by the same code the server runs (rec-assemble.mjs), so the players get exactly what they got
 * before. The links go to Storage with no cookie and no referrer; stylesheets come from /replay?css= (named by hash,
 * kept by the browser). Any failure throws: the caller then asks for the bytes as before.
 */

/** Links fetched at once: a recording may have 2,000 uploads. */
export const SIGNED_READS = 8;
/** Stylesheets asked of /replay?css= at once: each is a request to our own server and its database (review #1831). */
export const CSS_READS = 2;

/** One object's JSON. Storage serves the stored gzip as is; a body the browser already unpacked is read as it is. */
async function readJson(url, fetchImpl) {
  const res = await fetchImpl(url, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
  if (!res.ok) throw new Error(`a recording object answered ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const gz = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const body = gz ? new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')) : new Blob([bytes]);
  return JSON.parse(await new Response(body).text());
}

/** `fn` for each item, at most `n` at a time, answers in the items' order. */
async function inTurns(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

/**
 * @param {{ format?: string; signed: any; rows?: string[]; meta?: object; assetToken?: string | null }} body /replay's links answer
 * @param {{ ws: string; fetchImpl?: typeof fetch }} opts
 */
export async function playSigned(body, { ws, fetchImpl = fetch }) {
  const s = body.signed;
  if (body.format !== 'rec1') return packedChunksToResponse(await readJson(s.object, fetchImpl), body.meta, body.rows ?? []);
  const [items, loose] = await Promise.all([
    s.pack ? readJson(s.pack, fetchImpl).then(recPackItems) : null,
    inTurns(s.objects, SIGNED_READS, async (o) => ({ name: o.name, created_at: o.created_at, upload: await readJson(o.url, fetchImpl) })),
  ]);
  const out = assembleRecUploads(loose.map((o) => ({ ...o, upload: () => o.upload })), body.meta, { items });
  // Every sheet first, CSS_READS at a time (restoreRecBlobs would ask for all of them at once), then put back.
  const sheets = new Map();
  await inTurns(recBlobHashes(out.uploads).filter((h) => REC_BLOB_HASH.test(h)), CSS_READS, async (hash) => {
    const res = await fetchImpl(`/replay?ws=${ws}&css=${hash}`);
    sheets.set(hash, res.ok ? await res.text() : null);
  });
  const css = await restoreRecBlobs(out.uploads, async (hash) => sheets.get(hash) ?? null);
  // Said, not hidden, as the bytes path says it: the player tells the viewer the page may look unstyled.
  if (css.missing.length > 0) out.meta.missing_stylesheets = css.missing.length;
  return { ...out, assetToken: body.assetToken ?? null };
}
