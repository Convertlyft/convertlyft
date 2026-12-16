// F1 test fixture: the recorder's own discovery walk (layout/traverse.ts, breadth first) over
// layout/node + layout/dom, without its task scheduler, so a test can read the key the recorder
// gives an element. Bundled by tests/el-hash.test.ts with esbuild, like rec-entry.js.
import * as dom from '../../vendor/clarity-js/src/layout/dom';
import node from '../../vendor/clarity-js/src/layout/node';

window.__recKeys = function () {
  dom.start();
  const queue = [document];
  while (queue.length > 0) {
    const entry = queue.shift();
    for (let next = entry.firstChild; next; next = next.nextSibling) queue.push(next);
    const sub = node(entry, 0 /* Source.Discover */, 0);
    if (sub) queue.push(sub);
  }
  return (el) => {
    const v = dom.get(el);
    return v && v.hash ? v.hash.join('.') : null;
  };
};
