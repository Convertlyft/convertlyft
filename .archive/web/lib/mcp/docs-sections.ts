import { sectionsOf, type DocSection } from '../../../../packages/db/src/docs-search';
import { aiBuilderPrompt } from '../../../../apps/connect-server/lib/install-prompt';
import { KPI_FIGURES } from '../composers/kpi-explain';
import { BUILDER_REVENUE_INSTRUCTIONS, SERVER_PURCHASE_INSTRUCTIONS } from '../snippet';
import { PUBLIC_SKILLS } from './skills.gen';
import { SKILL_URI_PREFIX } from './skills';

/**
 * Backlog 24 and 111 — what cvl_docs_search finds beside the public llms
 * files: the skills, the install guides and the metric definitions. Each is
 * read from the module that owns the text (the pinned skills, the install
 * prompt the dashboard hands out, the KPI definitions cvl_explain serves), so
 * the search quotes the product rather than a second copy of it.
 */

const KEY = 'YOUR_PUBLIC_KEY';

/** Stacks the install prompt places the tag for, by its own ids. */
const STACKS: ReadonlyArray<[id: string, label: string]> = [
  ['shopify', 'Shopify'],
  ['wordpress', 'WordPress'],
  ['webflow', 'Webflow'],
  ['wix', 'Wix'],
  ['squarespace', 'Squarespace'],
  ['framer', 'Framer'],
  ['nextjs', 'Next.js'],
  ['react', 'React'],
];

const INSTALL_SOURCE = 'install guide';
const KEY_NOTE = `${KEY} stands for the workspace's public key: the install room in the dashboard, and the MCP install_convertlyft prompt, give the line with it filled in.`;

function installSections(): DocSection[] {
  const out: DocSection[] = STACKS.map(([id, label]) => ({
    title: `Install Convertlyft on ${label}`,
    text: `${aiBuilderPrompt({ publicKey: KEY, template: null, stackId: id, siteUrl: null })}\n\n${KEY_NOTE}`,
    source: INSTALL_SOURCE,
    url: INSTALL_SOURCE,
  }));
  const shopify = out[0]!;
  shopify.text =
    `${shopify.text}\n\nShopify checkout and purchases: Shopify's checkout and thank-you pages do not run the theme's code, ` +
    'so the tag never loads there. A Shopify custom pixel (Shopify admin, Settings, Customer events) is the second paste that ' +
    `carries purchases; the install room shows it for a Shopify store.\n\n${BUILDER_REVENUE_INSTRUCTIONS}`;
  out.push({
    title: 'Send purchases from your server (lead-gen and offline sales)',
    text: `The Purchase stage can be posted from your server with the workspace's secret key:\n\n${SERVER_PURCHASE_INSTRUCTIONS}`,
    source: INSTALL_SOURCE,
    url: INSTALL_SOURCE,
  });
  return out;
}

function metricSections(): DocSection[] {
  return Object.entries(KPI_FIGURES).map(([name, m]) => ({
    title: `What counts as ${name.replace(/_/g, ' ')} (metric definition)`,
    text: [
      m.definition,
      m.numerator && m.denominator ? `Rate: ${m.numerator} divided by ${m.denominator}.` : '',
      `When it is withheld: ${m.withheld_when}`,
      'cvl_explain gives this definition over a real window.',
    ].filter(Boolean).join('\n'),
    source: 'cvl_explain',
    url: 'cvl_explain',
  }));
}

function skillSections(): DocSection[] {
  return PUBLIC_SKILLS.flatMap((skill) =>
    Object.entries(skill.files).flatMap(([file, text]) => {
      const uri = `${SKILL_URI_PREFIX}${skill.name}/${file}`;
      return sectionsOf(text, uri).map((s) => ({
        ...s,
        // The skill is named by the address, not the title: its name in every
        // title would count once per section and outrank the docs on its words.
        title: `${s.title} (skill)`,
        // Opened with cvl_skill_read, or as the resource at this address.
        url: uri,
      }));
    }),
  );
}

let built: DocSection[] | null = null;

/** Built once per process: every input is a constant. */
export function doorDocSections(): DocSection[] {
  if (built === null) built = [...installSections(), ...metricSections(), ...skillSections()];
  return built;
}
