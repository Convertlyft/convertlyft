/**
 * A2 (SPEED-SCALE-BUILD): serve the ingest route production runs — the archived Next route Vercel
 * serves at /api/ingest — on a local port, against whatever DATABASE_URL names. It exists so the load
 * test (scripts/load-test-ingest.mjs) can drive the real code against a NON-production database: it
 * refuses the production project outright.
 *
 *   DATABASE_URL=<staging> PORT=8787 npx vite-node scripts/serve-ingest-local.ts
 *
 * One process, one pool: it measures the route and the database, not Vercel's instance fan-out.
 */
import { createServer } from 'node:http';

const PROD_REF = 'xxxxxxxxxxxxxxxxxxxx';

export function assertNotProd(url: string): void {
  if (!url) throw new Error('DATABASE_URL is required');
  if (url.includes(PROD_REF)) throw new Error('refusing to serve ingest against the production database');
}

if (!process.env.VITEST) {
  assertNotProd(process.env.DATABASE_URL ?? '');
  const { POST } = await import('../.archive/web/app/api/ingest/route');
  const port = Number(process.env.PORT ?? 8787);
  createServer(async (req, res) => {
    if (req.method !== 'POST' || !req.url?.startsWith('/api/ingest')) {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) if (typeof v === 'string') headers.set(k, v);
    const answer = await POST(new Request(`http://localhost:${port}${req.url}`, { method: 'POST', headers, body: Buffer.concat(chunks) }));
    res.writeHead(answer.status, Object.fromEntries(answer.headers));
    res.end(Buffer.from(await answer.arrayBuffer()));
  }).listen(port, () => console.log(`serve-ingest-local: http://localhost:${port}/api/ingest (non-prod database)`));
}
