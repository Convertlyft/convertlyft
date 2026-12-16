/**
 * CVL-644 (Ask S1): the `ask-worker` Railway service's entry point (started as `node_modules/.bin/vite-node scripts/ask-worker.ts`, CVL-825; locally `npm run ask-worker`).
 * Everything it does is packages/db/src/ask-worker.ts; this only hands it the environment, the real loop's handlers
 * (CVL-646, apps/connect-server/lib/ask-loop-worker.ts — packages/db never imports connect-server, so the entry joins
 * them) and the exit code.
 * Exit 2 = refused to start (no DATABASE_URL); exit 1 = no OPENROUTER_API_KEY, or any other start failure.
 */
import { env, exit } from 'node:process';
import { startAskWorker } from '../packages/db/src/ask-worker';
import { askWorkerHandlers } from '../apps/connect-server/lib/ask-loop-worker';

startAskWorker(env, { handlersFor: (db) => askWorkerHandlers(env, db) }).then(
  (code) => exit(code),
  (error) => {
    console.error(`ask-worker: ${String((error as Error)?.message ?? error)}`);
    exit(1);
  },
);
