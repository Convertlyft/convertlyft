"""Train the form "bits" classifier on platform-stamped forms from Common Crawl, test it honestly.

Labels come only from what a platform wrote itself (Shopify form_type, CF7, WooCommerce, Magento, Drupal, Mailchimp, Klaviyo).
Bits never read those stamps (no class words, no hidden values), so the model must learn from what any form shows:
its fields, labels, buttons and where it sends.
Usage: train.py <dir of jsonl> [own_forms.jsonl]
"""
import sys, json, re, glob, collections, random
import numpy as np
from sklearn.tree import DecisionTreeClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import GroupKFold

R = lambda p: re.compile(p, re.I)
EMAIL, PHONE, MSG = R(r'e-?mail|correo|courriel|بريد'), R(r'phone|tel\b|mobile|whatsapp|telefon|téléphone|هاتف|جوال'), R(r'message|comment|enquir|inquir|question|details|nachricht|mensaje|رسالة')
NAME, COMPANY, SUBJECT = R(r'^(name|fname|lname|first|last|full|your-name|nom|vorname|nachname|nombre)|name\]?$'), R(r'company|organi[sz]ation|business|firma|empresa'), R(r'subject|topic|betreff|asunto|موضوع')
SEARCHN = R(r'^(q|s|query|search|keyword|keywords|term|search_query|searchword)$')
B = {  # button words, a few languages
 'send': R(r'\b(send|submit|envoyer|enviar|senden|absenden|invia|إرسال|ارسال)\b'),
 'contact': R(r'contact|kontakt|contacto|تواصل'),
 'subscribe': R(r'subscri|abonn|suscrib|newsletter|اشترك|keep me|notify'),
 'signup': R(r'sign ?up|register|create( an)? account|join|registr|s.inscrire|crear cuenta|get started|start free|التسجيل|إنشاء'),
 'login': R(r'log ?in|sign ?in|connexion|anmelden|iniciar|accedi|دخول'),
 'search': R(r'^(search|go|find|suche|buscar|rechercher|cerca|بحث)$|search'),
 'cart': R(r'add to (cart|bag|basket)|buy|warenkorb|panier|carrito|carrello|السلة|اشتر'),
 'lead': R(r'quote|book|request|appointment|demo|call ?back|reserv|enquire|inquire|termin|cita|حجز'),
 'filter': R(r'apply|filter|sort|refine|update results'),
 'reset': R(r'reset|forgot|recover|lost'),
}
A = {'a_search': R(r'search|/find'), 'a_cart': R(r'cart|basket|/bag'), 'a_contact': R(r'contact|enquir|inquir|kontakt'),
     'a_login': R(r'login|signin|sign-in|session|auth'), 'a_register': R(r'register|signup|sign-up|join|account/create|create'),
     'a_news': R(r'subscri|newsletter|list'), 'a_reset': R(r'password|forgot|reset|recover')}

def bits(d):
    # captcha boxes are hidden machinery, never a visitor's field
    f = [x for x in d.get('f', []) if x[0] != 'hidden' and not re.search(r'captcha', x[1])]
    t = [x[0] for x in f]; n = [x[1] for x in f]; ac = ' '.join(x[2] for x in f)
    lab = ' '.join(d.get('l', [])); words = ' '.join(n) + ' ' + lab
    typed = [x for x in f if x[0] not in ('checkbox', 'radio')]
    btn = ' | '.join(d.get('b', [])); a = (d.get('a') or '') + ' '
    hid = [x[1] for x in d.get('f', []) if x[0] == 'hidden']
    v = {
     'textarea': 'textarea' in t, 'email': 'email' in t or 'email' in ac or bool(EMAIL.search(words)),
     'phone': 'tel' in t or 'tel' in ac or bool(PHONE.search(words)), 'password': t.count('password') >= 1, 'password2': t.count('password') >= 2,
     'searchfield': 'search' in t or any(SEARCHN.match(x) for x in n) or 'search' in lab, 'number': any(x in ('number', 'range') for x in t),
     'ticks': sum(x in ('checkbox', 'radio') for x in t) >= 2, 'select': any(x.startswith('select') for x in t), 'date': any(x in ('date', 'datetime-local', 'time') for x in t),
     'file': 'file' in t, 'namefield': any(NAME.search(x) for x in n) or 'name' in ac, 'company': bool(COMPANY.search(words)) or 'organization' in ac,
     'subject': bool(SUBJECT.search(words)), 'msgfield': bool(MSG.search(words)), 'name_filter': any(re.search(r'^filter\.|facet|^sort|orderby|price\.(gte|lte)|min_price|max_price', x) for x in n), 'qty': any('quantity' in x or x == 'qty' for x in n + hid),
     'id_hidden': 'id' in hid or 'product_id' in hid or 'product' in hid, 'n0': len(typed) == 0, 'n1': len(typed) == 1, 'n2': len(typed) == 2,
     'n3_5': 3 <= len(typed) <= 5, 'n6p': len(typed) >= 6, 'other_host': bool(d.get('h')),
     'role_search': d.get('role') == 'search' or 'search' in d.get('aria', ''), 'no_button': not d.get('b'),
     'ac_name': 'name' in ac, 'ac_email': 'email' in ac, 'ac_pw_new': 'new-password' in ac, 'ac_pw_cur': 'current-password' in ac,
    }
    for k, r in B.items(): v['b_' + k] = bool(r.search(btn))
    for k, r in A.items(): v[k] = bool(r.search(a))
    return v

NAMES = list(bits({'f': []}).keys())
vec = lambda d: [int(bits(d)[k]) for k in NAMES]
COUNTS = {'enquiry', 'signup'}  # what the owner calls a form (proposed); login reported separately

def load(dirpath):
    rows, seen, per_host = [], set(), collections.Counter()
    for fn in sorted(glob.glob(dirpath + '/*.jsonl')):
        for line in open(fn):
            j = json.loads(line)
            if not j['stamp']: continue
            key = (j['host'], json.dumps(j['d'], sort_keys=True))
            if key in seen: continue
            seen.add(key)
            hk = (j['host'], j['stamp'])
            if per_host[hk] >= 3: continue  # one site must not dominate
            per_host[hk] += 1
            rows.append(j)
    return rows

def pattern_table(X, y):
    t = collections.defaultdict(collections.Counter)
    for xi, yi in zip(X, y): t[tuple(xi)][yi] += 1
    return {k: c.most_common(1)[0][0] for k, c in t.items()}

def report(name, y, p):
    y, p = np.array(y), np.array(p)
    acc = (y == p).mean()
    real_t, real_p = np.isin(y, list(COUNTS)), np.isin(p, list(COUNTS))
    prec = (real_t & real_p).sum() / max(real_p.sum(), 1); rec = (real_t & real_p).sum() / max(real_t.sum(), 1)
    print(f'  {name:34s} kind right {acc:6.1%} | "counts as a form" precision {prec:6.1%} recall {rec:6.1%} (n={len(y)})')
    return acc

def main():
    rows = load(sys.argv[1])
    X = np.array([vec(r['d']) for r in rows]); y = np.array([r['stamp'] for r in rows]); g = np.array([r['host'] for r in rows]); src = np.array([r['src'] for r in rows])
    print(f'stamped forms {len(rows)} from {len(set(g))} sites; bits {len(NAMES)}')
    print('labels:', dict(collections.Counter(y).most_common()))
    print('sources:', dict(collections.Counter(src).most_common()))
    pats = {tuple(x) for x in X}; print(f'distinct bit patterns: {len(pats)}')

    print('\n1) sites never seen in training (5-fold, split by site):')
    preds = {'tree': np.empty(len(y), dtype=object), 'logreg': np.empty(len(y), dtype=object), 'pattern+tree': np.empty(len(y), dtype=object)}
    for tr, te in GroupKFold(5).split(X, y, g):
        tree = DecisionTreeClassifier(max_depth=12, min_samples_leaf=3, class_weight='balanced', random_state=0).fit(X[tr], y[tr])
        lr = LogisticRegression(max_iter=3000, class_weight='balanced').fit(X[tr], y[tr])
        tab = pattern_table(X[tr], y[tr])
        preds['tree'][te] = tree.predict(X[te]); preds['logreg'][te] = lr.predict(X[te])
        tp = tree.predict(X[te]); preds['pattern+tree'][te] = [tab.get(tuple(x), t) for x, t in zip(X[te], tp)]
    for k, p in preds.items(): report(k, y, p)

    print('\n2) a whole platform never seen in training (leave one platform out, tree):')
    for s in sorted(set(src)):
        tr, te = src != s, src == s
        if te.sum() < 20: continue
        p = DecisionTreeClassifier(max_depth=12, min_samples_leaf=3, class_weight='balanced', random_state=0).fit(X[tr], y[tr]).predict(X[te])
        report(f'held out: {s}', y[te], p)

    print('\n3) per kind (sites never seen, pattern+tree):')
    p = preds['pattern+tree']
    for c in sorted(set(y)):
        m = y == c; wrong = collections.Counter(p[m & (p != y)]).most_common(3)
        print(f'  {c:15s} n={m.sum():5d} right {np.mean(p[m] == c):6.1%}  mistaken for {wrong}')

    final = DecisionTreeClassifier(max_depth=12, min_samples_leaf=3, class_weight='balanced', random_state=0).fit(X, y)
    imp = sorted(zip(final.feature_importances_, NAMES), reverse=True)[:12]
    print('\nbits that matter most:', ', '.join(f'{n} {v:.2f}' for v, n in imp))
    if len(sys.argv) > 2:
        tab = pattern_table(X, y)
        own = [json.loads(l) for l in open(sys.argv[2])]
        print(f'\n4) our own {len(own)} forms (labels = what Jev/rules/owner say today):')
        Xo = np.array([vec(o['d']) for o in own]); po = [tab.get(tuple(x), t) for x, t in zip(Xo, final.predict(Xo))]
        agree = collections.Counter()
        for o, pp in zip(own, po):
            hist = all(not x[1] for x in o['d']['f'] if x[0] != 'hidden') and not o['d']['b']
            agree[('history' if hist else 'live', o['purpose'], pp)] += 1
        for kind in ('live', 'history'):
            rows_k = {k: v for k, v in agree.items() if k[0] == kind}; tot = sum(rows_k.values()); ok = sum(v for k, v in rows_k.items() if k[1] == k[2])
            print(f'   {kind} rows: {ok}/{tot} agree')
            for (_, have, pred), k in sorted(rows_k.items(), key=lambda z: -z[1]):
                if have != pred: print(f'     today {have:11s} -> model {pred:15s} x{k}')
        json.dump([{'site': o['site'], 'today': o['purpose'], 'model': pp, 'd': o['d']} for o, pp in zip(own, po)], open('own_pred.json', 'w'))

if __name__ == '__main__': main()
