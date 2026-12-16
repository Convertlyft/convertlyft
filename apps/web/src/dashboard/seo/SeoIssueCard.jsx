import * as React from 'react';
import PropTypes from 'prop-types';
import Box from '@mui/material/Box';
import ButtonBase from '@mui/material/ButtonBase';
import Chip from '@mui/material/Chip';
import Collapse from '@mui/material/Collapse';
import Link from '@mui/material/Link';
import Stack from '@mui/material/Stack';
import Typography from '@mui/material/Typography';
import ExpandMore from '@mui/icons-material/ExpandMore';
import { ISSUE_SEVERITY, SEVERITIES, tinted } from '../internals/severity';
import { pathOf } from './labels';
import { pixelPathOf } from './page-impact';

/**
 * ONE FINDING, ONE CARD (crawler S22) — the same card for every finding the
 * room may show: what it is, why it matters, how to fix it, the value on each
 * page, the layout it sits in, and whether the check is verified or
 * indicative. All the reading is issue-card.js; this only lays it out.
 *
 * The fix is GENERIC on purpose, never written for one site builder: the copy
 * table words each fix once, for any platform, and the card prints it as is.
 *
 * R3 — LAID OUT AS OPEN-SEO'S ISSUE ROW (`audit-results`, `audit-issue-
 * expanded`): one line per finding (its title, "N pages", a chevron) that
 * opens in place to what it is, how to fix it, and where it is, each page with
 * its value and the visits our tracker counted on it. Every sentence the card
 * carried is still here; only the always-open card went (brief: four cards of
 * 300 px or more could not be scanned). The body stays in the document while
 * closed, so a closed finding is still found by the browser's own search.
 */

/** What each proof means, in a sentence an owner can weigh. Every card is a
 *  proven check; an indicative one infers, so the page is worth a look first.
 *  Verified is the NEUTRAL tone, never the pass green: it says the check is
 *  sound, and the card is still a problem. */
const PROOF = {
  verified: {
    label: 'Verified',
    tone: 'info',
    text: 'Verified: this check is proven on test pages where it must fire and where it must stay quiet.',
  },
  // [removed when published: a note that named a real site or a private business detail]
  'not-yet-proven': {
    label: 'Not yet proven',
    tone: 'warn',
    text: 'Not yet proven: this used to count as critical, but our check on real sites found it can fire when '
      + 'nothing is broken, so it counts as a warning until the check can tell the two apart. Look at what it names '
      + 'before you act on it.',
  },
  indicative: {
    label: 'Indicative',
    tone: 'warn',
    text: 'Indicative: this check is proven on test pages, but it infers the problem rather than reading it off the '
      + 'page, so it is an estimate. Look at the page before you act on it.',
  },
  // A crawl stored before the crawler named its heuristic checks: no chip,
  // because "Verified" opposite "Indicative" would claim it is not an estimate.
  unsaid: {
    label: null,
    tone: null,
    text: 'This check is proven on test pages. This crawl did not record whether it reads the problem off the page '
      + 'or infers it, so it may be an estimate: look at the page before you act on it.',
  },
};

/** The layout sentence, from the crawler's rollup. */
function layoutLine(t) {
  if (t.state === 'run') return null;
  if (t.state === 'not-recorded') {
    return 'This crawl did not group its pages by layout, so whether one fix in a layout covers it is not known.';
  }
  if (t.state === 'not-stored') {
    return 'The rows for the pages listed are not stored with this crawl, so their layout is not known.';
  }
  // A listed page whose row is not stored is never read as being on, or off, a
  // layout: said apart, wherever a layout answer is given.
  const unstored = t.unstored > 0
    ? ` ${t.unstored === 1 ? 'One page listed has' : `${t.unstored} pages listed have`} no row stored with this crawl, `
      + `so ${t.unstored === 1 ? 'its' : 'their'} layout is not known.`
    : '';
  if (t.state === 'not-judged') {
    return `The crawler did not judge the layout of the ${t.unstored > 0 ? 'stored ' : ''}pages listed (too few pages `
      + `share it, or the page has no layout), so whether one fix in a layout covers them is not known.${unstored}`;
  }
  if (t.state === 'outside') {
    return 'The crawler’s layout check does not cover this issue, so whether one fix in a layout covers these '
      + 'pages is not known.';
  }
  if (t.state === 'uncounted') {
    return 'This crawl did not record which issues its layout check covers, so whether one fix in a layout covers '
      + 'these pages is not known.';
  }
  const unjudged = t.unjudged > 0
    ? ` ${t.unjudged === 1 ? 'One page listed is' : `${t.unjudged} pages listed are`} not on a layout the crawler `
      + 'judged, so for those the question was not asked.'
    : '';
  if (t.state === 'layout') {
    const each = t.layouts.map((l) => `On ${l.onPages} of the ${l.pages} pages built from the ${l.label} layout`).join('; ');
    return `${each}, so it most likely comes from the layout itself: one fix there should cover those pages.${unjudged}${unstored}`;
  }
  const bar = t.sharePercent === null ? 'nearly all' : `${t.sharePercent}% or more`;
  return `No layout the crawler judged has it on ${bar} of its pages.${unjudged}${unstored}`;
}

function Where({ card, visits = null, onOpenPage = null }) {
  if (card.scope === 'run') {
    return (
      <>
        <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>
          {/* The crawler names ONE subject for a finding about the crawl. Its
              own start address is the whole of it; anything else (a host the
              site links to that would not answer) is one of possibly several,
              and said as one, never as the only one. */}
          {!card.subject
            ? 'About the crawl, not one page.'
            : card.aboutCrawlRoot
              ? `About the crawl of ${card.subject}, not one page.`
              : `About the crawl, not one page. Raised for ${card.subject}; the crawler names one, and there may be others.`}
        </Typography>
        {/* What the finding rests on: the robots.txt line, the sitemap entry,
            the file and what was wrong with it — as the crawler kept it. */}
        {card.subjectValue ? (
          <Typography variant="body2" component="p" sx={{ mt: 0.5, overflowWrap: 'anywhere' }}>
            <Box component="span" sx={{ fontWeight: 600 }}>What the crawler found: </Box>
            <Box component="span" sx={{ color: 'text.secondary' }}>{card.subjectValue}</Box>
          </Typography>
        ) : null}
      </>
    );
  }
  if (card.urls.length === 0) return null;
  return (
    <Box sx={{ mt: 1 }}>
      <Typography variant="body2" component="p" sx={{ overflowWrap: 'anywhere' }}>
        <Box component="span" sx={{ fontWeight: 600 }}>Where it is</Box>
        {card.shared !== null
          ? <>{', the same on every page listed: '}<Box component="span" sx={{ color: 'text.secondary' }}>{card.shared}</Box></>
          : card.valueKept ? ', with the value on each page:' : ':'}
      </Typography>
      <Box component="ul" sx={{ m: 0, mt: 0.5, pl: 2.5 }}>
        {card.urls.map((u) => (
          <Typography key={u.url} component="li" variant="body2" sx={{ overflowWrap: 'anywhere' }}>
            {onOpenPage ? (
              <Link component="button" type="button" onClick={() => onOpenPage(u.url)} sx={{ textAlign: 'left', verticalAlign: 'baseline', fontFamily: 'monospace' }}>{pathOf(u.url)}</Link>
            ) : pathOf(u.url)}
            {u.value !== null && card.shared === null
              ? <Box component="span" sx={{ color: 'text.secondary' }}>{` — ${u.value}`}</Box>
              : null}
            {u.value === null && card.valueKept
              ? (
                <Box component="span" sx={{ color: 'text.secondary' }}>
                  {u.stored ? ' — value not recorded on this page' : ' — this page’s row is not stored with this crawl'}
                </Box>
              )
              : null}
            {visits ? (
              <Box component="span" sx={{ color: 'text.secondary' }}>{` · ${visitsOf(visits, u.url)}`}</Box>
            ) : null}
          </Typography>
        ))}
      </Box>
      {card.moreUrls > 0 ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          {`and ${card.moreUrls} more page${card.moreUrls === 1 ? '' : 's'} with the same issue, not listed here.`}
        </Typography>
      ) : null}
      {!card.valueKept ? (
        <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 0.5 }}>
          The crawler keeps no single value for this check on the page, so the address is the evidence: open it to
          see the problem.
        </Typography>
      ) : null}
    </Box>
  );
}
Where.propTypes = { card: PropTypes.object.isRequired, visits: PropTypes.object, onOpenPage: PropTypes.func };

/** "315 visits", or that the tracker counted none: never 0 for no reading. */
function visitsOf(visits, url) {
  const n = Number(visits.get(pixelPathOf(url) ?? '')?.sessions ?? 0);
  if (!(n > 0)) return 'no visit counted';
  return `${n.toLocaleString('en-US')} ${n === 1 ? 'visit' : 'visits'}`;
}

export default function SeoIssueCard({ card, focused = false, open = undefined, onToggle = null, visits = null, onOpenPage = null }) {
  // `ISSUE_SEVERITY` has three keys and the crawler four: `notice` falls back
  // to the neutral tone, as every sibling section does.
  const severity = ISSUE_SEVERITY[card.severity] ?? SEVERITIES.info;
  const proof = PROOF[card.proof] ?? PROOF.unsaid;
  const layout = layoutLine(card.template);
  const ref = React.useRef(null);
  // Open on its own when nothing controls it: a card rendered alone (a test,
  // the share report's reader) reads as it always did.
  const [own, setOwn] = React.useState(true);
  const isOpen = open ?? own;
  // Alone (the shared report renders a list of these with nothing around them),
  // the finding keeps a card's outline; in the room's list, the list is the frame.
  const standalone = open === undefined;
  const toggle = onToggle ?? (() => setOwn((o) => !o));
  const bodyId = `finding-${card.id}`;
  // A deep link from the overview's Fix list lands ON this card, scrolled to,
  // not at the top of a tab of cards (the legacy list's pattern, SeoAuditIssues).
  React.useEffect(() => {
    if (focused && ref.current) ref.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [focused]);
  // The rule beside an open finding carries its severity; a note's is neutral.
  const loud = card.severity === 'critical' || card.severity === 'warning';
  return (
    <Box
      ref={ref}
      component="article"
      data-issue-card={card.id}
      data-severity={card.severity}
      data-focused={focused ? 'true' : undefined}
      sx={standalone
        ? { border: 1, borderColor: 'divider', borderRadius: 1, bgcolor: 'background.paper' }
        : {
          borderTop: 1,
          borderColor: 'divider',
          borderLeft: 3,
          borderLeftColor: isOpen ? (loud ? severity.ink : 'divider') : 'transparent',
        }}
    >
      <ButtonBase
        onClick={toggle}
        aria-expanded={isOpen}
        aria-controls={bodyId}
        sx={{ width: '100%', justifyContent: 'flex-start', textAlign: 'left', px: 2, py: 1.25, '&:hover': { bgcolor: 'action.hover' } }}
      >
        <Stack direction="row" spacing={1.5} useFlexGap sx={{ alignItems: 'center', width: '100%', flexWrap: 'wrap', rowGap: 0.5 }}>
          <Typography variant="body2" component="h3" sx={{ fontWeight: 600, flexGrow: 1, minWidth: 0 }}>{card.title}</Typography>
          {card.proof === 'indicative' || card.proof === 'not-yet-proven' ? <Chip size="small" label={proof.label} sx={tinted('warn')} /> : null}
          <Typography variant="body2" sx={{ color: 'text.secondary', whiteSpace: 'nowrap' }}>
            {card.scope === 'run'
              ? 'about the crawl, not one page'
              : `${card.pageCount.toLocaleString('en-US')} page${card.pageCount === 1 ? '' : 's'}`}
          </Typography>
          <ExpandMore fontSize="small" aria-hidden sx={{ color: 'text.secondary', transform: isOpen ? 'rotate(180deg)' : 'none' }} />
        </Stack>
      </ButtonBase>
      <Collapse in={isOpen} id={bodyId}>
        <Box sx={{ px: 2, pb: 2, maxWidth: 880 }}>
          <Typography variant="subtitle2" component="h4">What it is</Typography>
          <Typography variant="body2" sx={{ color: 'text.secondary' }}>{card.why}</Typography>
          <Typography variant="subtitle2" component="h4" sx={{ mt: 1.25 }}>How to fix it</Typography>
          <Typography variant="body2">{card.howToFix}</Typography>
          <Where card={card} visits={visits} onOpenPage={onOpenPage} />
          {layout ? (
            <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1 }}>{layout}</Typography>
          ) : null}
          <Typography variant="caption" sx={{ color: 'text.secondary', display: 'block', mt: 1 }}>
            {proof.text}
          </Typography>
          {card.trust ? <Typography variant="caption" data-trust sx={{ color: 'text.secondary', display: 'block' }}>{card.trust}</Typography> : null}
        </Box>
      </Collapse>
    </Box>
  );
}

SeoIssueCard.propTypes = {
  /** One card's model (issue-card.js issueCard). */
  card: PropTypes.object.isRequired,
  /** The finding a deep link points at. */
  focused: PropTypes.bool,
  /** Open or closed, when the list controls it; open on its own otherwise. */
  open: PropTypes.bool,
  onToggle: PropTypes.func,
  /** The tracker's rows by path (page-impact.js indexPixelPaths), for the visits on each page. */
  visits: PropTypes.object,
  /** Opens the page panel for an address. */
  onOpenPage: PropTypes.func,
};
