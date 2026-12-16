/**
 * THE WHY LINE — what a reading rests on, said as PAGE FACTS the owner can check for themselves
 * ("Has a price and an Add to cart button", "Address starts with /collections/"). Never how the
 * product decided: no method word, no strength, no source (GLOBAL-CONSTRAINTS "Words").
 *
 * A fact code is either one of FACT_CODES or a prefix with a value:
 *   address_under:<path/>   the address starts with <path/>
 *   address_has:<path/>     the address contains <path/> (a locale segment or a parent came first)
 *   address_is:<path>       the address is exactly <path>
 *   address_word:<word>     a word of the address (decoded, so Arabic reads as Arabic)
 *   schema:<Type>           the page's own schema.org markup names <Type>
 * A code this file does not know is skipped, never printed raw.
 */

export const FACT_CODES = [
  'address_is_home', 'has_price', 'has_add_to_cart', 'has_password_field',
  'has_booking_widget', 'whatsapp_in_page', 'phone_in_page', 'page_bits',
] as const;

/**
 * Facts about the SITE, not the page: true of every page of it, so they say nothing about why THIS
 * page is its type. Kept with a reading (the platform convention rests on them), never in its line.
 */
export const SITE_FACT_CODES = ['on_shopify'] as const;
const SITE_FACTS: ReadonlySet<string> = new Set(SITE_FACT_CODES);

const FIXED: Record<string, string> = {
  address_is_home: 'The address is the home page',
  has_price: 'Has a price',
  has_add_to_cart: 'Has an Add to cart button',
  has_password_field: 'Has a password box',
  has_booking_widget: 'Has a booking calendar',
  whatsapp_in_page: 'WhatsApp link in the page',
  phone_in_page: 'Phone link in the page',
  // CVL-444 S34: the crawler's page-type tree, which reads only how the page is built and what it says.
  page_bits: 'Read from how the page is built and what it says',
};

/** What a schema.org type says the page is, in the owner's words. */
const SCHEMA_SAYS: Record<string, string> = {
  Product: 'a product page',
  CollectionPage: 'a category page',
  OfferCatalog: 'a category page',
  ItemList: 'a category page',
  ContactPage: 'a contact page',
  AboutPage: 'an about page',
  Blog: 'a blog',
  BlogPosting: 'an article',
  Article: 'an article',
  NewsArticle: 'an article',
  Service: 'a service',
};

function sentence(code: string): string | null {
  if (FIXED[code]) return FIXED[code]!;
  const colon = code.indexOf(':');
  if (colon < 0) return null;
  const kind = code.slice(0, colon);
  const value = code.slice(colon + 1);
  if (!value) return null;
  switch (kind) {
    case 'address_under': return `Address starts with ${value}`;
    case 'address_has': return `Address contains ${value}`;
    case 'address_is': return `Address is ${value}`;
    case 'address_word': return `The address says “${value}”`;
    case 'schema': return SCHEMA_SAYS[value] ? `The page’s markup calls it ${SCHEMA_SAYS[value]}` : null;
    default: return null;
  }
}

/** The codes of one reading, as one line of sentences. Two pairs read better as one sentence. */
export function whyLine(codes: readonly string[]): string {
  const have = new Set(codes);
  const out: string[] = [];
  for (const code of codes) {
    if (SITE_FACTS.has(code)) continue;
    if (code === 'has_add_to_cart' && have.has('has_price')) continue;
    if (code === 'phone_in_page' && have.has('whatsapp_in_page')) continue;
    if (code === 'has_price' && have.has('has_add_to_cart')) { out.push('Has a price and an Add to cart button'); continue; }
    if (code === 'whatsapp_in_page' && have.has('phone_in_page')) { out.push('WhatsApp and phone links in the page'); continue; }
    const s = sentence(code);
    if (s) out.push(s);
  }
  return out.length ? `${out.join('. ')}.` : '';
}
