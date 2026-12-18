# Third-party notices — the Convertlyft tag

`docs/DESIGN.md` §10c.6: **"Attribution is the only obligation across the whole
stack — no copyleft, no source disclosure, no field-of-use or non-compete
clause."** This file is that attribution for everything bundled into the served
tracker artifacts, and it is the whole of what we owe.

It is deliberately **not** the only copy. `packages/tracker/package.json` builds
`/tracker.js` with an esbuild `--banner:js`, so the notice below travels inside
the file a customer's browser actually downloads. A notices file that lives only
in a repository is a notice nobody bundled.

**Nothing AGPL or GPL is here, or may ever be.** §10c.5 records the bind: the
two open-source analytics products that ship A/B testing (rybbit and swetrix)
are both AGPL-3.0, whose network clause triggers on serving software over a
network — which is exactly what this product does. They were read for design.
Not one line of either is in this repository, and none may be added.

---

## dom-mutator 0.7.0 — MIT

Applies a swap to an element and reverts it cleanly, and re-applies it through a
global `MutationObserver` when a framework redraws the page or when the element
had not been parsed yet. Used by `packages/tracker/src/swap.ts`, bundled into
`/tracker.js`.

```
MIT License

Copyright (c) 2021 Jeremy Dorn

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

---

## clarity-js 0.8.71 (Microsoft Clarity) — MIT

Our session recorder (`/rec.js`, E1 of `docs/design/SPEED-SCALE-BUILD.md`) is a
fork of Microsoft Clarity's open-source recorder, vendored at
`packages/tracker/vendor/clarity-js` from the npm package `clarity-js@0.8.71`
(the 14-day pin rule kept 0.8.72 out). Every change is marked
"Modified by Convertlyft" in the file it touches: renamed globals, cookies and
attributes; our privacy scrubbing; uploads only to our own address; no remote
module loading; error, byte and node guards. The shipped file carries the
copyright line as one legal comment; nothing appears on any page.

The heatmap lane (`/heatmap.js`, F1) carries a port of two of its files,
`layout/selector.ts` and `core/hash.ts`, in `packages/tracker/src/el-hash.ts`:
the element key each click sends, so heatmaps and recordings name an element
the same way. Same licence, same legal comment.

```
MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE
```

---

## Not yet bundled, and listed so the next person does not have to re-derive it

`docs/DESIGN.md` §10c.6 clears three more pieces for the statistics half of
Swaps, none of which is in this repository today because the split test is not
built:

| Piece | Licence | Note |
|---|---|---|
| `gbstats/frequentist/tests.py` (GrowthBook) | MIT | **Vendor from the repo at a pinned SHA — never `pip install gbstats`.** The published wheel (0.8.0, 2024-06-20) ships no `power/`, and pins `numpy<2`/`pandas<2`. Keep `packages/stats/LICENSE` beside the vendored code. |
| `statsmodels` | BSD-3 | Two subpackages are separately held and need their own notices if they ship: `stats/libqsturng/LICENSE.txt` and `multivariate/factor_rotation/LICENSE.txt`. |
| `scipy` | BSD-3 | |

**Do not touch, all assessed and all unusable:** `msprt` (GPL-3.0-or-later) ·
`sprt` (GPLv3) · `freqseq` (**no LICENSE file at all**, therefore all rights
reserved) · `abracadabra` (repo 404s) · `lib-r-math.js` (unresolved GPL
provenance).

---

## Where a customer-facing page belongs

This file is the engineering record and the bundled banner is the shipped
notice. A public third-party-notices **page** belongs under
`apps/web-w7/app/(site)/legal/`, which is generated by
`scratchpad/carry-legal.mjs` from the carried legal set and is owned by another
lane. Recorded here so the obligation is visible rather than assumed done.

---

## clarity-visualize and clarity-decode 0.8.71 — MIT

Microsoft's open-source Clarity player and decoder, vendored under
`packages/tracker/vendor/clarity-visualize` and `vendor/clarity-decode`, modified
by Convertlyft (SPEED-SCALE-BUILD E6). Bundled into `/app/rec-player.js`, the
sandboxed player for `/rec.js` recordings; the shipped file carries a one-line
notice pointing here.

```
MIT License

Copyright (c) Microsoft Corporation.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE
```
