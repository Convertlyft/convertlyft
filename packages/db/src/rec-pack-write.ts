import { s3Etag, type ObjectInfo, type ReplayObjectStore } from './replay-store';

/**
 * CVL-753 (#2176 data-safety review): a pack write that is checked, by its BYTES, before anything relies on it.
 *
 * The night rewrites some packs IN PLACE: a re-scrubbed gzip pack (pack.json.gz), and a re-scrubbed brotli pack whose gzip
 * was refused as too big (pack.json.br). The object being replaced is the recording's only copy. A size check after the put
 * missed a store that keeps cut bytes: the original was already gone, and the recording never decompressed again. So:
 *   1. put, then ask the bucket what it holds (its size and S3 etag, store.info) and compare with the bytes in memory;
 *   2. no match: put the same bytes once more, and compare again;
 *   3. still no match: an object that replaced `original` gets the original back (read back the same way); a new one
 *      is removed, since the files it was made from are still there; either way the write throws, and the caller
 *      stamps nothing, so the next night reads the recording again.
 * A first put that throws is not "nothing written" unless it is a definite 413 (TOO_BIG_TO_STORE): a 502 or a timeout may
 * have landed some bytes (re-pass probes A and B). So it is read back too: the new bytes are a success, the original (or
 * no object, for a new one) rethrows the put's error as before, anything else is undone like step 3.
 * Every read here is `getFresh`: a plain GET can be the CDN's copy from before the put (4 Nov: every in-place rewrite read
 * back its original, so each one was undone).
 * A read that fails is tried again (READ_RETRY_MS) and never counts as a mismatch: an object that cannot be read is
 * "unverified", and only bytes that are READ and differ from both are "NEEDS A HAND". Then the original is also written to
 * `<path>.kept` (no reader or packer lists that name) so a hand can restore it.
 * Each message leads with its verdict ("not stamped:" / "NEEDS A HAND:"): `failed` keeps only the first 160 characters.
 */
export const TOO_BIG_TO_STORE = /^storage upload \d+: .*(EntityTooLarge|"statusCode"\s*:\s*"?413\b)/;
const READ_RETRY_MS = [100, 300];
const TYPE = 'application/octet-stream';
const said = (error: unknown) => String((error as Error)?.message ?? error);
type Read = { meta: ObjectInfo | null } | { unreadable: string };
/** What a write must leave in the bucket: its size and S3 etag, as the bucket's own records say them. */
const fingerprint = (bytes: Uint8Array) => `${bytes.length}:${s3Etag(bytes)}`;

export async function verifiedPut(store: ReplayObjectStore, path: string, bytes: Uint8Array, original: Uint8Array | null,
  opts: { retryMs?: readonly number[] } = {}): Promise<void> {
  const delays = opts.retryMs ?? READ_RETRY_MS;
  const read = async (): Promise<Read> => {
    for (let i = 0; ; i++) {
      try {
        // CVL-753 r2: the bucket's own record (size, etag), never bytes: a read of the bytes, even through a freshly
        // signed link, was the CDN's copy from before the put on prod (07:27Z run, 4 Nov: 6 rewrites undone).
        return { meta: await store.info(path) };
      } catch (error) {
        if (i >= delays.length) return { unreadable: said(error).slice(0, 40) };
        await new Promise((r) => setTimeout(r, delays[i]));
      }
    }
  };
  const want = fingerprint(bytes);
  const was = original ? fingerprint(original) : null;
  /** The bucket holds exactly these bytes (`null`: holds no object at all). */
  const holds = (r: Read, fp: string | null) => 'meta' in r && (fp === null ? r.meta === null : r.meta !== null && `${r.meta.size}:${r.meta.etag}` === fp);

  const undo = async (): Promise<never> => {
    if (!original) {
      await store.removeMany([path]).catch(() => {});
      throw new Error(`not stamped: ${path} was not written whole; removed, its sources kept`);
    }
    let restored = true;
    try {
      await store.put(path, original, TYPE);
    } catch {
      restored = false;
    }
    const back = restored ? await read() : null;
    if (back && holds(back, was)) throw new Error(`not stamped: ${path} was not written whole; the original is back, whole`);
    if (back && 'unreadable' in back) throw new Error(`not stamped: ${path} was not written whole; the original was put back, its read failing`);
    await store.put(`${path}.kept`, original, TYPE).catch(() => {});
    throw new Error(`NEEDS A HAND: ${path} was not written whole, nor was the original put back; it is in .kept`);
  };

  try {
    await store.put(path, bytes, TYPE);
  } catch (error) {
    if (TOO_BIG_TO_STORE.test(said(error))) throw error; // a definite 413: nothing was written
    const r = await read();
    if (holds(r, want)) return; // it landed after all
    if (holds(r, was)) throw error; // nothing changed: as before
    return undo();
  }
  if (holds(await read(), want)) return;
  try {
    await store.put(path, bytes, TYPE);
  } catch {
    // the undo below
  }
  if (holds(await read(), want)) return;
  return undo();
}
