import * as React from 'react';
import PropTypes from 'prop-types';
import Alert from '@mui/material/Alert';
import Box from '@mui/material/Box';
import Button from '@mui/material/Button';
import Card from '@mui/material/Card';
import CardContent from '@mui/material/CardContent';
import Stack from '@mui/material/Stack';
import TextField from '@mui/material/TextField';
import Typography from '@mui/material/Typography';
import { listCrawlSize, readUrlList, skippedLine } from '../../../seo-url-list.mjs';
import { seoAction, seoActionLine, seoFailure, seoFailureLine } from './seoApi';
import { ActionButton } from './room/action';
import CrawlPrice from './room/CrawlPrice';

/**
 * CRAWL A LIST OF ADDRESSES (S26) — paste them, or choose a file.
 *
 * The crawler opens exactly the addresses on the list, checks each one as fully
 * as a crawl of the site would, and follows no link on them. It is how an owner
 * looks again at the pages they just changed without waiting on the whole site.
 *
 * THE FORM CHECKS WITH THE SAME FUNCTION THE SERVER DOES (seo-url-list.mjs):
 * what it says it will send is what is sent — the count, the lines it left out
 * and why, the repeats it counted once. The press names the count, and is off
 * while any crawl runs, for the same reason "Crawl the site" is.
 *
 * A FILE IS READ INTO THE BOX, not sent behind it, so the owner sees the list
 * that will be crawled and can change it. A spreadsheet export works as it is:
 * its Address or URL column is read.
 */

/** The largest file the form reads: a megabyte. A spreadsheet of five hundred
 *  addresses with a dozen columns beside them is well under it, and a larger
 *  file would be read whole into the page to find at most that many. */
const MAX_FILE_BYTES = 1_000_000;

const addresses = (n) => `${n.toLocaleString()} ${n === 1 ? 'address' : 'addresses'}`;

/** What the press says. */
function pressLabel(read, crawling) {
  if (crawling) return 'Crawl running…';
  if (!read.ok) return 'Crawl the list';
  return read.urls.length === 1 ? 'Crawl this address' : `Crawl these ${addresses(read.urls.length)}`;
}

export function ListCrawlForm({ site, busy, crawling, line, onSubmit, initialText = '', pagesLeft = null }) {
  const [text, setText] = React.useState(initialText);
  const [fileProblem, setFileProblem] = React.useState(null);
  const fileInput = React.useRef(null);
  const read = readUrlList(text, site);
  const leftOut = skippedLine(read);
  const canCrawl = read.ok && !busy && !crawling;

  const onFile = async (event) => {
    const file = event.target.files?.[0];
    // Cleared so choosing the same file again, after editing the box, reads it again.
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setFileProblem(`That file is larger than ${(MAX_FILE_BYTES / 1_000_000).toLocaleString()} MB, so it was `
        + 'not read. Save just the addresses and choose that file instead.');
      return;
    }
    setFileProblem(null);
    setText(await file.text());
  };

  const status = read.urls.length > 0
    ? `${addresses(read.urls.length)} ready to crawl${leftOut ? ` · ${leftOut}` : ''}`
    : leftOut;

  return (
    <Card variant="outlined">
      <CardContent>
        <Typography variant="h6">Crawl a list of addresses</Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
          Paste the addresses of pages on your site, or choose a .txt or .csv file. Only those pages are
          opened and checked, and no link on them is followed.
        </Typography>

        {/* NO SITE ON RECORD, NOTHING TO OFFER: a list is checked against the
            site, so with none there is no box to fill and no press. */}
        {site ? (
          <>
            <TextField
              label="Addresses, one per line"
              multiline
              minRows={4}
              maxRows={12}
              fullWidth
              value={text}
              onChange={(event) => setText(event.target.value)}
              sx={{ mt: 1.5 }}
            />
            <Stack direction="row" spacing={1.5} sx={{ alignItems: 'center', flexWrap: 'wrap', rowGap: 0.5, mt: 1 }}>
              {/* A real button that opens the picker: a <label> dressed as a
                  button is a role axe refuses on that element. */}
              <Button variant="text" onClick={() => fileInput.current?.click()}>Choose a file</Button>
              <input
                ref={fileInput}
                hidden
                type="file"
                accept=".txt,.csv,text/plain,text/csv"
                onChange={onFile}
              />
              {status ? (
                <Typography variant="body2" sx={{ color: 'text.secondary' }} role="status">{status}</Typography>
              ) : null}
            </Stack>
          </>
        ) : null}
        {read.reason || fileProblem ? (
          <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
            {fileProblem ?? read.reason}
          </Typography>
        ) : null}
        {site ? (
          <Box sx={{ mt: 1.5 }}>
            {/* CVL-482 3.6 (owner Q8): a Long press, and what it uses is said before it (each page read is one of the
                month's pages, as a crawl of the site is). */}
            <ActionButton kind="long" variant="contained" disabled={!canCrawl} label={pressLabel(read, crawling)} run={() => onSubmit(read.urls)} />
            {read.ok ? <CrawlPrice maxPages={read.urls.length} pagesLeft={pagesLeft} /> : null}
          </Box>
        ) : null}
        {line ? <Alert severity={line.severity} sx={{ mt: 1.5 }}>{line.text}</Alert> : null}
      </CardContent>
    </Card>
  );
}
ListCrawlForm.propTypes = {
  /** The workspace's site address on record; null when there is none. */
  site: PropTypes.string,
  busy: PropTypes.bool,
  /** A crawl of this site is running: the press waits for it. */
  crawling: PropTypes.bool,
  line: PropTypes.object,
  /** Called with the checked addresses. */
  onSubmit: PropTypes.func.isRequired,
  initialText: PropTypes.string,
  /** The month's pages left (GET /seo/room pagesLeft), said before the press; null says nothing. */
  pagesLeft: PropTypes.number,
};

/**
 * A FINISHED LIST CRAWL, SAID AS ONE. Its findings are about the listed pages
 * only, and everything that needs a page off the list — the site's links
 * (orphan pages, click depth), a canonical or language version it names — the
 * crawler left unmeasured. Said here once, so the same room does not read as
 * an audit of the site, and never "opened": the count is the LIST, the
 * crawler's own record of it (`summary.run.config.listUrls`), and the page
 * count beside it is what was read.
 */
export function ListCrawlNote({ summary }) {
  const n = listCrawlSize(summary);
  if (n == null) return null;
  return (
    <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
      {`A list crawl of ${addresses(n)}: no link on them was followed, so anything that needs a page off the `
        + 'list (orphan pages, click depth, a canonical or language version elsewhere) is not measured on it.'}
    </Typography>
  );
}
ListCrawlNote.propTypes = { summary: PropTypes.object };

export default function SeoListCrawl({ ws, site, crawling, onStarted, pagesLeft = null }) {
  const [busy, setBusy] = React.useState(false);
  const [line, setLine] = React.useState(null);

  const submit = async (urls) => {
    setBusy(true);
    setLine(null);
    const { status, body } = await seoAction('run-list-audit', ws, { urls });
    setBusy(false);
    const failure = seoFailure(status, body);
    if (failure) {
      setLine({ severity: 'warning', text: seoFailureLine(failure, body) });
      return false;
    }
    setLine({
      severity: body?.status === 'started' ? 'success' : 'warning',
      text: seoActionLine(body) ?? 'That did not complete. Nothing was crawled.',
    });
    if (body?.status === 'started') onStarted();
    return body?.status === 'started';
  };

  return <ListCrawlForm site={site} busy={busy} crawling={crawling} line={line} onSubmit={submit} pagesLeft={pagesLeft} />;
}

SeoListCrawl.propTypes = {
  ws: PropTypes.string.isRequired,
  site: PropTypes.string,
  crawling: PropTypes.bool,
  onStarted: PropTypes.func.isRequired,
  pagesLeft: PropTypes.number,
};
