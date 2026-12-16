/**
 * CVL-519 S10 (G22) — the fictional "Demo store"'s own pages, so the public sample's cover and its linen-shirt finding
 * show the store the way a real review shows a site: as its stored screens. Made up entirely (no real brand, product,
 * photo or asset; shapes are CSS), rendered by review-sample.ts and stored in the sample's in-memory screenshots table,
 * then read back through gatherFacts like any site's captures.
 */
const shell = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
* { box-sizing: border-box; margin: 0; } body { font-family: Georgia, serif; background: #faf7f2; color: #2b2620; }
header { display: flex; align-items: center; justify-content: space-between; padding: 18px 28px; background: #fff; border-bottom: 1px solid #e8e1d6; }
.logo { font-size: 24px; letter-spacing: .02em; } nav { display: flex; gap: 22px; font: 14px Arial, sans-serif; color: #6b6156; }
.bar { background: #2f4a3a; color: #f3efe7; font: 13px Arial, sans-serif; text-align: center; padding: 8px; }
.hero { display: grid; grid-template-columns: 1.1fr 1fr; gap: 0; min-height: 360px; }
.hero .copy { padding: 56px 48px; } .hero h1 { font-size: 46px; line-height: 1.05; font-weight: 400; }
.hero p { font: 16px Arial, sans-serif; color: #6b6156; margin-top: 16px; line-height: 1.5; }
.btn { display: inline-block; margin-top: 24px; background: #2f4a3a; color: #fff; font: 15px Arial, sans-serif; padding: 13px 22px; border-radius: 3px; }
.art { background: linear-gradient(135deg, #d9c9b0, #b9a383); position: relative; }
.art::after { content: ''; position: absolute; left: 30%; top: 18%; width: 40%; height: 64%; background: #efe6d6; border-radius: 46% 46% 6% 6%; box-shadow: 0 18px 40px rgba(0,0,0,.18); }
.grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 18px; padding: 28px; }
.card .pic { aspect-ratio: 4 / 5; border-radius: 4px; } .card b { display: block; font: 600 14px Arial, sans-serif; margin-top: 10px; }
.card span { font: 14px Arial, sans-serif; color: #6b6156; }
.p1 { background: #cbb89a; } .p2 { background: #a9b8a4; } .p3 { background: #d8cfc2; } .p4 { background: #9fb1c2; }
.product .pic { height: 470px; background: linear-gradient(160deg, #e9dfcf, #cdbb9f); }
.product .info { padding: 22px; } .product h2 { font-size: 26px; font-weight: 400; } .product .price { font: 600 20px Arial, sans-serif; margin-top: 8px; }
.product .sizes { display: flex; gap: 8px; margin-top: 16px; } .product .sizes i { font: 14px Arial, sans-serif; border: 1px solid #cfc6b8; padding: 8px 12px; font-style: normal; }
.product .add { display: block; text-align: center; margin-top: 18px; }
@media (max-width: 500px) { nav { display: none; } .hero { grid-template-columns: 1fr; } .hero .copy { padding: 30px 22px; } .hero h1 { font-size: 34px; }
  .art { height: 260px; } .grid { grid-template-columns: repeat(2, 1fr); padding: 18px; } }
</style></head><body>${body}</body></html>`;

const header = '<div class="bar">Free delivery on orders over 200</div><header><div class="logo">Demo store</div><nav><span>New in</span><span>Linen</span><span>Home</span><span>Journal</span></nav><span>Bag (0)</span></header>';

export const SAMPLE_STORE_HOME = shell(`${header}<section class="hero"><div class="copy"><h1>Linen for the warm months</h1>
<p>Shirts, dresses and bedding in washed linen, cut in small runs.</p><span class="btn">Shop linen</span></div><div class="art"></div></section>
<section class="grid">${['Linen shirt', 'Linen dress', 'Linen throw', 'Linen pillowcase'].map((t, i) => `<div class="card"><div class="pic p${i + 1}"></div><b>${t}</b><span>${[189, 249, 159, 79][i]}</span></div>`).join('')}</section>`);

/** The product page the sample's seed made sell below its kind, as its finding shows it on a phone. */
export const SAMPLE_STORE_SHIRT = shell(`${header}<section class="product"><div class="pic"></div><div class="info"><h2>Linen shirt</h2><div class="price">189</div>
<div class="sizes"><i>S</i><i>M</i><i>L</i><i>XL</i></div><span class="btn add">Add to cart</span></div></section>`);

/** The captures the sample stores: the home page on a desktop and a phone, and the linen shirt on a phone. */
export const SAMPLE_SCREENS = [
  { path: '/', device: 'desktop', html: SAMPLE_STORE_HOME, viewport: { width: 1280, height: 800 } },
  { path: '/', device: 'mobile', html: SAMPLE_STORE_HOME, viewport: { width: 390, height: 844 } },
  { path: '/products/linen-shirt', device: 'mobile', html: SAMPLE_STORE_SHIRT, viewport: { width: 390, height: 844 } },
] as const;
