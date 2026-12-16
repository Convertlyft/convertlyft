/**
 * MOVED. The implementation now lives at `packages/db/src/untrusted.ts`.
 *
 * Not for tidiness: new code in this repo may not import from `.archive/**`,
 * and Ask's narration path needs this exact envelope. Copying it would have
 * produced two prompt-injection guards that drift apart, which is the worst
 * of the three options.
 *
 * This file stays as a one-line re-export because `operator-narrate.ts` in this
 * directory imports it, and `scripts/operator-worker.ts` imports THAT — a chain
 * that `tsconfig.root.json` typechecks. Deleting the file would break the
 * nightly worker's build to save a line.
 */
export { UNTRUSTED_OPEN, UNTRUSTED_CLOSE, asUntrustedData } from '../../../packages/db/src/untrusted';
