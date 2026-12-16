/**
 * A small in-process cache with a time to live — for reads whose answer does
 * not move inside that time.
 *
 * Its one user is the Search Console data read (connect-google.ts). That read
 * used to go to Google live on every Analytics load: three proxied calls, plus
 * an UPDATE of `connections` and an INSERT into `connection_usage` (vault.ts),
 * and the page asked at least twice per load (app audit 2026-09-30, Analytics).
 * Its numbers are Google's `dataState: 'final'`, so five minutes of reuse
 * changes nothing an owner can see.
 *
 * Per process: on Vercel a warm function instance keeps it, a cold one starts
 * empty. That is the whole promise — fewer live reads, never a different answer
 * than a live read would have given within the window.
 */

export interface ReadCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  /** Drop every entry whose key starts with `prefix`. */
  forget(prefix: string): void;
  clear(): void;
}

export function createReadCache<T>({
  ttlMs,
  max = 500,
  now = Date.now,
}: {
  ttlMs: number;
  max?: number;
  now?: () => number;
}): ReadCache<T> {
  const entries = new Map<string, { at: number; value: T }>();
  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (now() - hit.at >= ttlMs) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value) {
      entries.delete(key);
      entries.set(key, { at: now(), value });
      // A Map iterates in insertion order, so the first key is the oldest.
      while (entries.size > max) entries.delete(entries.keys().next().value as string);
    },
    forget(prefix) {
      for (const key of [...entries.keys()]) if (key.startsWith(prefix)) entries.delete(key);
    },
    clear() {
      entries.clear();
    },
  };
}

/** The Search Console data read is kept this long per (workspace, window). */
export const GSC_READ_TTL_MS = 5 * 60_000;

export const gscReadCache = createReadCache<unknown>({ ttlMs: GSC_READ_TTL_MS });
