// CVL-388 S38 — `/connect/usage` once per site for every upgrade prompt (the chip, the SEO room, Home), in the
// shared cache (liveCache.js), so four prompts cost one read. Null until it answers, and on any refusal.
import { useQuery } from '@tanstack/react-query';
import { liveQueryClient } from './liveCache';
import { connectCall } from './connect-call';

const usageKey = (ws) => ['connect-usage', ws];

export function useUsage(ws) {
  const q = useQuery(
    {
      queryKey: usageKey(ws),
      queryFn: async () => {
        const r = await connectCall(`/connect/usage?ws=${encodeURIComponent(ws)}`);
        return r.status === 200 ? r.body : null;
      },
      enabled: Boolean(ws),
      staleTime: 60_000,
      refetchOnWindowFocus: false,
    },
    liveQueryClient,
  );
  return q.data ?? null;
}

/** Read it again: after an action that uses an allowance (tracked, added, a brief made) or one refused at its limit. */
export const refreshUsage = (ws) => liveQueryClient.invalidateQueries({ queryKey: usageKey(ws) });
