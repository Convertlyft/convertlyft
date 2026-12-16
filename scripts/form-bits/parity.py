"""Write packages/db/tests/fixtures/form-bits-parity.json: real forms, the Python bits and the trained tree's answer."""
import json, random, sys, collections, numpy as np
OUT_DIR = sys.argv[2] if len(sys.argv) > 2 else 'out'; ARGS = sys.argv[:]; sys.argv = ['x', OUT_DIR]; import train as T; sys.argv = ARGS
from sklearn.tree import DecisionTreeClassifier
rows = T.load(OUT_DIR); X = np.array([T.vec(r['d']) for r in rows]); y = np.array([r['stamp'] for r in rows])
m = DecisionTreeClassifier(max_depth=12, min_samples_leaf=10, class_weight='balanced', random_state=0).fit(X, y)
random.seed(7); by = collections.defaultdict(list)
for r in rows:
    if any(':' in x[1] or ':' in x[2] for x in r['d']['f']): continue
    by[r['stamp']].append(r)
pick = [r for k in sorted(by) for r in random.sample(by[k], min(14, len(by[k])))]
out = []
for r in pick:
    d = dict(r['d']); d.pop('aria', None)  # the tag never sends aria-label of the form
    desc = {'a': d['a'], 'h': d['h'], 'm': d['m'], 'w': d['w'], 'f': [':'.join(x) for x in d['f']], 'b': d['b'], 'l': d['l']}
    if d.get('role') == 'search': desc['r'] = 'search'
    v = T.vec(d); bits = ''.join(map(str, v))
    out.append({'host': r['host'], 'stamp': r['stamp'], 'desc': desc, 'bits': bits, 'tree': str(m.predict(np.array([v]))[0])})
json.dump(out, open(sys.argv[1], 'w'), ensure_ascii=False, indent=0)
print(len(out), 'forms; tree right on', sum(o['tree'] == o['stamp'] for o in out))
