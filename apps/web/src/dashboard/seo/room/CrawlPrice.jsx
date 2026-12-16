import * as React from 'react';
import PropTypes from 'prop-types';
import Typography from '@mui/material/Typography';
import { crawlCharge } from '../../../../../../packages/db/src/plans';
import { crawlQuoteLine } from './screens/research/quote';
import { CRAWL_DEFAULT } from '../../../../seo-crawl-defaults.mjs';

/** The server crawls up to this many pages when the site has chosen none (seo-crawl-config.mjs crawlPages; CVL-872: 5,000). */
export const DEFAULT_CRAWL_PAGES = CRAWL_DEFAULT.maxPages;

/**
 * Before the press (DESIGN §9): what is left of the plan's pages, said beside the crawl button (CVL-448: never credits).
 * CVL-872 (c): given `buy` (Site audit's quote only: its BuyPages), it follows a line whose crawl is bigger than the pages left.
 */
export default function CrawlPrice({ maxPages = null, pagesLeft = null, buy = null }) {
  const pages = maxPages || DEFAULT_CRAWL_PAGES;
  const line = crawlQuoteLine(pages, pagesLeft);
  if (!line) return null;
  return (
    <>
      <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block' }}>{line}</Typography>
      {buy && crawlCharge(pages, pagesLeft) > 0 ? buy : null}
    </>
  );
}
CrawlPrice.propTypes = { maxPages: PropTypes.number, pagesLeft: PropTypes.number, buy: PropTypes.node };
