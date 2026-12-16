// @vitest-environment happy-dom
// CVL-582 S11: moved out of replay-diff.test.ts when the cvl recorder (replay.ts) was retired. The serializer stays: the
// heatmap capture uses it (heatmap.ts), and the visual player reads its output.
import { beforeEach, describe, expect, it } from 'vitest';
// BUG-17 / BUG-23 — the masking attributes hold in VISUAL mode too, at the
// serializer itself. Lives here rather than replay-visual.test.ts because
// that file runs in the node environment and these need a DOM.
import { serializeNodeVisual as snv17, offLimits as ol17, resetIds as ri17 } from '../src/replay-serialize';

describe('serializer masking (BUG-17 / BUG-23)', () => {
  beforeEach(() => {
    ri17();
    document.body.innerHTML = '';
  });

  it('a text node under data-cvl-mask serializes as shape, not words', () => {
    document.body.innerHTML = '<div data-cvl-mask><span id="who">Jane Doe jane@example.com</span></div>';
    const node = snv17(document.getElementById('who')!.firstChild!)!;
    expect(node.t).toBe('text');
    expect(String(node.v)).not.toContain('Jane');
    expect(String(node.v)).toMatch(/^▢\d+$/);
  });

  it('data-cvl-unmask inside a masked block wins, matching the structural rule', () => {
    document.body.innerHTML = '<div data-cvl-mask><span data-cvl-unmask id="ok">Public copy</span></div>';
    expect(snv17(document.getElementById('ok')!.firstChild!)!.v).toBe('Public copy');
  });

  it('unmasked static text still keeps its words — the mode still means something', () => {
    document.body.innerHTML = '<p id="copy">Free shipping over 200</p>';
    expect(snv17(document.getElementById('copy')!.firstChild!)!.v).toBe('Free shipping over 200');
  });

  it('contenteditable content is off-limits — typed text never leaves (BUG-23)', () => {
    document.body.innerHTML = '<div contenteditable="true" id="ed">typed secret</div>';
    const el = document.getElementById('ed')!;
    Object.defineProperty(el, 'isContentEditable', { value: true, configurable: true });
    expect(ol17(el.firstChild!)).toBe(true);
  });
});
