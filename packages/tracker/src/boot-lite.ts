/**
 * The LITE boot — /tracker.js (TAG-OPTIMIZATION Q2/Q3). Everything today's boot does EXCEPT the
 * swap engine: the serve route sends this file to every workspace whose tracker_config has no
 * `swaps` key, and the bare static /tracker.js is this file. An owner's `?cvl_preview=` visit on
 * a lite tag lazy-loads /swap.js (src/swap-entry.ts) to run the preview. See boot-core.ts.
 */
import { boot } from './boot-core';

// THE SENTINEL — exactly once in the built file (the serve route does ONE replace, and the config
// also carries skip_paths / mask_paths / the replay switch, so a lite tag without it would
// silently stop masking). tests/boot-split.test.ts asserts the count.
const BAKED_CONFIG_RAW = '__CVL_CONFIG__';

boot(BAKED_CONFIG_RAW, null);
