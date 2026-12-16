import * as React from 'react';
import PropTypes from 'prop-types';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Typography from '@mui/material/Typography';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import SeoTable from './SeoTable';

/**
 * PAGES › SERVER LOGS — EVERY CRAWLER, AND THE PAGES NO SEARCH ENGINE ASKED FOR (CVL-461 S48, seo_log_bots).
 *
 * Shown only when GET /seo/logs sends `bots` (the flag is on). Every figure is a field of the payload
 * (seo-logs-view.mjs botsView); where the service could not answer it sends a reason, and the reason is printed.
 */

const count = (n) => Number(n).toLocaleString('en-US');
const Quiet = ({ children, sx }) => <Typography variant="body2" sx={{ color: 'text.secondary', ...sx }}>{children}</Typography>;
Quiet.propTypes = { children: PropTypes.node, sx: PropTypes.object };

const errors = (b) => b.statusMix.filter((s) => s.status >= 400).reduce((a, s) => a + s.hits, 0);

export function BotsCard({ bots }) {
  return (
    <Card variant="outlined" component="section" aria-label="Which crawlers read your site">
      <CardContent>
        <Typography variant="subtitle1" component="h3" sx={{ mb: 1 }}>Which crawlers read your site</Typography>
        <Quiet sx={{ mb: 1 }}>
          Each claim is checked the way its company says to: Google and Bing by looking the address up, OpenAI and
          Perplexity against the address lists they publish. Anthropic publishes no list we can read, so ClaudeBot
          is always “could not be checked”. Addresses, errors and pages are counted from verified requests only.
        </Quiet>
        <SeoTable
          exportName="crawlers-in-log.csv"
          phone="rows"
          label="Which crawlers read your site"
          rowKey={(row) => row.family}
          columns={[
            { key: 'label', label: 'Crawler', value: (row) => row.label },
            { key: 'verified', label: 'Verified', align: 'right', value: (row) => row.verified },
            { key: 'unverified', label: 'Could not be checked', align: 'right', value: (row) => row.unverified },
            { key: 'fake', label: 'Not that crawler', align: 'right', value: (row) => row.fake },
            { key: 'urls', label: 'Addresses read', align: 'right', value: (row) => row.urls },
            { key: 'errors', label: 'Answered with an error', align: 'right', value: (row) => errors(row) },
            {
              key: 'notInCrawl', label: 'Pages the crawl never found', align: 'right',
              value: (row) => (row.notInCrawl.assessed ? row.notInCrawl.count : 'Can’t say yet'),
            },
          ]}
          rows={bots}
        />
        <Accordion variant="outlined" disableGutters sx={{ mt: 1 }}>
          <AccordionSummary expandIcon={<ExpandMoreIcon />}>
            <Typography variant="body2">Verified requests per day</Typography>
          </AccordionSummary>
          <AccordionDetails>
            <SeoTable
              exportName="crawlers-per-day.csv"
              phone="rows"
              label="Verified requests per day"
              rowKey={(row) => row.day}
              columns={[
                { key: 'day', label: 'Day (UTC)', value: (row) => row.day },
                ...bots.map((b) => ({ key: b.family, label: b.label, align: 'right', value: (row) => row[b.family] })),
              ]}
              rows={(bots[0]?.days ?? []).map(({ day }) => ({
                day, ...Object.fromEntries(bots.map((b) => [b.family, b.days.find((d) => d.day === day)?.hits ?? 0])),
              }))}
            />
          </AccordionDetails>
        </Accordion>
      </CardContent>
    </Card>
  );
}
BotsCard.propTypes = { bots: PropTypes.array.isRequired };

/** One of the two lists, or the reason it can't be read. */
function PageList({ list, empty, said, exportName, label, codes = false }) {
  if (!list.assessed) return <Quiet>{list.why}</Quiet>;
  if (list.count === 0) return <Quiet>{empty}</Quiet>;
  return (
    <>
      <Quiet sx={{ mb: 1 }}>
        {said(list.count)}
        {list.count > list.urls.length ? ` The first ${count(list.urls.length)} are listed below and in the export.` : ''}
      </Quiet>
      <SeoTable
        exportName={exportName}
        phone="rows"
        label={label}
        rowKey={(row) => row.url}
        filterPlaceholder="Filter by address"
        columns={[
          { key: 'url', label: 'Address', value: (row) => row.url },
          ...(codes ? [{ key: 'statuses', label: 'What they got', value: (row) => row.statuses.join(', ') }] : []),
        ]}
        rows={list.urls.map((u) => (typeof u === 'string' ? { url: u } : u))}
      />
    </>
  );
}
PageList.propTypes = {
  list: PropTypes.object.isRequired, empty: PropTypes.string.isRequired, said: PropTypes.func.isRequired,
  exportName: PropTypes.string.isRequired, label: PropTypes.string.isRequired, codes: PropTypes.bool,
};

const pages = (n) => `${count(n)} page${n === 1 ? '' : 's'}`;

/** Only what the uploaded logs prove, for the two engines checked, from verified requests. */
export function NeverHit({ neverHit, noPageServed }) {
  return (
    <Card variant="outlined" component="section" aria-label="Pages Googlebot and Bingbot did not get">
      <CardContent>
        <Typography variant="subtitle1" component="h3" sx={{ mb: 1 }}>Pages Googlebot and Bingbot did not get</Typography>
        <Quiet sx={{ mb: 1.5 }}>
          Pages the latest crawl got (a 2xx answer) and that can be indexed, read against the verified Googlebot and
          Bingbot requests in your uploaded logs. Other search engines are not checked.
        </Quiet>
        <Typography variant="body2" component="h4" sx={{ fontWeight: 600, mb: 0.5 }}>Not asked for</Typography>
        <PageList
          list={neverHit}
          label="Pages not asked for by verified Googlebot or Bingbot"
          exportName="pages-not-asked-for-by-googlebot-or-bingbot.csv"
          empty="Every such page was asked for by a verified Googlebot or Bingbot request in your uploaded logs."
          said={(n) => `${pages(n)} that no verified Googlebot or Bingbot request in your uploaded logs asked for. Link to the ones that matter from pages that are read, and list them in your sitemap.`}
        />
        <Typography variant="body2" component="h4" sx={{ fontWeight: 600, mt: 2, mb: 0.5 }}>Asked for, but never got the page</Typography>
        <PageList
          list={noPageServed}
          codes
          label="Pages verified Googlebot or Bingbot asked for and never got"
          exportName="pages-googlebot-or-bingbot-never-got.csv"
          empty="No such page was answered only with errors or redirects to a verified Googlebot or Bingbot request."
          said={(n) => `${pages(n)} the latest crawl got, but that answered every verified Googlebot or Bingbot request in your uploaded logs with an error or a redirect. Find out why your server answered them that way.`}
        />
      </CardContent>
    </Card>
  );
}
NeverHit.propTypes = { neverHit: PropTypes.object.isRequired, noPageServed: PropTypes.object.isRequired };
