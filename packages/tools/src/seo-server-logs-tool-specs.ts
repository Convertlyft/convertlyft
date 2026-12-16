/**
 * CVL-461 S49: the SEO room's Server logs through MCP — the same read GET /seo/logs answers with
 * (apps/web/seo-logs.mjs readLogs). APPENDED, NEVER SHUFFLED (route-lock.json).
 */
import type { ToolSpec } from './spec';
import { anyObj, arr, int, num, obj, result, str, t, type ToolOutputSchema } from './output-schema-kit';

export const SEO_SERVER_LOGS_SPEC: ToolSpec = {
  name: 'cvl_seo_server_logs', title: 'What crawlers asked the site for, from its server logs',
  description:
    'What the access logs the owner uploaded in the SEO room (Pages › Server logs) say, the same read the screen shows: one answer sentence, the uploaded days (window, UTC, up to 90), ' +
    'requests per Google crawler by answer (verified by Google’s own reverse-and-forward DNS check, unverified when it could not be checked, fake when the address is not Google’s), ' +
    'the status codes verified Googlebot was served (status_mix), crawl waste (verified Googlebot requests for errors, redirects, pages that ask not to be indexed, and parameter copies, each with its addresses), ' +
    'and orphans: pages Google asks for that no page of the latest crawl links to. A part the service could not work out carries why instead of a number, never a zero. ' +
    'bots, never_hit and no_page_served (when present): every crawler in the log — Googlebot, Bingbot (DNS-checked), OpenAI’s and Perplexity’s crawlers (checked against the address lists they publish), ClaudeBot (never checkable) — with its requests by answer, and from verified requests only the addresses read, status mix, requests per day and pages the latest crawl never found; of the indexable pages the latest crawl got (2xx), never_hit lists those no verified Googlebot or Bingbot request asked for, and no_page_served those they asked for but only ever got an error or a redirect (with the codes); other search engines are not checked. ' +
    'No client address or raw line is ever stored or returned. Measured from the uploaded logs. Reads only; buys nothing.',
  inputSchema: { type: 'object', properties: {} },
  class: 'read', surfaces: ['mcp', 'rest'], scopes: ['reports:read'],
};

const answers = obj({ verified: int, unverified: int, fake: int }, ['verified', 'unverified', 'fake']);
const can = (props: Record<string, any>) => obj({ assessed: { type: 'boolean' }, why: t('string', 'null'), ...props }, ['assessed']);

export const SEO_SERVER_LOGS_OUTPUT_SCHEMAS: Record<string, ToolOutputSchema> = {
  cvl_seo_server_logs: result({
    answer: str, evidence: str, site: t('string', 'null'),
    window: { ...obj({ from: str, to: str, days: int, time_zone: str }, ['from', 'to', 'days', 'time_zone']), ...t('object', 'null') },
    coverage: t('object', 'null'),
    requests: obj({ googlebot: answers, google_other: answers }),
    status_mix: arr(obj({ status: int, hits: int, share: num }, ['status', 'hits'])),
    waste: anyObj,
    orphans: can({ count: t('integer', 'null'), hits: t('integer', 'null'), urls: arr(obj({ url: str, hits: int }, ['url', 'hits'])) }),
    crawl: t('object', 'null'),
    bots: arr(obj({ family: str, label: str, verified: int, unverified: int, fake: int, urls: int,
      status_mix: arr(obj({ status: int, hits: int }, ['status', 'hits'])), days: arr(obj({ day: str, hits: int }, ['day', 'hits'])), not_in_crawl: anyObj },
    ['family', 'label', 'verified', 'unverified', 'fake'])),
    never_hit: can({ count: t('integer', 'null'), urls: arr(str) }),
    no_page_served: can({ count: t('integer', 'null'), urls: arr(obj({ url: str, statuses: arr(int) }, ['url', 'statuses'])) }),
  }, ['answer', 'evidence', 'window', 'requests']),
};
