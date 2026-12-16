import PropTypes from 'prop-types';
import Accordion from '@mui/material/Accordion';
import AccordionDetails from '@mui/material/AccordionDetails';
import AccordionSummary from '@mui/material/AccordionSummary';
import Box from '@mui/material/Box';
import Card from '@mui/material/Card';
import FormControlLabel from '@mui/material/FormControlLabel';
import Radio from '@mui/material/Radio';
import RadioGroup from '@mui/material/RadioGroup';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import useMediaQuery from '@mui/material/useMediaQuery';
import { Pill } from '../kit';
import { TAP_SX } from '../action';
import { fmtNum } from '../format';
import { Count, itemLabel } from './BriefDrawer';
import { RESULTS, SEO_BRIEFS as BW } from '../../../../../../../packages/db/src/owner-words';
import { FILL_SLOT_RE } from '../briefCopy';

const plural = (n, one, many) => `${fmtNum(n)} ${n === 1 ? one : many}`;
/** S26 design (app-13): the steps that let search engines and AI agents read the page — steps to take, not a reading. */
const MACHINE_READY = ['Sitemap lists the page with its date', 'robots.txt allows the page', 'Request indexing in Search Console',
  'WebMCP for the contact form (early, AI agents only)', 'llms.txt (optional, no proven effect)'];

/** One block of the brief: a card on a computer, a closed accordion on a phone (app-20). */
function Block({ title, children, testid, sx = {} }) {
  const phone = useMediaQuery((t) => t.breakpoints.down('sm'));
  if (phone) {
    return (
      <Accordion disableGutters variant="outlined" data-brief={testid} sx={{ '&:before': { display: 'none' } }}>
        <AccordionSummary expandIcon={<span aria-hidden="true">⌄</span>} sx={{ minHeight: 48 }}><Typography sx={{ fontWeight: 600 }}>{title}</Typography></AccordionSummary>
        <AccordionDetails>{children}</AccordionDetails>
      </Accordion>
    );
  }
  return (
    <Card variant="outlined" data-brief={testid} sx={{ p: 2, minWidth: 0, ...sx }}>
      <Typography component="h3" sx={{ fontWeight: 600, mb: 0.75 }}>{title}</Typography>
      {children}
    </Card>
  );
}
Block.propTypes = { title: PropTypes.string.isRequired, children: PropTypes.node, testid: PropTypes.string, sx: PropTypes.object };

/**
 * CVL-388 S26 (grill Q26, design app-13 / app-20 phone): the brief's body — four fact cards (why this page, the
 * searches to win, the top pages' benchmark said estimated, what to keep), then the title options with a radio and
 * a character count, the description, the outline | Do + Check (ticked by the next crawl, S27), the writer note
 * (the [Fill in: …] slots only the owner can fill) and the machine-ready checklist. Facts from seo-brief-facts.mjs.
 */
export default function BriefFacts({ b, titles, title, onTitle, metas, onAudit = null, writer = false }) {
  const why = b.why;
  const bm = b.benchmark;
  const s = b.suggestions ?? {};
  const R = RESULTS[why?.siteType] ?? RESULTS.unknown;
  const keep = (b.searches ?? []).filter((x) => x.keep);
  const checklist = b.checklist ?? [];
  const slots = [...new Set(JSON.stringify([s.body ?? [], s.faq ?? []]).match(FILL_SLOT_RE) ?? [])];
  const rate = why?.rate?.visits ? Math.round((why.rate.results / why.rate.visits) * 100) : null;
  const lead = (b.searches ?? [])[0];
  return (
    <Stack spacing={2} sx={{ mb: 2 }}>
      {/* CVL-482 final walk: the cards fit where they sit (4 on a full page, 2 in the drawer), and a long word wraps, never clips. */}
      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', sm: 'repeat(auto-fit, minmax(200px, 1fr))' }, overflowWrap: 'anywhere' }}>
        {/* CVL-479 (supersedes #1359): an invited writer gets the brief, not the site's own numbers: the cards that read
            them (why this page, what to keep) are left out rather than shown empty. */}
        {writer ? null : <Block title={BW.whyThisPage} testid="why">
          {why ? (
            <Typography variant="body2">
              {rate != null ? `${rate}% of visits ${R.did} (${fmtNum(why.rate.results)} of ${fmtNum(why.rate.visits)} ${why.rate.estimated ? 'to the site' : 'to this page'}, 56 days)` : null}
              {lead?.position != null ? ` · position ${lead.position}` : ''}
              {why.views == null ? ` · ${BW.noSearchConsole}` : ` · shown ${plural(why.views, 'time', 'times')} on Google in 28 days, ${plural(why.clicks, 'visit', 'visits')}`}
            </Typography>
          ) : <Typography variant="body2" sx={{ color: 'text.secondary' }}>{BW.newPage}: no Google numbers of its own yet.</Typography>}
        </Block>}
        <Block title={BW.searchesThisPage} testid="searches">
          {(b.searches ?? []).length ? (
            <>
              <Typography variant="body2">{b.searches.map((x) => `${x.query} (${plural(x.impressions, 'view', 'views')}${x.position != null ? `, at ${x.position}` : ''})`).join(' · ')}</Typography>
              {/* R-S24-D01: beside the page's own Google numbers, why the listed searches add up to less. */}
              {why && why.views != null ? <Typography variant="body2" sx={{ color: 'text.secondary', mt: 0.5 }} data-brief-note="private-searches">{BW.privateSearches}</Typography> : null}
            </>
          ) : <Typography variant="body2">{b.keyword}</Typography>}
        </Block>
        <Block title={BW.topPagesDo} testid="benchmark">
          {bm ? (
            <Typography variant="body2">
              {bm.words ? `Top ${bm.words.of} pages ${fmtNum(bm.words.min)}–${fmtNum(bm.words.max)} words, median ${fmtNum(bm.words.median)} (${BW.wordsEstimate}) · ` : ''}
              {`${bm.answerQuestions} of ${bm.pages} answer questions · ${bm.searchInTitle} of ${bm.pages} say “${b.keyword}” in the title`}
              {bm.yours != null ? ` · yours ${fmtNum(bm.yours)} words` : ''}
              {bm.schema.length ? ` · ${bm.schema.map((x) => `${x.type} ${x.pages} of ${bm.pages}`).join(', ')}` : ''}
            </Typography>
          ) : <Typography variant="body2" sx={{ color: 'text.secondary' }}>No top page could be read.</Typography>}
        </Block>
        {writer ? null : <Block title={BW.whatToKeep} testid="keep">
          <Typography variant="body2">{keep.length ? `${keep.map((x) => `“${x.query}”`).join(', ')}: ${BW.keepNote}` : BW.keepNone}</Typography>
        </Block>}
      </Box>

      <Box sx={{ display: 'grid', gap: 2, gridTemplateColumns: { xs: '1fr', md: 'repeat(2, minmax(0, 1fr))' }, alignItems: 'start' }}>
        <Stack spacing={2} sx={{ minWidth: 0 }}>
          {titles.length ? (
            <Block title={`${BW.metaTitle}${title ? ` ${title.length}/60` : ''}`} testid="titles">
              <RadioGroup aria-label={BW.metaTitle} value={title ?? ''} onChange={(e) => onTitle(e.target.value)}>
                {titles.map((t) => (
                  <FormControlLabel key={t} value={t} control={<Radio size="small" />} sx={{ alignItems: 'center', mr: 0, '& .MuiFormControlLabel-label': { flexGrow: 1, minWidth: 0 } }}
                    label={<Stack direction="row" spacing={1} sx={{ alignItems: 'center' }}><Typography variant="body2" sx={{ flexGrow: 1, overflowWrap: 'anywhere' }}>{t}</Typography><Count kind="title" text={t} /></Stack>} />
                ))}
              </RadioGroup>
            </Block>
          ) : null}
          {metas.length ? (
            <Block title={BW.metaDescription} testid="meta">
              {metas.map((m) => <Stack key={m} direction="row" spacing={1} sx={{ alignItems: 'center' }}><Typography variant="body2" sx={{ flexGrow: 1, overflowWrap: 'anywhere' }}>{m}</Typography><Count kind="meta" text={m} /></Stack>)}
            </Block>
          ) : null}
          {(s.outline ?? []).length ? (
            <Block title={BW.outline} testid="outline">
              <Box component="ol" sx={{ m: 0, pl: 3 }}>
                {s.outline.map((h, i) => <Typography component="li" variant="body2" key={`${i}:${h}`}>{i === 0 ? `H1: ${h}` : h}</Typography>)}
                {(s.questions ?? []).map((q) => <Typography component="li" variant="body2" key={`faq:${q}`}>FAQ: {q}</Typography>)}
              </Box>
            </Block>
          ) : null}
        </Stack>
        <Stack spacing={2} sx={{ minWidth: 0 }}>
          <Block title={BW.doCheck} testid="do-check">
            {checklist.length ? (
              <Stack component="ul" spacing={0.75} sx={{ m: 0, p: 0, listStyle: 'none' }}>
                {checklist.slice(0, 5).map((c) => (
                  <Stack component="li" key={`${c.kind}:${c.item}`} direction="row" spacing={1} sx={{ alignItems: 'flex-start' }}>
                    <Box aria-hidden="true" sx={{ flex: 'none', width: 16, height: 16, mt: 0.25, border: '1.5px solid', borderColor: 'text.secondary', borderRadius: 0.5 }} />
                    <Typography variant="body2" sx={{ flexGrow: 1, minWidth: 0 }}>{itemLabel(c)}</Typography>
                    <Pill>{c.agree} of {c.of} pages</Pill>
                    {b.page ? <Pill tone="error" title="Your page does not have this">yours ✕</Pill> : null}
                  </Stack>
                ))}
                {checklist.length > 5 ? <Typography component="li" variant="caption" sx={{ color: 'text.secondary' }}>and {checklist.length - 5} {BW.moreToDo}</Typography> : null}
              </Stack>
            ) : <Typography variant="body2" sx={{ color: 'text.secondary' }}>{b.page ? 'Your page already covers what most top pages agree on.' : 'You have no page for this yet — build it from the outline.'}</Typography>}
            <Typography variant="caption" sx={{ display: 'block', color: 'text.secondary', mt: 1 }}>{BW.doCheckNote}</Typography>
          </Block>
          <Block title={BW.writerNote} testid="writer-note">
            {slots.length ? <Stack spacing={0.25}>{slots.map((x) => <Typography key={x} variant="body2">{x}</Typography>)}</Stack>
              : <Typography variant="body2" sx={{ color: 'text.secondary' }}>{BW.nothingToFill}</Typography>}
          </Block>
          <Block title={BW.machineReady} testid="machine-ready">
            <Typography variant="body2">{MACHINE_READY.join(' · ')}</Typography>
            {onAudit ? <Typography variant="caption" sx={{ display: 'block', mt: 0.5 }}><Box component="button" type="button" onClick={onAudit} sx={{ p: 0, border: 0, bgcolor: 'transparent', color: 'primary.main', cursor: 'pointer', textDecoration: 'underline', font: 'inherit', display: 'inline-flex', alignItems: 'center', ...TAP_SX }}>See it in Site audit</Box></Typography> : null}
          </Block>
        </Stack>
      </Box>
    </Stack>
  );
}
BriefFacts.propTypes = {
  b: PropTypes.object.isRequired, titles: PropTypes.array.isRequired, title: PropTypes.string, onTitle: PropTypes.func.isRequired,
  metas: PropTypes.array.isRequired, onAudit: PropTypes.func, writer: PropTypes.bool,
};
