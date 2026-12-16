# CVL-403. Rebuild, in order (pip install -r scripts/form-bits/requirements.txt):
#   for p in $(cat warc-paths-train.txt); do python3 extract.py $p out/$(basename $p .warc.gz).jsonl; done   (the 40 training files)
#   python3 train.py out                       scores it (its cross-validation uses min_samples_leaf=3 for the table)
#   python3 export.py packages/db/src/page-types/form-tree.ts out     the shipped tree: max_depth 12, min_samples_leaf 10
#   python3 parity.py packages/db/tests/fixtures/form-bits-parity.json out
#   for p in $(cat warc-paths-heldout.txt); do python3 extract.py $p heldout/$(basename $p .warc.gz).jsonl; done
#   node_modules/.bin/vite-node scripts/form-bits/heldout.ts -- heldout [old tag-forms.ts]   the S5 before/after (see its header)
"""Stream one Common Crawl WARC, keep only <form> descriptions (never page text beyond form labels/buttons).
Each form: host, path, raw description (action, method, words, fields, buttons, labels, selected hidden name=value),
and a platform STAMP label when the platform itself wrote one (Shopify form_type, WooCommerce, Magento, Drupal, CF7, Mailchimp, Klaviyo...).
Usage: extract.py <warc-path> <out.jsonl>"""
import sys, json, gzip, re, urllib.request, hashlib
from urllib.parse import urlparse
from warcio.archiveiterator import ArchiveIterator
from lxml import html as LH

HID_KEEP = re.compile(r'^(form_type|contact\[tags\]|utf8|_wpcf7|wpforms\[id\]|gform_submit|form_id|action|option|task|hs_context)$', re.I)
def words(s, n=8): return [w for w in re.split(r'[^a-z0-9؀-ۿ]+', (s or '').lower()) if 1 < len(w) < 30 and not re.search(r'\d{3,}|[0-9a-f]{12,}', w)][:n]

def stamp(desc, hidden, cls):
    ft = hidden.get('form_type', '').lower(); a = desc['a'].lower(); c = cls.lower()
    if ft:
        if ft == 'contact': return 'enquiry', 'shopify'
        if ft == 'customer': return 'newsletter', 'shopify'
        if ft == 'create_customer': return 'signup', 'shopify'
        if ft == 'customer_login': return 'login', 'shopify'
        if ft == 'recover_customer_password': return 'password_reset', 'shopify'
        if ft == 'localization': return 'picker', 'shopify'
        if ft == 'product': return 'cart', 'shopify'
        return None, None
    if 'wpcf7-form' in c: return 'enquiry', 'cf7'
    if 'mc-embedded-subscribe-form' in c or 'list-manage.com' in a: return 'newsletter', 'mailchimp'
    if 'klaviyo-form' in c: return 'newsletter', 'klaviyo'
    if 'woocommerce-form-login' in c: return 'login', 'woocommerce'
    if 'woocommerce-form-register' in c: return 'signup', 'woocommerce'
    if 'woocommerce-ordering' in c: return 'filter', 'woocommerce'
    if 'woocommerce-product-search' in c: return 'search', 'woocommerce'
    if 'wp-login.php' in a and 'action=register' in a: return 'signup', 'wordpress'
    if 'wp-login.php' in a: return 'login', 'wordpress'
    if re.search(r'customer/account/loginpost', a): return 'login', 'magento'
    if re.search(r'customer/account/createpost', a): return 'signup', 'magento'
    if re.search(r'newsletter/subscriber/new', a): return 'newsletter', 'magento'
    if re.search(r'contact/index/post', a): return 'enquiry', 'magento'
    if re.search(r'catalogsearch/result', a): return 'search', 'magento'
    if re.search(r'checkout/cart/add', a): return 'cart', 'magento'
    m = re.search(r'\b(user-login-form|user-login|user-register-form|search-block-form|contact-message-[a-z-]*form)\b', c)
    if m:
        k = m.group(1)
        return ('login' if 'login' in k else 'signup' if 'register' in k else 'search' if 'search' in k else 'enquiry'), 'drupal'
    if any(f[1].startswith('filter.v.') or f[1].startswith('filter.p.') for f in desc['f']): return 'filter', 'shopify'
    return None, None

def describe(form, base_host):
    act = form.get('action') or ''
    try: u = urlparse(act); a = u.path if act else ''; h = (u.netloc or '').lower().removeprefix('www.')
    except Exception: a, h = '', ''
    if h == base_host: h = ''
    fields, hidden, labels = [], {}, []
    for el in form.iter('input', 'textarea', 'select'):
        t = (el.get('type') or ('textarea' if el.tag == 'textarea' else 'select' if el.tag == 'select' else 'text')).lower()
        name = (el.get('name') or '')[:40]
        if t == 'hidden':
            if HID_KEEP.match(name): hidden[name.lower()] = (el.get('value') or '')[:30]
            fields.append(['hidden', name.lower(), '']); continue
        if t in ('submit', 'button', 'image', 'reset'): continue
        fields.append([t, name.lower(), (el.get('autocomplete') or '').lower()[:30]])
        lab = el.get('placeholder') or el.get('aria-label') or ''
        if not lab and el.get('id'):
            l = form.xpath('.//label[@for=$i]', i=el.get('id'))
            if l: lab = l[0].text_content()
        labels += words(lab, 4)
    btns = []
    for b in form.iter('button', 'input'):
        if b.tag == 'input' and (b.get('type') or '').lower() not in ('submit', 'image', 'button'): continue
        btns.append(' '.join(words(b.text_content() if b.tag == 'button' else b.get('value') or b.get('aria-label') or '', 5)))
    cls = ' '.join([form.get('id') or '', form.get('class') or '', form.get('name') or ''])
    desc = {'a': a[:120], 'h': h[:60], 'm': (form.get('method') or 'get').lower()[:6], 'w': words(cls, 8), 'f': fields[:40],
            'b': [x for x in btns if x][:4], 'l': labels[:16], 'role': (form.get('role') or '').lower()[:20], 'aria': ' '.join(words(form.get('aria-label'), 5))}
    return desc, hidden, cls

def main(path, out):
    n_pages = n_forms = 0; seen = set()
    req = urllib.request.Request('https://data.commoncrawl.org/' + path, headers={'User-Agent': 'convertlyft-research/1.0 (form study)'})
    with urllib.request.urlopen(req, timeout=120) as r, open(out, 'w') as fo:
        for rec in ArchiveIterator(r):
            if rec.rec_type != 'response': continue
            ct = rec.http_headers.get_header('Content-Type') or '' if rec.http_headers else ''
            if 'html' not in ct: continue
            url = rec.rec_headers.get_header('WARC-Target-URI'); body = rec.content_stream().read(3_000_000)
            n_pages += 1
            if b'<form' not in body and b'<FORM' not in body: continue
            try: doc = LH.fromstring(body)
            except Exception: continue
            pu = urlparse(url); host = pu.netloc.lower().removeprefix('www.')
            for form in doc.iter('form'):
                desc, hidden, cls = describe(form, host)
                label, src = stamp(desc, hidden, cls)
                key = hashlib.md5((host + json.dumps(desc, sort_keys=True)).encode()).hexdigest()
                if key in seen: continue
                seen.add(key); n_forms += 1
                fo.write(json.dumps({'host': host, 'path': pu.path[:120], 'd': desc, 'hidden': hidden, 'stamp': label, 'src': src}) + '\n')
    print(f'{path.split("/")[-1]} pages={n_pages} forms={n_forms}', flush=True)

if __name__ == '__main__': main(sys.argv[1], sys.argv[2])
