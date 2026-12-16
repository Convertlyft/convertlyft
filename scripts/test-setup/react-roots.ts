/**
 * CVL-942 (#2668): every React root a test file makes is unmounted when the file is done. A root left mounted (the
 * last test's, when a file's mount helper unmounts only the previous one) could take a late render, a lazy import
 * resolving under load, after happy-dom was gone: React's effect flush then threw "window is not defined" outside
 * any test, and a run that passed every test exited 1. This never fails a file that leaves a root: it tidies it.
 */
import { afterAll, vi } from 'vitest';

type Root = { unmount: () => void };
const g = globalThis as { __cvlMountedRoots?: Set<Root>; IS_REACT_ACT_ENVIRONMENT?: boolean };
// On globalThis, so a vi.resetModules() or a second import of this module still sees every root.
const mounted = (g.__cvlMountedRoots ??= new Set<Root>());

// ponytail: createRoot only; hydrateRoot is not wrapped (no test hydrates today): wrap it here when one does.
vi.mock('react-dom/client', async (importOriginal) => {
  const m = (await importOriginal()) as Record<string, unknown> & { createRoot: (...a: unknown[]) => Root };
  return {
    ...m,
    createRoot: (...a: unknown[]) => {
      const root = m.createRoot(...a);
      const unmount = root.unmount.bind(root);
      root.unmount = () => { mounted.delete(root); unmount(); };
      mounted.add(root);
      return root;
    },
  };
});

/** Unmounts, inside act, every root still mounted. */
export async function unmountLeftRoots(): Promise<void> {
  if (mounted.size === 0) return;
  const { act } = await import('react');
  const was = g.IS_REACT_ACT_ENVIRONMENT;
  g.IS_REACT_ACT_ENVIRONMENT = true;
  try {
    for (const root of [...mounted]) await act(async () => { root.unmount(); });
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = was;
  }
}

afterAll(unmountLeftRoots);
