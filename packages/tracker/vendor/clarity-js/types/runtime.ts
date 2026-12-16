// Modified by Convertlyft (E6, SPEED-SCALE-BUILD): what the vendored decoder and
// player import as "clarity-js" — the shared type namespaces (const enums, inlined
// at build) and the version the recorder writes into every envelope.
export { Core, Data, Diagnostic, Interaction, Layout, Performance } from './index';
export const version = '0.8.71';

// The player recomputes each element's selector and hash with the RECORDER's own
// code, so a heatmap and a replay always share one element key.
import hash from '../src/core/hash';
import * as selector from '../src/layout/selector';
export const helper = { hash, selector };
